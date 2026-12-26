# LeaseGate: Escrowed Spending Caps for AI Agents on Stellar Soroban

Giving an autonomous AI agent a raw Stellar secret key is asking for a prompt-injection drain. I built LeaseGate to fix that at the contract layer. Instead of trusting off-chain guardrails, an owner locks a bounded XLM budget inside a **Protocol 30 Soroban smart contract** with three hard on-chain constraints: a per-transaction spend ceiling (`per_tx_cap`), a ledger-sequence expiration (`expires_at_ledger`), and an instant owner kill switch (`revoke_mandate`).

Every authorized agent payment attaches a `SHA-256` receipt hash of the API request or tool call directly into persistent Soroban storage, so teams get a verifiable audit trail alongside bounded financial blast radius.

## Live Stellar Testnet Proof (Protocol 30 "Bell")

- **Network:** Stellar Testnet (`soroban-sdk = "30.0.0"`, `stellar-cli 30.0.1`, `@stellar/stellar-sdk@17.4.0`)
- **Contract ID:** `CCPNZLXBLJQOBAAYEPKXU42KDIVGST4I2D2NKCPUSXZOGXGCDXNNDHOB` ([View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CCPNZLXBLJQOBAAYEPKXU42KDIVGST4I2D2NKCPUSXZOGXGCDXNNDHOB))
- **Native XLM SAC:** `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- **Verified Live Transactions:**
  - WASM Upload (`9,193 bytes`): `a58fae3c1c117cb825125955ede8c436637b8e43c91dc17283a015806ed3299d`
  - Contract Deploy: `ec3d70a094f3772b69383b16b803b41eb570487bab3d647364dd6837cc5e27f8`
  - `create_mandate` (30 XLM escrow, 10 XLM/tx cap): `262d46931ab8a254836c14ea8a0f019eb2f4312048e1e1bdcf9cf04d765487df`
  - `execute_spend` (4.5 XLM payment + SHA-256 receipt): `4ea18e239e09be289280cd10571cf850417649bb8765ea87ca8602ddf816b7ed`
  - `revoke_mandate` (refund 25.5 XLM unspent balance): `b35086c8af41844cac09c23537a1e525c6c454ef52dc2a76a3282b1cff177169`

## How to Run

### Prerequisites
- **Node.js 22.12+** (tested on `v24.13.1`)
- No `.env` file or secret keys required. Both the web console and CLI demo fund fresh ephemeral Testnet accounts automatically via Friendbot.

### 1. Start the Interactive Web Console (1 Command)
```bash
npm install
npm run dev
```
Open `http://localhost:4310`. Click **1. Fund Ephemeral Testnet Actors**, lock a mandate (`50 XLM` max, `10 XLM` per-tx cap), run an authorized `4.5 XLM` tool payment, then click **3b. Simulate Overspend Attack (25 XLM)** to watch Soroban reject the overspend on-chain (`Soroban Contract Error #7: ExceedsPerTxCap`).

### 2. Run the CLI End-to-End Agent Demo
```bash
npm run demo
```
This runs the complete lifecycle against `CCPNZLXBLJQOBAAYEPKXU42KDIVGST4I2D2NKCPUSXZOGXGCDXNNDHOB` on Stellar Testnet and prints live Stellar Expert URLs for every step.

### 3. Run Unit Tests & Rebuild Soroban WASM (Optional)
```bash
npm run test:api
stellar contract build
```

## Contract Architecture (`contracts/leasegate/src/lib.rs`)

- `create_mandate(owner, agent, token, max_total, per_tx_cap, ttl_ledgers, label) -> u64`: Requires `owner.require_auth()`, pulls `max_total` into contract escrow via SAC `transfer`, stores persistent `Mandate` state, and emits `MandateCreated`.
- `execute_spend(mandate_id, recipient, amount, receipt_hash, memo) -> i128`: Requires `mandate.agent.require_auth()`, checks `!revoked`, `ledger <= expires_at_ledger`, `amount <= per_tx_cap`, and `spent + amount <= max_total`, transfers `amount` to `recipient`, appends a `PaymentReceipt` to persistent storage, and emits `SpendExecuted`.
- `revoke_mandate(mandate_id) -> i128`: Requires `mandate.owner.require_auth()`, sets `revoked = true`, refunds `max_total - spent` back to `owner`, and emits `MandateRevoked`.
- Read-only views: `get_mandate`, `get_receipts`, and `mandate_count`.

## Scope & Honest Status

- **Working on Testnet:** Full Soroban contract WASM, Protocol 30 deployment, CLI demo, Node/RPC backend, and responsive web console.
- **Demo Wallet Mode:** The web console uses ephemeral Friendbot-funded Testnet keypairs in server memory so judges can test the entire flow in seconds without browser-extension setup; Freighter/wallet-kit signing isn't wired in yet.

## Author & License

Built by **Muhammad Arbaz Khan** ([@arbazk07](https://github.com/arbazk07)) for Stellar Hacks: Full Orbit (Dec 2026). Released under the [MIT License](LICENSE).
