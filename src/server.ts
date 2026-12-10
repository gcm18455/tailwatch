// TailWatch HTTP server — Express, static frontend + JSON API.
// No API key ever leaves the server: the browser only talks to /api/*.
import express from "express";
import fs from "fs";
import path from "path";
import { config } from "./config";
import { runScan, getLatest, checkWallet } from "./agent";

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

app.get("/api/status", (_req, res) => {
  const latest = getLatest();
  res.json({
    ok: true,
    mode: config.proMode ? "pro" : "public",
    cg_base_url: config.cgBaseUrl,
    api_key_configured: config.proMode,
    scan_interval_minutes: config.scanIntervalMinutes,
    last_scan_at: latest?.time ?? null,
    last_scan_id: latest?.scan_id ?? null,
    pools_scored: latest?.pools_scored ?? 0,
    uptime_sec: Math.round(process.uptime()),
  });
});

app.post("/api/scan", async (_req, res) => {
  try {
    const summary = await runScan();
    res.json({ ok: true, summary });
  } catch (e) {
    res.status(503).json({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});

app.get("/api/latest", (_req, res) => {
  const latest = getLatest();
  if (!latest) {
    res.json({ ok: true, latest: null, message: "no scan yet — POST /api/scan to run one" });
    return;
  }
  res.json({ ok: true, latest });
});

app.get("/api/decisions", (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
  try {
    const file = path.join(config.dataDir, "decisions.jsonl");
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
    const rows = lines
      .slice(-limit)
      .map((l) => JSON.parse(l) as unknown)
      .reverse();
    res.json({ ok: true, count: rows.length, decisions: rows });
  } catch {
    res.json({ ok: true, count: 0, decisions: [], message: "no decisions logged yet" });
  }
});

app.get("/api/wallet/:address", async (req, res) => {
  try {
    const report = await checkWallet(req.params.address);
    res.json({ ok: true, report });
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});

app.use((_req, res) => res.status(404).json({ ok: false, error: "not found" }));

app.listen(config.port, () => {
  console.log(`TailWatch listening on :${config.port} (mode=${config.proMode ? "pro" : "public"})`);
  setTimeout(() => {
    runScan().catch((e: unknown) => console.error("boot scan failed:", e));
  }, 2000);
  setInterval(() => {
    runScan().catch((e: unknown) => console.error("scheduled scan failed:", e));
  }, config.scanIntervalMinutes * 60_000);
});
