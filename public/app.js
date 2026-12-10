// TailWatch frontend — vanilla JS, no build step. All numbers come from /api/*.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "—");
const fmtUsd = (n) => {
  if (n === null || n === undefined || n === "") return "—";
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  if (v === 0) return "$0";
  if (v < 0.01) return "$" + v.toPrecision(2);
  return "$" + v.toLocaleString(undefined, { maximumFractionDigits: 2 });
};

async function api(path, opts) {
  const r = await fetch(path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

async function loadStatus() {
  try {
    const s = await api("/api/status");
    const badge = $("modeBadge");
    badge.textContent = s.mode === "pro" ? "PRO MODE — Analyst key active" : "PUBLIC MODE — no API key";
    badge.className = "badge " + s.mode;
    $("statusLine").textContent = `CoinGecko base: ${s.cg_base_url} · auto-scan every ${s.scan_interval_minutes} min · uptime ${s.uptime_sec}s`;
    $("degradedNote").textContent = s.mode === "public"
      ? "Public mode: trending pools, token info (GT Score, mint/freeze authority), top holders/traders, OHLCV and megafilter are unavailable without an API key. Set COINGECKO_API_KEY to enable them."
      : "Pro mode: trending pools, megafilter, token info and top holders/traders are enabled.";
  } catch (e) {
    $("statusLine").textContent = "Backend unreachable: " + e.message;
  }
}

function renderSummary(latest) {
  if (!latest) return;
  $("cAvoid").textContent = latest.verdict_counts.Avoid;
  $("cDeep").textContent = latest.verdict_counts["Deep-dive"];
  $("cWatch").textContent = latest.verdict_counts.Watch;
  $("cPools").textContent = latest.pools_scored;
  $("scanInfo").textContent = `Last scan ${latest.scan_id} at ${new Date(latest.time).toLocaleString()} · ${latest.pools_seen} pools seen · mode: ${latest.mode}`;
  const errs = latest.errors || [];
  $("scanErrors").textContent = errs.length ? "Scan notes: " + errs.join(" | ") : "";
  const cards = $("cards");
  if (!latest.decisions.length) {
    cards.innerHTML = '<p class="muted">Scan returned no pools.</p>';
    return;
  }
  cards.innerHTML = latest.decisions.slice(0, 12).map((d) => {
    const cls = d.score >= 65 ? "high" : d.score < 40 ? "low" : "";
    const factors = d.factors.map((f) => `<tr><td>${esc(f.factor)}</td><td>+${f.points}</td><td>${esc(f.value)}</td></tr>`).join("");
    const unav = (d.unavailable || []).map((u) => `<li>${esc(u)}</li>`).join("");
    return `<div class="card">
      <h3>${esc(d.token_symbol)} <span class="muted">/ ${esc(d.dex || "?")}</span></h3>
      <span class="verdict ${d.verdict}">${d.verdict}</span>
      <div class="scorebar"><i class="${cls}" style="width:${d.score}%"></i></div>
      <div>Risk score <b>${d.score}</b> / 100</div>
      <div class="muted">price ${fmtUsd(d.price_usd)} · FDV ${fmtUsd(d.fdv_usd)} · reserve ${fmtUsd(d.reserve_in_usd)}</div>
      <div class="mono">pool ${esc(short(d.pool_address))} · token ${esc(short(d.token_address))}</div>
      <details><summary>Why this score — factors &amp; sources</summary>
        <table><thead><tr><th>Factor</th><th>Pts</th><th>Value (source field)</th></tr></thead><tbody>${factors}</tbody></table>
        <p class="muted">Sources: ${d.sources.map(esc).join(" · ")}</p>
        ${unav ? `<p class="muted">Not available in this mode:</p><ul class="muted">${unav}</ul>` : ""}
      </details>
    </div>`;
  }).join("");
}

async function loadLatest() {
  try {
    const j = await api("/api/latest");
    if (j.latest) renderSummary(j.latest);
  } catch (e) {
    $("scanInfo").textContent = "Could not load latest scan: " + e.message;
  }
}

async function loadLog() {
  try {
    const j = await api("/api/decisions?limit=20");
    if (!j.decisions.length) return;
    $("logBody").innerHTML = j.decisions.map((d) => {
      const top = [...d.factors].sort((a, b) => b.points - a.points)[0];
      return `<tr><td>${esc(new Date(d.time).toLocaleTimeString())}</td><td>${esc(d.token_symbol)}<br><span class="mono">${esc(short(d.token_address))}</span></td><td><b>${d.score}</b></td><td><span class="verdict ${d.verdict}">${d.verdict}</span></td><td>${top ? esc(top.factor) + " (+" + top.points + ") — " + esc(top.value) : "—"}</td></tr>`;
    }).join("");
  } catch { /* leave placeholder */ }
}

$("scanBtn").addEventListener("click", async () => {
  const btn = $("scanBtn");
  btn.disabled = true;
  btn.textContent = "Scanning…";
  $("scanInfo").textContent = "Scan running — fetching new pools from CoinGecko…";
  try {
    const j = await api("/api/scan", { method: "POST" });
    renderSummary(j.summary);
    loadLog();
  } catch (e) {
    $("scanInfo").textContent = "Scan failed: " + e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "▶ Run scan now";
  }
});

$("walletBtn").addEventListener("click", async () => {
  const addr = $("walletInput").value.trim();
  const out = $("walletOut");
  if (!addr) { out.innerHTML = '<p class="err">Enter a Solana wallet address first.</p>'; return; }
  out.innerHTML = '<p class="muted">Reading token accounts from Solana RPC, pricing with CoinGecko…</p>';
  try {
    const j = await api("/api/wallet/" + encodeURIComponent(addr));
    const r = j.report;
    const rows = r.holdings.map((h) => `<tr><td class="mono">${esc(short(h.mint))}</td><td>${h.amount}</td><td>${fmtUsd(h.price_usd)}</td><td>${h.value_usd === null ? "—" : "$" + h.value_usd.toFixed(2)}</td><td>${esc(h.price_source)}</td></tr>`).join("");
    const chg = r.change_vs_baseline_usd === null ? "—" : `${r.change_vs_baseline_usd >= 0 ? "+" : ""}$${r.change_vs_baseline_usd.toFixed(2)} (${r.change_vs_baseline_pct.toFixed(1)}%)`;
    out.innerHTML = `<p>Total value (priced holdings): <b>${r.total_value_usd === null ? "—" : "$" + r.total_value_usd.toFixed(2)}</b> · ${r.priced_count} priced / ${r.unpriced_count} unpriced</p>
      <p class="muted">Baseline: ${r.baseline ? esc(r.baseline.time) + " — $" + r.baseline.total_value_usd.toFixed(2) : "this snapshot is the baseline"} · Change vs baseline: <b>${chg}</b></p>
      <table><thead><tr><th>Mint</th><th>Amount</th><th>Price</th><th>Value</th><th>Price source</th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="muted">No token accounts found.</td></tr>'}</tbody></table>
      <p class="muted">${r.notes.map(esc).join("<br>")}${r.rpc_errors.length ? "<br>RPC notes: " + r.rpc_errors.map(esc).join(" | ") : ""}</p>`;
    document.querySelector("#walletPanel").scrollIntoView({ behavior: "instant", block: "start" });
  } catch (e) {
    out.innerHTML = `<p class="err">Wallet lookup failed: ${esc(e.message)}</p>`;
  }
});

// Focus view: ?view=wallet shows only the wallet panel.
if (new URLSearchParams(location.search).get("view") === "wallet") {
  document.body.classList.add("focus-wallet");
}

loadStatus();
loadLatest();
loadLog();
setInterval(() => { loadStatus(); loadLatest(); loadLog(); }, 60000);

// Deep links (also used for screenshots / demo):
//   #expand-first — open the first verdict card's reasons after render.
//   #wallet=<address> — run a wallet lookup on load.
if (location.hash === "#expand-first") {
  const t = setInterval(() => {
    const d = document.querySelector(".card details");
    if (d) { d.setAttribute("open", ""); clearInterval(t); }
  }, 500);
  setTimeout(() => clearInterval(t), 15000);
}
if (location.hash.startsWith("#wallet=")) {
  const addr = decodeURIComponent(location.hash.slice("#wallet=".length));
  $("walletInput").value = addr;
  setTimeout(() => $("walletBtn").click(), 800);
}
