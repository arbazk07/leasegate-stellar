import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXPLORER_BASE,
  Keypair,
  fundWithFriendbot,
  getNativeXlmSacId,
  invokeContract,
  scArgsCreateMandate,
  scArgsExecuteSpend,
  scArgsMandateId,
  sha256Bytes32,
  xlmToStroops,
} from "../lib/stellar_client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const WASM_PATH = path.join(ROOT, "target", "wasm32v1-none", "release", "leasegate.wasm");
const CONFIG_PATH = path.join(ROOT, "config", "testnet.json");

function findStellarExe() {
  const candidates = [
    path.join(process.env.USERPROFILE || "", ".local", "bin", "stellar.exe"),
    "stellar",
  ];
  for (const c of candidates) {
    if (c === "stellar" || fs.existsSync(c)) return c;
  }
  return "stellar";
}

async function main() {
  if (!fs.existsSync(WASM_PATH)) {
    throw new Error(`Missing compiled WASM at ${WASM_PATH}. Run 'stellar contract build' first.`);
  }

  const deployer = Keypair.random();
  console.log("Funding deployer on Stellar Testnet:", deployer.publicKey());
  await fundWithFriendbot(deployer.publicKey());

  const stellarExe = findStellarExe();
  console.log("Deploying LeaseGate Soroban contract (Protocol 30)...");
  const contractId = execFileSync(
    stellarExe,
    [
      "contract",
      "deploy",
      "--wasm",
      WASM_PATH,
      "--source-account",
      deployer.secret(),
      "--network",
      "testnet",
    ],
    { encoding: "utf-8" }
  ).trim();

  console.log("Deployed Contract ID:", contractId);
  const xlmSacId = getNativeXlmSacId();

  // Execute one verifiable end-to-end smoke lifecycle on Testnet for auditability
  const agent = Keypair.random();
  const vendor = Keypair.random();
  await Promise.all([
    fundWithFriendbot(agent.publicKey()),
    fundWithFriendbot(vendor.publicKey()),
  ]);

  const createRes = await invokeContract(
    contractId,
    "create_mandate",
    scArgsCreateMandate({
      owner: deployer.publicKey(),
      agent: agent.publicKey(),
      token: xlmSacId,
      maxTotalStroops: xlmToStroops(25),
      perTxCapStroops: xlmToStroops(5),
      ttlLedgers: 5000,
      label: "Deploy Verification Mandate",
    }),
    deployer
  );
  console.log("Verified create_mandate tx:", createRes.hash);

  const spendRes = await invokeContract(
    contractId,
    "execute_spend",
    scArgsExecuteSpend({
      mandateId: createRes.value,
      recipient: vendor.publicKey(),
      amountStroops: xlmToStroops(2.5),
      receiptHashBuf: sha256Bytes32("GET /v1/embeddings?model=bge-small"),
      memo: "GET /v1/embeddings",
    }),
    agent
  );
  console.log("Verified execute_spend tx:", spendRes.hash);

  const revokeRes = await invokeContract(
    contractId,
    "revoke_mandate",
    scArgsMandateId(createRes.value),
    deployer
  );
  console.log("Verified revoke_mandate tx:", revokeRes.hash);

  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  const cfg = {
    network: "TESTNET",
    protocol: "30 (Bell)",
    rpcUrl: "https://soroban-testnet.stellar.org",
    contractId,
    xlmSacId,
    contractExplorerUrl: `${EXPLORER_BASE}/contract/${contractId}`,
    verificationTxs: {
      createMandate: createRes.hash,
      executeSpend: spendRes.hash,
      revokeMandate: revokeRes.hash,
    },
    deployedAt: new Date().toISOString(),
  };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  console.log("Saved config/testnet.json cleanly.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
