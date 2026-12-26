import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXPLORER_BASE,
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
const PUBLIC_DIR = path.join(ROOT, "public");
const CONFIG_PATH = path.join(ROOT, "config", "testnet.json");

const PORT = Number(process.env.PORT || 4310);

// In-memory ephemeral Testnet demo sessions (never persisted to disk)
const sessions = new Map();

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    return { contractId: "", network: "TESTNET", xlmSacId: "", verificationTxs: {} };
  }
  return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data, (_, v) => (typeof v === "bigint" ? v.toString() : v));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function serveStatic(reqPath, res) {
  const clean = reqPath === "/" ? "/index.html" : reqPath.split("?")[0];
  const full = path.normalize(path.join(PUBLIC_DIR, clean));
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404);
    res.end("Not Found");
    return;
  }
  const ext = path.extname(full);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(full).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    if (req.method === "GET" && url.pathname === "/api/config") {
      return sendJson(res, 200, { ...loadConfig(), explorerBase: EXPLORER_BASE });
    }

    if (req.method === "POST" && url.pathname === "/api/session/init") {
      const owner = Keypair.random();
      const agent = Keypair.random();
      const vendor = Keypair.random();
      await Promise.all([
        fundWithFriendbot(owner.publicKey()),
        fundWithFriendbot(agent.publicKey()),
        fundWithFriendbot(vendor.publicKey()),
      ]);
      const sessionId = crypto.randomUUID();
      sessions.set(sessionId, { owner, agent, vendor });
      const [ownerBal, agentBal, vendorBal] = await Promise.all([
        getXlmBalance(owner.publicKey()),
        getXlmBalance(agent.publicKey()),
        getXlmBalance(vendor.publicKey()),
      ]);
      return sendJson(res, 200, {
        sessionId,
        owner: { publicKey: owner.publicKey(), balanceXlm: ownerBal },
        agent: { publicKey: agent.publicKey(), balanceXlm: agentBal },
        vendor: { publicKey: vendor.publicKey(), balanceXlm: vendorBal },
      });
    }

    if (req.method === "POST" && url.pathname === "/api/mandate/create") {
      const body = await readBody(req);
      const sess = sessions.get(body.sessionId);
      if (!sess) return sendJson(res, 400, { error: "Session not initialized. Click Fund Ephemeral Testnet Actors first." });
      const cfg = loadConfig();
      const out = await invokeContract(
        cfg.contractId,
        "create_mandate",
        scArgsCreateMandate({
          owner: sess.owner.publicKey(),
          agent: sess.agent.publicKey(),
          token: cfg.xlmSacId,
          maxTotalStroops: xlmToStroops(body.maxTotalXlm ?? 50),
          perTxCapStroops: xlmToStroops(body.perTxCapXlm ?? 10),
          ttlLedgers: Number(body.ttlLedgers ?? 1000),
          label: String(body.label || "Autonomous Agent Budget"),
        }),
        sess.owner
      );
      const mandate = await readContract(cfg.contractId, "get_mandate", scArgsMandateId(out.value), sess.owner.publicKey());
      const [ownerBal, vendorBal] = await Promise.all([
        getXlmBalance(sess.owner.publicKey()),
        getXlmBalance(sess.vendor.publicKey()),
      ]);
      return sendJson(res, 200, {
        mandateId: Number(out.value),
        txHash: out.hash,
        explorerUrl: out.explorerUrl,
        mandate,
        balances: { ownerXlm: ownerBal, vendorXlm: vendorBal },
      });
    }

    if (req.method === "POST" && url.pathname === "/api/agent/spend") {
      const body = await readBody(req);
      const sess = sessions.get(body.sessionId);
      if (!sess) return sendJson(res, 400, { error: "Session not initialized." });
      const cfg = loadConfig();
      const payloadStr = JSON.stringify({
        endpoint: body.memo || "POST /v1/inference",
        ts: Date.now(),
        amountXlm: body.amountXlm,
      });
      const receiptHashBuf = sha256Bytes32(payloadStr);
      const out = await invokeContract(
        cfg.contractId,
        "execute_spend",
        scArgsExecuteSpend({
          mandateId: body.mandateId,
          recipient: sess.vendor.publicKey(),
          amountStroops: xlmToStroops(body.amountXlm),
          receiptHashBuf,
          memo: String(body.memo || "POST /v1/inference"),
        }),
        sess.agent
      );
      const [mandate, receipts, ownerBal, vendorBal] = await Promise.all([
        readContract(cfg.contractId, "get_mandate", scArgsMandateId(body.mandateId), sess.owner.publicKey()),
        readContract(cfg.contractId, "get_receipts", scArgsMandateId(body.mandateId), sess.owner.publicKey()),
        getXlmBalance(sess.owner.publicKey()),
        getXlmBalance(sess.vendor.publicKey()),
      ]);
      return sendJson(res, 200, {
        txHash: out.hash,
        explorerUrl: out.explorerUrl,
        remainingXlm: stroopsToXlm(out.value),
        receiptHashHex: receiptHashBuf.toString("hex"),
        mandate,
        receipts,
        balances: { ownerXlm: ownerBal, vendorXlm: vendorBal },
      });
    }

    if (req.method === "POST" && url.pathname === "/api/mandate/revoke") {
      const body = await readBody(req);
      const sess = sessions.get(body.sessionId);
      if (!sess) return sendJson(res, 400, { error: "Session not initialized." });
      const cfg = loadConfig();
      const out = await invokeContract(
        cfg.contractId,
        "revoke_mandate",
        scArgsMandateId(body.mandateId),
        sess.owner
      );
      const [mandate, ownerBal, vendorBal] = await Promise.all([
        readContract(cfg.contractId, "get_mandate", scArgsMandateId(body.mandateId), sess.owner.publicKey()),
        getXlmBalance(sess.owner.publicKey()),
        getXlmBalance(sess.vendor.publicKey()),
      ]);
      return sendJson(res, 200, {
        txHash: out.hash,
        explorerUrl: out.explorerUrl,
        refundedXlm: stroopsToXlm(out.value),
        mandate,
        balances: { ownerXlm: ownerBal, vendorXlm: vendorBal },
      });
    }

    if (req.method === "GET") {
      return serveStatic(url.pathname, res);
    }
    sendJson(res, 404, { error: "Route not found" });
  } catch (err) {
    sendJson(res, 400, { error: err.message, code: err.code ?? null });
  }
});

server.listen(PORT, () => {
  console.log(`LeaseGate Stellar Console running at http://localhost:${PORT}`);
});
