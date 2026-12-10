// TailWatch agent — the sense → research → decide → log loop.
// Sense: poll CoinGecko new pools (public) and, in pro mode, trending pools
//   + megafilter. Research: score every pool from real pool attributes;
//   in pro mode enrich the top 10 by volume with token info + top holders.
// Decide: risk score 0-100 + verdict, each factor citing its source field.
// Log: every decision is appended to data/decisions.jsonl (traceable) and
//   the latest scan is kept in data/latest.json + memory.
import fs from "fs";
import path from "path";
import { config } from "./config";
import * as cg from "./coingecko";
import { scorePool, type NewPool, type ProEnrichment, type ScoreResult } from "./scoring";
import { getTokenAccountsByOwner, getSolBalance } from "./solana";

export interface Decision {
  scan_id: string;
  time: string;
  mode: "public" | "pro";
  token_address: string;
  token_symbol: string;
  pool_address: string;
  dex: string;
  pool_created_at: string;
  price_usd: string | null;
  fdv_usd: string | null;
  reserve_in_usd: string | null;
  score: number;
  verdict: "Watch" | "Deep-dive" | "Avoid";
  factors: ScoreResult["factors"];
  unavailable: string[];
  sources: string[];
}

export interface ScanSummary {
  scan_id: string;
  time: string;
  mode: "public" | "pro";
  pools_seen: number;
  pools_scored: number;
  verdict_counts: { Watch: number; "Deep-dive": number; Avoid: number };
  errors: string[];
  decisions: Decision[];
  pro_features: { trending: boolean; megafilter: boolean; enrichment: boolean };
}

const SOL_MINT = "So11111111111111111111111111111111111111112";

let latest: ScanSummary | null = null;
/** mint -> latest pool price (USD) from the newest scan, for wallet pricing. */
const poolPriceByMint = new Map<string, number>();
let scanning = false;

function dataPath(name: string): string {
  fs.mkdirSync(config.dataDir, { recursive: true });
  return path.join(config.dataDir, name);
}

function symbolFromName(name: string): string {
  const base = name.split("/")[0].trim();
  return base || "UNKNOWN";
}

function trimJsonl(file: string, keepLines: number): void {
  try {
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
    if (lines.length > keepLines) {
      fs.writeFileSync(file, lines.slice(-keepLines).join("\n") + "\n");
    }
  } catch {
    /* file may not exist yet */
  }
}

export function getLatest(): ScanSummary | null {
  return latest;
}

export async function runScan(): Promise<ScanSummary> {
  if (scanning) {
    if (latest) return latest;
    throw new Error("scan already in progress");
  }
  scanning = true;
  const now = new Date();
  const scanId = `scan-${now.toISOString().replace(/[-:]/g, "").replace(/\..+/, "")}`;
  const mode = config.proMode ? "pro" : "public";
  const errors: string[] = [];
  const pools = new Map<string, NewPool>();
  const sourceSet = new Set<string>();

  try {
    // Sense — new pools, pages 1-2 (public, verified keyless).
    for (const page of [1, 2]) {
      const r = await cg.getNewPools(page);
      if (!r.ok || !r.data) {
        errors.push(`new_pools page ${page}: ${r.error || `HTTP ${r.status}`}`);
        if (r.status === 429) break; // back off, retry next scheduled run
        continue;
      }
      for (const p of r.data) pools.set(p.address, p);
      sourceSet.add(`GET /onchain/networks/solana/new_pools [${r.source || "coingecko"}]`);
    }

    // Sense — trending pools (CoinGecko pro, GeckoTerminal fallback in public).
    let trendingOk = false;
    let megaOk = false;
    const t = await cg.getTrendingPools();
    if (t.ok && t.data) {
      trendingOk = true;
      sourceSet.add(`GET /onchain/networks/solana/trending_pools [${t.source || "coingecko"}]`);
      for (const p of t.data) pools.set(p.address, p);
    } else {
      errors.push(`trending_pools: ${t.error || `HTTP ${t.status}`}`);
    }
    // Sense — megafilter (Analyst only, CoinGecko, no fallback).
    if (config.proMode) {
      const m = await cg.megafilter({ reserve_in_usd_min: "1000" });
      if (m.ok && m.data) {
        megaOk = true;
        sourceSet.add("GET /onchain/pools/megafilter?networks=solana&checks=good_gt_score [coingecko]");
        for (const p of m.data) pools.set(p.address, p);
      } else {
        errors.push(`megafilter: ${m.error || `HTTP ${m.status}`}`);
      }
    }

    // Research + decide.
    const list = [...pools.values()];
    // Enrich the top 3 by 24h volume (rate-limit friendly): token info
    // (CoinGecko pro / GeckoTerminal public) + OHLCV for the top 2.
    const byVol = [...list].sort((a, b) => Number(b.volume_usd.h24 || 0) - Number(a.volume_usd.h24 || 0));
    const enrichment = new Map<string, ProEnrichment>();
    for (const p of byVol.slice(0, 3)) {
      const addr = p.base_token_address;
      const info = await cg.getTokenEnrichment(addr);
      if (!info.ok || !info.data) {
        errors.push(`token info ${addr.slice(0, 8)}\u2026: ${info.error || `HTTP ${info.status}`}`);
        continue;
      }
      const pro: ProEnrichment = { ...info.data };
      if (config.proMode) {
        const holders = await cg.getTop10Share(addr);
        if (holders.ok && holders.data !== undefined && holders.data !== null) {
          pro.top10Share = holders.data;
        } else if (!holders.ok) {
          errors.push(`top_holders ${addr.slice(0, 8)}\u2026: ${holders.error || `HTTP ${holders.status}`}`);
        }
      }
      enrichment.set(addr, pro);
    }
    for (const p of byVol.slice(0, 2)) {
      const o = await cg.getPoolOhlcvRange(p.address);
      if (o.ok && o.data !== undefined && o.data !== null) {
        const e = enrichment.get(p.base_token_address) || {};
        e.ohlcvRangePct = o.data;
        enrichment.set(p.base_token_address, e);
      } else if (!o.ok) {
        errors.push(`ohlcv ${p.address.slice(0, 8)}\u2026: ${o.error || `HTTP ${o.status}`}`);
      }
    }

    const nowMs = now.getTime();
    const decisions: Decision[] = list.map((p) => {
      const res = scorePool(p, nowMs, enrichment.get(p.base_token_address) || {});
      return {
        scan_id: scanId,
        time: now.toISOString(),
        mode,
        token_address: p.base_token_address,
        token_symbol: symbolFromName(p.name),
        pool_address: p.address,
        dex: p.dex,
        pool_created_at: p.pool_created_at,
        price_usd: p.base_token_price_usd,
        fdv_usd: p.fdv_usd,
        reserve_in_usd: p.reserve_in_usd,
        score: res.score,
        verdict: res.verdict,
        factors: res.factors,
        unavailable: res.unavailable,
        sources: [...sourceSet],
      };
    });
    decisions.sort((a, b) => b.score - a.score);

    // Update the in-memory price map for wallet mode.
    poolPriceByMint.clear();
    for (const p of list) {
      const price = Number(p.base_token_price_usd);
      if (p.base_token_address && Number.isFinite(price) && price > 0) {
        poolPriceByMint.set(p.base_token_address, price);
      }
    }

    const summary: ScanSummary = {
      scan_id: scanId,
      time: now.toISOString(),
      mode,
      pools_seen: pools.size,
      pools_scored: decisions.length,
      verdict_counts: {
        Watch: decisions.filter((d) => d.verdict === "Watch").length,
        "Deep-dive": decisions.filter((d) => d.verdict === "Deep-dive").length,
        Avoid: decisions.filter((d) => d.verdict === "Avoid").length,
      },
      errors,
      decisions,
      pro_features: { trending: trendingOk, megafilter: megaOk, enrichment: enrichment.size > 0 },
    };

    // Log — append every decision (traceable), keep the file bounded.
    const logPath = dataPath("decisions.jsonl");
    fs.appendFileSync(logPath, decisions.map((d) => JSON.stringify(d)).join("\n") + "\n");
    trimJsonl(logPath, 500);
    fs.writeFileSync(dataPath("latest.json"), JSON.stringify(summary, null, 2));
    latest = summary;
    return summary;
  } finally {
    scanning = false;
  }
}

// ---- wallet mode ----
export interface WalletHoldingView {
  mint: string;
  amount: number;
  price_usd: number | null;
  value_usd: number | null;
  price_source: string;
}

export interface WalletReport {
  address: string;
  time: string;
  mode: "public" | "pro";
  holdings: WalletHoldingView[];
  total_value_usd: number | null;
  priced_count: number;
  unpriced_count: number;
  baseline: { time: string; total_value_usd: number } | null;
  change_vs_baseline_usd: number | null;
  change_vs_baseline_pct: number | null;
  rpc_url: string;
  rpc_errors: string[];
  notes: string[];
}

function readSnapshots(address: string): Array<{ time: string; total_value_usd: number | null }> {
  try {
    const file = dataPath("wallet-snapshots.jsonl");
    return fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { address: string; time: string; total_value_usd: number | null })
      .filter((s) => s.address === address);
  } catch {
    return [];
  }
}

export async function checkWallet(address: string): Promise<WalletReport> {
  const now = new Date().toISOString();
  const notes: string[] = [];
  const { holdings, rpcUrl, errors } = await getTokenAccountsByOwner(address);
  const sol = await getSolBalance(address).catch((e: Error) => {
    errors.push(`getBalance: ${e.message}`);
    return null;
  });

  // Price everything: pool prices from the latest scan first (no extra
  // calls), then CoinGecko token_price for the rest (keyless: 1 address
  // per call, capped at 5 mints per wallet check).
  const priceMap = new Map<string, { usd: number; source: string }>();
  for (const h of holdings) {
    const poolPrice = poolPriceByMint.get(h.mint);
    if (poolPrice !== undefined) {
      priceMap.set(h.mint, { usd: poolPrice, source: "CoinGecko new_pools pool price (latest scan)" });
    }
  }
  const needPrice = holdings.map((h) => h.mint).filter((m) => !priceMap.has(m));
  if (needPrice.length > 0) {
    const tp = await cg.getTokenPrices(needPrice);
    if (!tp.ok) notes.push(`token_price lookup failed: ${tp.error || `HTTP ${tp.status}`} — some holdings shown unpriced`);
    for (const [mint, v] of Object.entries(tp.data || {})) {
      if (v && Number.isFinite(v.usd)) priceMap.set(mint, { usd: v.usd, source: "CoinGecko /simple/token_price/solana" });
    }
    if (needPrice.length > 5) {
      notes.push("Priced up to 5 mints via /simple/token_price (keyless limit: 1 address per call); the rest show as unpriced unless seen in the latest scan.");
    }
  }
  const sp = await cg.getSimplePrices(["solana"]);
  const solPrice = sp.data?.solana?.usd ?? null;
  if (solPrice === null) notes.push("SOL price lookup failed — SOL shown unpriced");

  const views: WalletHoldingView[] = [];
  if (sol !== null && sol > 0) {
    views.push({
      mint: SOL_MINT,
      amount: sol,
      price_usd: solPrice,
      value_usd: solPrice !== null ? sol * solPrice : null,
      price_source: solPrice !== null ? "CoinGecko /simple/price (solana)" : "unavailable",
    });
  }
  for (const h of holdings) {
    const p = priceMap.get(h.mint);
    views.push({
      mint: h.mint,
      amount: h.amount,
      price_usd: p?.usd ?? null,
      value_usd: p ? h.amount * p.usd : null,
      price_source: p?.source ?? "unavailable in public mode (token not listed on CoinGecko / not in latest scan)",
    });
  }

  let total: number | null = null;
  let priced = 0;
  let unpriced = 0;
  for (const v of views) {
    if (v.value_usd !== null) {
      total = (total ?? 0) + v.value_usd;
      priced++;
    } else {
      unpriced++;
    }
  }

  // Baseline: first snapshot with a value for this address (PnL vs first sighting).
  const snaps = readSnapshots(address);
  const baselineSnap = snaps.find((s) => s.total_value_usd !== null) || null;
  const baseline = baselineSnap ? { time: baselineSnap.time, total_value_usd: baselineSnap.total_value_usd as number } : null;
  const changeUsd = baseline && total !== null ? total - baseline.total_value_usd : null;
  const changePct = changeUsd !== null && baseline && baseline.total_value_usd > 0 ? (changeUsd / baseline.total_value_usd) * 100 : null;
  if (!baseline) notes.push("No baseline yet — this snapshot becomes the baseline for future PnL.");
  notes.push("PnL is measured vs the first TailWatch snapshot of this wallet (no cost basis on-chain).");

  fs.appendFileSync(dataPath("wallet-snapshots.jsonl"), JSON.stringify({ address, time: now, total_value_usd: total }) + "\n");

  return {
    address,
    time: now,
    mode: config.proMode ? "pro" : "public",
    holdings: views,
    total_value_usd: total,
    priced_count: priced,
    unpriced_count: unpriced,
    baseline,
    change_vs_baseline_usd: changeUsd,
    change_vs_baseline_pct: changePct,
    rpc_url: rpcUrl,
    rpc_errors: errors,
    notes,
  };
}
