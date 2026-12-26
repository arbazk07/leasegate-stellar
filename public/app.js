(function () {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const themeBtn = document.getElementById("theme-toggle");
  function sysDark() { return window.matchMedia("(prefers-color-scheme: dark)").matches; }
  function curScheme() { return (meta.content === "dark" || meta.content === "light") ? meta.content : (sysDark() ? "dark" : "light"); }
  function syncTheme() {
    const c = curScheme();
    themeBtn.textContent = c === "dark" ? "Light theme" : "Dark theme";
  }
  themeBtn.addEventListener("click", () => {
    const next = curScheme() === "dark" ? "light" : "dark";
    const sys = sysDark() ? "dark" : "light";
    try { next === sys ? localStorage.removeItem("color-scheme") : localStorage.setItem("color-scheme", next); } catch (_) {}
    meta.content = next === sys ? "light dark" : next;
    syncTheme();
  });
  syncTheme();

  let state = { sessionId: null, mandateId: null };
  const el = (id) => document.getElementById(id);

  function log(msg, url) {
    const box = el("log-box");
    if (box.textContent.trim() === "Waiting for Testnet session...") box.textContent = "";
    const row = document.createElement("div");
    row.className = "log-entry";
    const ts = new Date().toLocaleTimeString();
    row.textContent = `[${ts}] ${msg} `;
    if (url) {
      const a = document.createElement("a");
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = "View on Stellar Expert";
      row.appendChild(a);
    }
    box.prepend(row);
  }

  function updateBalances(b) {
    if (!b) return;
    if (b.ownerXlm !== undefined) el("bal-owner").textContent = `${Number(b.ownerXlm).toFixed(2)} XLM`;
    if (b.agentXlm !== undefined) el("bal-agent").textContent = `${Number(b.agentXlm).toFixed(2)} XLM`;
    if (b.vendorXlm !== undefined) el("bal-vendor").textContent = `${Number(b.vendorXlm).toFixed(2)} XLM`;
  }

  function stroopsToXlm(s) {
    return (Number(s) / 10_000_000).toFixed(2);
  }

  function renderMandate(m) {
    if (!m) return;
    const status = m.revoked ? "REVOKED" : "ACTIVE";
    const spent = stroopsToXlm(m.spent);
    const max = stroopsToXlm(m.max_total);
    const cap = stroopsToXlm(m.per_tx_cap);
    el("mandate-summary").textContent =
      `Mandate #${m.id} [${status}] | Spent: ${spent} / ${max} XLM | Per-Tx Cap: ${cap} XLM | Expires Ledger: ${m.expires_at_ledger}`;
  }

  function renderReceipts(receipts) {
    const body = el("receipts-body");
    body.innerHTML = "";
    if (!receipts || !receipts.length) {
      body.innerHTML = '<tr><td colspan="5" style="color: var(--muted);">No receipts recorded on-chain yet.</td></tr>';
      return;
    }
    for (const r of receipts) {
      const tr = document.createElement("tr");
      const hashHex = Array.isArray(r.receipt_hash)
        ? r.receipt_hash.map((b) => b.toString(16).padStart(2, "0")).join("")
        : String(r.receipt_hash);
      tr.innerHTML = `
        <th scope="row">${r.seq}</th>
        <td>${r.memo}</td>
        <td class="num">${stroopsToXlm(r.amount)}</td>
        <td class="num">${r.ledger}</td>
        <td class="mono">${hashHex.slice(0, 24)}...</td>
      `;
      body.appendChild(tr);
    }
  }

  async function postJson(url, payload) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  async function loadConfig() {
    const cfg = await (await fetch("/api/config")).json();
    el("contract-id").textContent = cfg.contractId || "Not deployed yet";
    el("sac-id").textContent = cfg.xlmSacId || "--";
    if (cfg.contractExplorerUrl) {
      el("contract-link").href = cfg.contractExplorerUrl;
    }
    if (cfg.verificationTxs?.createMandate) {
      log("Contract live on Stellar Testnet (Protocol 30).", cfg.contractExplorerUrl);
    }
  }

  el("btn-init").addEventListener("click", async () => {
    const btn = el("btn-init");
    btn.disabled = true;
    btn.textContent = "Funding via Friendbot...";
    try {
      const data = await postJson("/api/session/init", {});
      state.sessionId = data.sessionId;
      state.mandateId = null;
      el("session-status").textContent = "Testnet Ready";
      el("session-status").className = "pill pill-ok";
      updateBalances({
        ownerXlm: data.owner.balanceXlm,
        agentXlm: data.agent.balanceXlm,
        vendorXlm: data.vendor.balanceXlm,
      });
      el("actor-keys").textContent =
        `Owner: ${data.owner.publicKey.slice(0, 10)}... | Agent: ${data.agent.publicKey.slice(0, 10)}... | Vendor: ${data.vendor.publicKey.slice(0, 10)}...`;
      el("btn-create").disabled = false;
      log("Funded Owner, Agent, and Vendor accounts with Testnet XLM via Friendbot.");
    } catch (e) {
      log("Init error: " + e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "1. Re-Fund Fresh Actors";
    }
  });

  el("btn-create").addEventListener("click", async () => {
    const btn = el("btn-create");
    btn.disabled = true;
    try {
      const data = await postJson("/api/mandate/create", {
        sessionId: state.sessionId,
        maxTotalXlm: Number(el("inp-max").value),
        perTxCapXlm: Number(el("inp-cap").value),
        ttlLedgers: Number(el("inp-ttl").value),
        label: el("inp-label").value,
      });
      state.mandateId = data.mandateId;
      renderMandate(data.mandate);
      renderReceipts([]);
      updateBalances(data.balances);
      el("btn-spend").disabled = false;
      el("btn-attack").disabled = false;
      el("btn-revoke").disabled = false;
      log(`Mandate #${data.mandateId} created and escrowed on-chain.`, data.explorerUrl);
    } catch (e) {
      log("Create mandate error: " + e.message);
    } finally {
      btn.disabled = false;
    }
  });

  el("btn-spend").addEventListener("click", async () => {
    const btn = el("btn-spend");
    btn.disabled = true;
    try {
      const data = await postJson("/api/agent/spend", {
        sessionId: state.sessionId,
        mandateId: state.mandateId,
        amountXlm: Number(el("inp-spend").value),
        memo: el("inp-memo").value,
      });
      renderMandate(data.mandate);
      renderReceipts(data.receipts);
      updateBalances(data.balances);
      log(`Agent spent ${el("inp-spend").value} XLM (Remaining: ${data.remainingXlm} XLM).`, data.explorerUrl);
    } catch (e) {
      log("Spend rejected on-chain: " + e.message);
    } finally {
      btn.disabled = false;
    }
  });

  el("btn-attack").addEventListener("click", async () => {
    const btn = el("btn-attack");
    btn.disabled = true;
    try {
      await postJson("/api/agent/spend", {
        sessionId: state.sessionId,
        mandateId: state.mandateId,
        amountXlm: 25,
        memo: "PROMPT_INJECTION_DRAIN_ATTEMPT",
      });
      log("Unexpectedly succeeded?!");
    } catch (e) {
      log("ATTACK BLOCKED BY SOROBAN: " + e.message);
    } finally {
      btn.disabled = false;
    }
  });

  el("btn-revoke").addEventListener("click", async () => {
    const btn = el("btn-revoke");
    btn.disabled = true;
    try {
      const data = await postJson("/api/mandate/revoke", {
        sessionId: state.sessionId,
        mandateId: state.mandateId,
      });
      renderMandate(data.mandate);
      updateBalances(data.balances);
      log(`Owner revoked Mandate #${state.mandateId}; refunded ${data.refundedXlm} XLM.`, data.explorerUrl);
    } catch (e) {
      log("Revoke error: " + e.message);
    } finally {
      btn.disabled = false;
    }
  });

  loadConfig();
})();
