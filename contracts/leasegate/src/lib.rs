#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, String, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum LeaseGateError {
    InvalidAmount = 1,
    InvalidCap = 2,
    InvalidTtl = 3,
    MandateNotFound = 4,
    MandateRevoked = 5,
    MandateExpired = 6,
    ExceedsPerTxCap = 7,
    ExceedsTotalBudget = 8,
    SelfTransferNotAllowed = 9,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Mandate {
    pub id: u64,
    pub owner: Address,
    pub agent: Address,
    pub token: Address,
    pub max_total: i128,
    pub per_tx_cap: i128,
    pub spent: i128,
    pub tx_count: u32,
    pub created_ledger: u32,
    pub expires_at_ledger: u32,
    pub revoked: bool,
    pub label: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentReceipt {
    pub seq: u32,
    pub recipient: Address,
    pub amount: i128,
    pub receipt_hash: BytesN<32>,
    pub ledger: u32,
    pub memo: String,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    NextId,
    Mandate(u64),
    Receipts(u64),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MandateCreated {
    #[topic]
    pub mandate_id: u64,
    pub owner: Address,
    pub agent: Address,
    pub max_total: i128,
    pub per_tx_cap: i128,
    pub expires_at_ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendExecuted {
    #[topic]
    pub mandate_id: u64,
    pub recipient: Address,
    pub amount: i128,
    pub remaining: i128,
    pub receipt_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MandateRevoked {
    #[topic]
    pub mandate_id: u64,
    pub owner: Address,
    pub refunded: i128,
}

#[contract]
pub struct LeaseGateContract;

#[contractimpl]
impl LeaseGateContract {
    /// Create a new escrowed spending mandate for an autonomous agent.
    /// Locks `max_total` of `token` in the contract until spent or revoked.
    pub fn create_mandate(
        env: Env,
        owner: Address,
        agent: Address,
        token: Address,
        max_total: i128,
        per_tx_cap: i128,
        ttl_ledgers: u32,
        label: String,
    ) -> Result<u64, LeaseGateError> {
        owner.require_auth();

        if max_total <= 0 {
            return Err(LeaseGateError::InvalidAmount);
        }
        if per_tx_cap <= 0 || per_tx_cap > max_total {
            return Err(LeaseGateError::InvalidCap);
        }
        if ttl_ledgers == 0 {
            return Err(LeaseGateError::InvalidTtl);
        }

        let contract_addr = env.current_contract_address();
        token::Client::new(&env, &token).transfer(&owner, &contract_addr, &max_total);

        let next_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(1u64);
        env.storage().instance().set(&DataKey::NextId, &(next_id + 1));

        let created_ledger = env.ledger().sequence();
        let expires_at_ledger = created_ledger.saturating_add(ttl_ledgers);

        let mandate = Mandate {
            id: next_id,
            owner: owner.clone(),
            agent: agent.clone(),
            token,
            max_total,
            per_tx_cap,
            spent: 0,
            tx_count: 0,
            created_ledger,
            expires_at_ledger,
            revoked: false,
            label,
        };

        env.storage()
            .persistent()
            .set(&DataKey::Mandate(next_id), &mandate);
        let empty_receipts: Vec<PaymentReceipt> = Vec::new(&env);
        env.storage()
            .persistent()
            .set(&DataKey::Receipts(next_id), &empty_receipts);

        MandateCreated {
            mandate_id: next_id,
            owner,
            agent,
            max_total,
            per_tx_cap,
            expires_at_ledger,
        }
        .publish(&env);

        Ok(next_id)
    }

    /// Execute a bounded payment as the authorized agent, recording a receipt hash on-chain.
    pub fn execute_spend(
        env: Env,
        mandate_id: u64,
        recipient: Address,
        amount: i128,
        receipt_hash: BytesN<32>,
        memo: String,
    ) -> Result<i128, LeaseGateError> {
        let mut mandate: Mandate = env
            .storage()
            .persistent()
            .get(&DataKey::Mandate(mandate_id))
            .ok_or(LeaseGateError::MandateNotFound)?;

        mandate.agent.require_auth();

        if mandate.revoked {
            return Err(LeaseGateError::MandateRevoked);
        }
        let current_ledger = env.ledger().sequence();
        if current_ledger > mandate.expires_at_ledger {
            return Err(LeaseGateError::MandateExpired);
        }
        if amount <= 0 {
            return Err(LeaseGateError::InvalidAmount);
        }
        if recipient == env.current_contract_address() {
            return Err(LeaseGateError::SelfTransferNotAllowed);
        }
        if amount > mandate.per_tx_cap {
            return Err(LeaseGateError::ExceedsPerTxCap);
        }

        let new_spent = mandate
            .spent
            .checked_add(amount)
            .ok_or(LeaseGateError::ExceedsTotalBudget)?;
        if new_spent > mandate.max_total {
            return Err(LeaseGateError::ExceedsTotalBudget);
        }

        token::Client::new(&env, &mandate.token).transfer(
            &env.current_contract_address(),
            &recipient,
            &amount,
        );

        mandate.spent = new_spent;
        mandate.tx_count = mandate.tx_count.saturating_add(1);
        let remaining = mandate.max_total - mandate.spent;

        env.storage()
            .persistent()
            .set(&DataKey::Mandate(mandate_id), &mandate);

        let mut receipts: Vec<PaymentReceipt> = env
            .storage()
            .persistent()
            .get(&DataKey::Receipts(mandate_id))
            .unwrap_or(Vec::new(&env));
        receipts.push_back(PaymentReceipt {
            seq: mandate.tx_count,
            recipient: recipient.clone(),
            amount,
            receipt_hash: receipt_hash.clone(),
            ledger: current_ledger,
            memo,
        });
        env.storage()
            .persistent()
            .set(&DataKey::Receipts(mandate_id), &receipts);

        SpendExecuted {
            mandate_id,
            recipient,
            amount,
            remaining,
            receipt_hash,
        }
        .publish(&env);

        Ok(remaining)
    }

    /// Revoke an active mandate immediately and refund all unspent escrowed tokens to the owner.
    pub fn revoke_mandate(env: Env, mandate_id: u64) -> Result<i128, LeaseGateError> {
        let mut mandate: Mandate = env
            .storage()
            .persistent()
            .get(&DataKey::Mandate(mandate_id))
            .ok_or(LeaseGateError::MandateNotFound)?;

        mandate.owner.require_auth();

        if mandate.revoked {
            return Err(LeaseGateError::MandateRevoked);
        }

        mandate.revoked = true;
        let refund = mandate.max_total - mandate.spent;

        if refund > 0 {
            token::Client::new(&env, &mandate.token).transfer(
                &env.current_contract_address(),
                &mandate.owner,
                &refund,
            );
        }

        env.storage()
            .persistent()
            .set(&DataKey::Mandate(mandate_id), &mandate);

        MandateRevoked {
            mandate_id,
            owner: mandate.owner,
            refunded: refund,
        }
        .publish(&env);

        Ok(refund)
    }

    /// Read a mandate's current state.
    pub fn get_mandate(env: Env, mandate_id: u64) -> Result<Mandate, LeaseGateError> {
        env.storage()
            .persistent()
            .get(&DataKey::Mandate(mandate_id))
            .ok_or(LeaseGateError::MandateNotFound)
    }

    /// Read all on-chain payment receipts recorded under a mandate.
    pub fn get_receipts(env: Env, mandate_id: u64) -> Result<Vec<PaymentReceipt>, LeaseGateError> {
        if !env.storage().persistent().has(&DataKey::Mandate(mandate_id)) {
            return Err(LeaseGateError::MandateNotFound);
        }
        Ok(env
            .storage()
            .persistent()
            .get(&DataKey::Receipts(mandate_id))
            .unwrap_or(Vec::new(&env)))
    }

    /// Total number of mandates created.
    pub fn mandate_count(env: Env) -> u64 {
        let next_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(1u64);
        next_id.saturating_sub(1)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger};
    use soroban_sdk::{token::StellarAssetClient, Env};

    fn setup_env() -> (
        Env,
        LeaseGateContractClient<'static>,
        Address,
        Address,
        Address,
        Address,
    ) {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register(LeaseGateContract, ());
        let client = LeaseGateContractClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let owner = Address::generate(&env);
        let agent = Address::generate(&env);
        let vendor = Address::generate(&env);

        let token_id = env.register_stellar_asset_contract_v2(admin).address();
        StellarAssetClient::new(&env, &token_id).mint(&owner, &1_000_000_000);

        let static_client: LeaseGateContractClient<'static> =
            unsafe { core::mem::transmute(client) };
        (env, static_client, token_id, owner, agent, vendor)
    }

    #[test]
    fn test_mandate_lifecycle_and_caps() {
        let (env, client, token_id, owner, agent, vendor) = setup_env();
        let token_client = token::Client::new(&env, &token_id);

        let id = client.create_mandate(
            &owner,
            &agent,
            &token_id,
            &500_000_000,
            &150_000_000,
            &100,
            &String::from_str(&env, "Research API Budget"),
        );
        assert_eq!(id, 1);
        assert_eq!(client.mandate_count(), 1);
        assert_eq!(token_client.balance(&owner), 500_000_000);

        let h1 = BytesN::from_array(&env, &[7u8; 32]);
        let rem1 = client.execute_spend(
            &id,
            &vendor,
            &100_000_000,
            &h1,
            &String::from_str(&env, "GET /v1/embeddings"),
        );
        assert_eq!(rem1, 400_000_000);
        assert_eq!(token_client.balance(&vendor), 100_000_000);

        // Single-tx overspend must fail
        let overspend = client.try_execute_spend(
            &id,
            &vendor,
            &200_000_000,
            &h1,
            &String::from_str(&env, "overspend attempt"),
        );
        assert_eq!(overspend, Err(Ok(LeaseGateError::ExceedsPerTxCap)));

        // Revoke refunds unspent 400_000_000
        let refunded = client.revoke_mandate(&id);
        assert_eq!(refunded, 400_000_000);
        assert_eq!(token_client.balance(&owner), 900_000_000);

        // Spend after revoke must fail
        let after_revoke = client.try_execute_spend(
            &id,
            &vendor,
            &50_000_000,
            &h1,
            &String::from_str(&env, "post-revoke"),
        );
        assert_eq!(after_revoke, Err(Ok(LeaseGateError::MandateRevoked)));
    }

    #[test]
    fn test_mandate_expiry_and_total_budget() {
        let (env, client, token_id, owner, agent, vendor) = setup_env();
        env.ledger().set_sequence_number(1_000);

        let id = client.create_mandate(
            &owner,
            &agent,
            &token_id,
            &200_000_000,
            &150_000_000,
            &50,
            &String::from_str(&env, "Short TTL"),
        );

        let h = BytesN::from_array(&env, &[3u8; 32]);
        assert_eq!(
            client.execute_spend(&id, &vendor, &150_000_000, &h, &String::from_str(&env, "ok")),
            50_000_000
        );

        // Cumulative budget check
        let over_total = client.try_execute_spend(
            &id,
            &vendor,
            &100_000_000,
            &h,
            &String::from_str(&env, "exceeds remaining"),
        );
        assert_eq!(over_total, Err(Ok(LeaseGateError::ExceedsTotalBudget)));

        // Advance past expiry ledger (1000 + 50 = 1050)
        env.ledger().set_sequence_number(1_051);
        let expired = client.try_execute_spend(
            &id,
            &vendor,
            &10_000_000,
            &h,
            &String::from_str(&env, "expired"),
        );
        assert_eq!(expired, Err(Ok(LeaseGateError::MandateExpired)));
    }
}
