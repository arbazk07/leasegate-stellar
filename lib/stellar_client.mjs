import crypto from "node:crypto";
import {
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";

export const TESTNET_RPC_URL = "https://soroban-testnet.stellar.org";
export const FRIENDBOT_URL = "https://friendbot.stellar.org";
export const EXPLORER_BASE = "https://stellar.expert/explorer/testnet";
export const STROOPS_PER_XLM = 10_000_000n;

export const SOROBAN_ERRORS = {
  1: "InvalidAmount (amount must be > 0)",
  2: "InvalidCap (per_tx_cap must be > 0 and <= max_total)",
  3: "InvalidTtl (ttl_ledgers must be > 0)",
  4: "MandateNotFound",
  5: "MandateRevoked (owner killed agent spending authority)",
  6: "MandateExpired (ledger sequence exceeded expires_at_ledger)",
  7: "ExceedsPerTxCap (attempted spend > per_tx_cap)",
  8: "ExceedsTotalBudget (attempted spend > remaining escrowed balance)",
  9: "SelfTransferNotAllowed",
};

export function getServer() {
  return new rpc.Server(TESTNET_RPC_URL);
}

export function getNativeXlmSacId() {
  return Asset.native().contractId(Networks.TESTNET);
}

export function xlmToStroops(xlm) {
  const num = typeof xlm === "string" ? Number(xlm) : xlm;
  if (!Number.isFinite(num) || num <= 0) throw new Error("Invalid XLM amount");
  return BigInt(Math.round(num * 10_000_000));
}

export function stroopsToXlm(stroops) {
  const v = BigInt(stroops);
  const whole = v / STROOPS_PER_XLM;
  const frac = (v % STROOPS_PER_XLM).toString().padStart(7, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

export function sha256Bytes32(input) {
  return crypto.createHash("sha256").update(input).digest();
}

export async function fundWithFriendbot(publicKey) {
  const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) {
    const body = await res.text();
    if (!body.includes("createAccountAlreadyExist")) {
      throw new Error(`Friendbot failed (${res.status}): ${body.slice(0, 200)}`);
    }
  }
  return publicKey;
}

export async function getXlmBalance(publicKey) {
  const server = getServer();
  const sac = new Contract(getNativeXlmSacId());
  const account = await server.getAccount(publicKey);
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(sac.call("balance", new Address(publicKey).toScVal()))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error);
  }
  return stroopsToXlm(scValToNative(sim.result.retval));
}

export async function readContract(contractId, method, scArgs, sourcePublicKey) {
  const server = getServer();
  const account = await server.getAccount(sourcePublicKey);
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, ...scArgs))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(formatSorobanError(sim.error));
  }
  return scValToNative(sim.result.retval);
}

export async function invokeContract(contractId, method, scArgs, signerKeypair) {
  const server = getServer();
  const account = await server.getAccount(signerKeypair.publicKey());
  const contract = new Contract(contractId);

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(method, ...scArgs))
    .setTimeout(45)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    const err = new Error(formatSorobanError(sim.error));
    err.raw = sim.error;
    err.code = extractContractErrorCode(sim.error);
    throw err;
  }

  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(signerKeypair);

  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`sendTransaction ERROR: ${JSON.stringify(sent.errorResult)}`);
  }

  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    const txRes = await server.getTransaction(sent.hash);
    if (txRes.status === "SUCCESS") {
      const value = txRes.returnValue ? scValToNative(txRes.returnValue) : null;
      return {
        hash: sent.hash,
        ledger: txRes.ledger,
        value,
        explorerUrl: `${EXPLORER_BASE}/tx/${sent.hash}`,
      };
    }
    if (txRes.status === "FAILED") {
      throw new Error(`Transaction failed on-chain: ${sent.hash}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Timed out polling tx ${sent.hash}`);
}

export function extractContractErrorCode(msg) {
  const m = String(msg).match(/Error\(Contract,\s*#(\d+)\)/);
  return m ? Number(m[1]) : null;
}

export function formatSorobanError(msg) {
  const code = extractContractErrorCode(msg);
  if (code && SOROBAN_ERRORS[code]) {
    return `Soroban Contract Error #${code}: ${SOROBAN_ERRORS[code]}`;
  }
  return String(msg);
}

export function scArgsCreateMandate({ owner, agent, token, maxTotalStroops, perTxCapStroops, ttlLedgers, label }) {
  return [
    new Address(owner).toScVal(),
    new Address(agent).toScVal(),
    new Address(token).toScVal(),
    nativeToScVal(BigInt(maxTotalStroops), { type: "i128" }),
    nativeToScVal(BigInt(perTxCapStroops), { type: "i128" }),
    nativeToScVal(Number(ttlLedgers), { type: "u32" }),
    nativeToScVal(String(label), { type: "string" }),
  ];
}

export function scArgsExecuteSpend({ mandateId, recipient, amountStroops, receiptHashBuf, memo }) {
  return [
    nativeToScVal(BigInt(mandateId), { type: "u64" }),
    new Address(recipient).toScVal(),
    nativeToScVal(BigInt(amountStroops), { type: "i128" }),
    nativeToScVal(receiptHashBuf, { type: "bytes" }),
    nativeToScVal(String(memo), { type: "string" }),
  ];
}

export function scArgsMandateId(mandateId) {
  return [nativeToScVal(BigInt(mandateId), { type: "u64" })];
}

export { Keypair };
