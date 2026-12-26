import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Keypair,
  fundWithFriendbot,
  getXlmBalance,
  invokeContract,
  readContract,
  scArgsCreateMandate,
  scArgsExecuteSpend,
  scArgsMandateId,
  sha256Bytes32,
  stroopsToXlm,
  xlmToStroops,
} from "../lib/stellar_client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CONFIG_PATH = path.join(ROOT, "config", "testnet.json");

async function main() {
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
  const contractId = cfg.contractId;
  console.log("Using LeaseGate Contract:", contractId);

  const owner = Keypair.random();
  const agent = Keypair.random();
  const vendor = Keypair.random();

  console.log("Funding ephemeral Owner, Agent, and Vendor accounts via Friendbot...");
  await Promise.all([
    fundWithFriendbot(owner.publicKey()),
    fundWithFriendbot(agent.publicKey()),
    fundWithFriendbot(vendor.publicKey()),
  ]);

  console.log("\n1) Owner creates mandate (30 XLM max budget, 10 XLM per-tx cap)...");
  const create = await invokeContract(
    contractId,
    "create_mandate",
    scArgsCreateMandate({
      owner: owner.publicKey(),
      agent: agent.publicKey(),
      token: cfg.xlmSacId,
      maxTotalStroops: xlmToStroops(30),
      perTxCapStroops: xlmToStroops(10),
      ttlLedgers: 500,
      label: "Autonomous Tool Budget",
    }),
    owner
  );
  const mandateId = create.value;
  console.log(`   Mandate #${mandateId} created -> ${create.explorerUrl}`);

  console.log("\n2) Agent pays 4.5 XLM for compute/API call with SHA-256 receipt hash...");
  const spend = await invokeContract(
    contractId,
    "execute_spend",
    scArgsExecuteSpend({
      mandateId,
      recipient: vendor.publicKey(),
      amountStroops: xlmToStroops(4.5),
      receiptHashBuf: sha256Bytes32(JSON.stringify({ tool: "qdrant_search", tokens: 1420 })),
      memo: "POST /v1/rerank (1420 tok)",
    }),
    agent
  );
  console.log(`   Paid 4.5 XLM (Remaining: ${stroopsToXlm(spend.value)} XLM) -> ${spend.explorerUrl}`);

  console.log("\n3) Simulating prompt-injection attack: agent tries to spend 25 XLM (> 10 XLM cap)...");
  try {
    await invokeContract(
      contractId,
      "execute_spend",
      scArgsExecuteSpend({
        mandateId,
        recipient: vendor.publicKey(),
        amountStroops: xlmToStroops(25),
        receiptHashBuf: sha256Bytes32("malicious-drain"),
        memo: "Attack payload",
      }),
      agent
    );
    throw new Error("Expected Soroban to reject overspend!");
  } catch (err) {
    console.log("   BLOCKED ON-CHAIN:", err.message);
  }

  console.log("\n4) Owner revokes mandate and reclaims unused 25.5 XLM escrow...");
  const revoke = await invokeContract(
    contractId,
    "revoke_mandate",
    scArgsMandateId(mandateId),
    owner
  );
  console.log(`   Refunded ${stroopsToXlm(revoke.value)} XLM -> ${revoke.explorerUrl}`);

  const receipts = await readContract(
    contractId,
    "get_receipts",
    scArgsMandateId(mandateId),
    owner.publicKey()
  );
  const vendorBal = await getXlmBalance(vendor.publicKey());
  console.log(`\nOn-chain receipts recorded: ${receipts.length} | Vendor final XLM balance: ${vendorBal}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
