// CoinGecko API client — dual source.
// Primary: CoinGecko API (base URL from env; pro mode sends x-cg-pro-api-key).
// Fallback: GeckoTerminal API (api.geckoterminal.com/api/v2) — CoinGecko's
//   own onchain data product, same response shapes, no key required.
// Why a fallback: verified 2026-12-10, keyless calls to api.coingecko.com
//   onchain endpoints are NOT reliably served — the origin returns 401 and
//   a 200 only arrives when Cloudflare happens to serve a cached copy
//   (new_pools returned 200, then 401 45s later for the same URL).
//   /simple/* endpoints are genuinely public and stay CoinGecko-only.
// Pro/Analyst-only endpoints with no GeckoTerminal equivalent (megafilter,
//   top_holders, top_traders) stay pro-gated and report available:false
//   instead of calling. Every result records which host served it so the
//   decision log can cite the real source.
import { config } from "./config";
import type { NewPool, ProEnrichment } from "./scoring";

export interface CgResult<T> {
  ok: boolean;
  status: number;
  /** false = endpoint is gated behind an API key in the current mode. */
  available: boolean;
  source?: "coingecko" | "geckoterminal";
  data?: T;
  error?: string;
  retryAfterSec?: number;
}

const GT_BASE = "https://api.geckoterminal.com/api/v2";

function proGated<T>(name: string): CgResult<T> {
  return {
    ok: false,
    status: 401,
    available: false,
    error: `${name} requires a CoinGecko API key (Analyst plan or above). Running in public mode without a key — set COINGECKO_API_KEY to enable.`,
  };
}

// ---- throttle: serialize calls, min gap between them (shared quota is tight) ----
let lastCallAt = 0;
let queue: Promise<void> = Promise.resolve();
function throttle(): Promise<void> {
  const gap = config.proMode ? 300 : 3000;
  const run = queue.then(async () => {
    const wait = gap - (Date.now() - lastCallAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCallAt = Date.now();
  });
  queue = run.catch(() => undefined);
  return run;
}

// ---- tiny in-memory cache (also remembers which host served the data) ----
const cache = new Map<string, { at: number; ttl: number; data: unknown; source: "coingecko" | "geckoterminal" }>();
function cached<T>(key: string): { data: T; source: "coingecko" | "geckoterminal" } | undefined {
  const e = cache.get(key);
  if (e && Date.now() - e.at < e.ttl) return { data: e.data as T, source: e.source };
  return undefined;
}

interface RawResp {
  status: number;
  json: unknown;
  error: string;
  retryAfterSec?: number;
}

async function cgRequest(base: string, path: string, headers: Record<string, string>): Promise<RawResp> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(`${base}${path}`, { headers, signal: ctrl.signal });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-JSON body */
    }
    if (res.status === 429) {
      const ra = Number(res.headers.get("retry-after") || 60);
      return { status: 429, json, error: `rate limited (429), retry after ${ra}s`, retryAfterSec: ra };
    }
    if (!res.ok) {
      const j = json as { status?: { error_message?: string }; error?: string } | null;
      const msg = j?.status?.error_message || j?.error || text.slice(0, 200) || `HTTP ${res.status}`;
      return { status: res.status, json, error: msg };
    }
    return { status: 200, json, error: "" };
  } catch (e) {
    return { status: 0, json: null, error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * GET with CoinGecko primary + GeckoTerminal fallback for onchain paths.
 * Falls back on 401 (key-gated at origin), 429, 5xx and network errors.
 * Does NOT fall back on 404 (wrong path) or for /simple/* paths.
 */
async function cgGet<T>(path: string, opts: { cacheKey?: string; ttlMs?: number } = {}): Promise<CgResult<T>> {
  if (opts.cacheKey) {
    const hit = cached<T>(opts.cacheKey);
    if (hit !== undefined) return { ok: true, status: 200, available: true, source: hit.source, data: hit.data };
  }
  const headers: Record<string, string> = { accept: "application/json" };
  if (config.proMode) headers["x-cg-pro-api-key"] = config.cgApiKey;

  await throttle();
  const primary = await cgRequest(config.cgBaseUrl, path, headers);
  if (primary.status === 200) {
    if (opts.cacheKey && opts.ttlMs) cache.set(opts.cacheKey, { at: Date.now(), ttl: opts.ttlMs, data: primary.json, source: "coingecko" });
    return { ok: true, status: 200, available: true, source: "coingecko", data: primary.json as T };
  }
  const canFallback =
    path.startsWith("/onchain/") && (primary.status === 401 || primary.status === 0 || primary.status >= 500);
  if (!canFallback) {
    return { ok: false, status: primary.status, available: true, error: primary.error, retryAfterSec: primary.retryAfterSec };
  }
  // GeckoTerminal paths have no /onchain segment:
  //   CoinGecko /onchain/networks/solana/new_pools
  //   GeckoTerminal /networks/solana/new_pools
  const gtPath = path.replace(/^\/onchain/, "");
  await throttle();
  const fb = await cgRequest(GT_BASE, gtPath, { accept: "application/json" });
  if (fb.status === 200) {
    if (opts.cacheKey && opts.ttlMs) cache.set(opts.cacheKey, { at: Date.now(), ttl: opts.ttlMs, data: fb.json, source: "geckoterminal" });
    return { ok: true, status: 200, available: true, source: "geckoterminal", data: fb.json as T };
  }
  return {
    ok: false,
    status: fb.status,
    available: true,
    error: `coingecko: ${primary.error} | geckoterminal: ${fb.error}`,
    retryAfterSec: fb.retryAfterSec ?? primary.retryAfterSec,
  };
}

// ---- response parsing ----
interface RawPool {
  id: string;
  attributes: Record<string, unknown>;
  relationships: {
    base_token?: { data?: { id?: string } };
    quote_token?: { data?: { id?: string } };
    dex?: { data?: { id?: string } };
  };
}

function stripNetwork(id: string | undefined): string {
  return (id || "").replace(/^solana_/, "");
}

export function parseNewPool(raw: RawPool): NewPool {
  const a = raw.attributes as Record<string, any>;
  const tx = (a.transactions || {}) as Record<string, any>;
  const h24 = (tx.h24 || {}) as Record<string, number>;
  const pc = (a.price_change_percentage || {}) as Record<string, string>;
  const vol = (a.volume_usd || {}) as Record<string, string>;
  return {
    address: String(a.address || ""),
    name: String(a.name || ""),
    pool_created_at: String(a.pool_created_at || ""),
    fdv_usd: a.fdv_usd === null || a.fdv_usd === undefined ? null : String(a.fdv_usd),
    market_cap_usd: a.market_cap_usd === null || a.market_cap_usd === undefined ? null : String(a.market_cap_usd),
    reserve_in_usd: a.reserve_in_usd === null || a.reserve_in_usd === undefined ? null : String(a.reserve_in_usd),
    base_token_price_usd: a.base_token_price_usd === null || a.base_token_price_usd === undefined ? null : String(a.base_token_price_usd),
    base_token_address: stripNetwork(raw.relationships?.base_token?.data?.id),
    quote_token_address: stripNetwork(raw.relationships?.quote_token?.data?.id),
    dex: raw.relationships?.dex?.data?.id || "",
    price_change_percentage: { m5: String(pc.m5 ?? ""), h1: String(pc.h1 ?? ""), h24: String(pc.h24 ?? "") },
    volume_usd: { h1: String(vol.h1 ?? ""), h24: String(vol.h24 ?? "") },
    transactions: {
      h24: {
        buys: Number(h24.buys || 0),
        sells: Number(h24.sells || 0),
        buyers: Number(h24.buyers || 0),
        sellers: Number(h24.sellers || 0),
        unique_traders: Number(h24.unique_traders || 0),
      },
    },
  };
}

interface NewPoolsResponse {
  data: RawPool[];
}

function poolsResult(r: CgResult<NewPoolsResponse>): CgResult<NewPool[]> {
  if (!r.ok || !r.data) return { ok: r.ok, status: r.status, available: r.available, source: r.source, error: r.error, retryAfterSec: r.retryAfterSec };
  return { ok: true, status: 200, available: true, source: r.source, data: r.data.data.map(parseNewPool) };
}

/** Newest Solana pools. CoinGecko primary, GeckoTerminal fallback (verified 2026-12-10). */
export async function getNewPools(page = 1): Promise<CgResult<NewPool[]>> {
  const r = await cgGet<NewPoolsResponse>(`/onchain/networks/solana/new_pools?page=${page}`, {
    cacheKey: `new_pools:${page}`,
    ttlMs: 60_000,
  });
  return poolsResult(r);
}

/** Trending pools on Solana. Pro: CoinGecko. Public: GeckoTerminal (best-effort). */
export async function getTrendingPools(): Promise<CgResult<NewPool[]>> {
  const r = await cgGet<NewPoolsResponse>("/onchain/networks/solana/trending_pools", { cacheKey: "trending", ttlMs: 120_000 });
  return poolsResult(r);
}

/** Analyst-only: server-side pool screen (GET with query params). No GT equivalent. */
export async function megafilter(params: Record<string, string> = {}): Promise<CgResult<NewPool[]>> {
  if (!config.proMode) return proGated("megafilter");
  const q = new URLSearchParams({ page: "1", networks: "solana", checks: "good_gt_score", ...params });
  const r = await cgGet<NewPoolsResponse>(`/onchain/pools/megafilter?${q.toString()}`, { cacheKey: `mega:${q.toString()}`, ttlMs: 120_000 });
  return poolsResult(r);
}

/**
 * Token enrichment.
 * Pro: CoinGecko token info (GT Score, mint/freeze authority when present).
 * Public: GeckoTerminal token info (price, FDV, total reserve, launchpad
 *   graduation). GT Score / authorities stay unavailable and are flagged.
 * A missing field is reported as unavailable, never invented.
 */
export async function getTokenEnrichment(address: string): Promise<CgResult<ProEnrichment>> {
  const r = await cgGet<{ data?: { attributes?: Record<string, unknown> } }>(
    `/onchain/networks/solana/tokens/${address}`,
    { cacheKey: `token:${address}`, ttlMs: 300_000 },
  );
  if (!r.ok || !r.data) return { ok: r.ok, status: r.status, available: r.available, source: r.source, error: r.error };
  const a = r.data.data?.attributes || {};
  const gt = a.gt_score === null || a.gt_score === undefined ? null : Number(a.gt_score);
  const reserve = a.total_reserve_in_usd === null || a.total_reserve_in_usd === undefined ? null : Number(a.total_reserve_in_usd);
  const lp = a.launchpad_details as { graduation_percentage?: number } | undefined;
  let grad = lp?.graduation_percentage === undefined || lp?.graduation_percentage === null ? null : Number(lp.graduation_percentage);
  if (grad !== null && Number.isFinite(grad) && grad <= 1) grad = grad * 100;
  return {
    ok: true,
    status: 200,
    available: true,
    source: r.source,
    data: {
      gtScore: Number.isFinite(gt as number) ? (gt as number) : null,
      mintAuthority: typeof a.mint_authority === "string" ? a.mint_authority : null,
      freezeAuthority: typeof a.freeze_authority === "string" ? a.freeze_authority : null,
      top10Share: null, // filled by getTop10Share (Analyst only)
      reserveUsd: Number.isFinite(reserve as number) ? (reserve as number) : null,
      graduationPct: grad !== null && Number.isFinite(grad) ? grad : null,
    },
  };
}

/** Analyst-only: top 10 holders share. No GeckoTerminal equivalent. */
export async function getTop10Share(address: string): Promise<CgResult<number | null>> {
  if (!config.proMode) return proGated("top_holders");
  const r = await cgGet<{ data?: Array<{ attributes?: { percentage?: string | number } }> }>(
    `/onchain/networks/solana/tokens/${address}/top_holders`,
    { cacheKey: `holders:${address}`, ttlMs: 300_000 },
  );
  if (!r.ok || !r.data) return { ok: r.ok, status: r.status, available: r.available, source: r.source, error: r.error };
  const rows = r.data.data || [];
  let sum = 0;
  let n = 0;
  for (const row of rows.slice(0, 10)) {
    const p = Number(row.attributes?.percentage);
    if (Number.isFinite(p)) {
      sum += p > 1 ? p / 100 : p;
      n++;
    }
  }
  return { ok: true, status: 200, available: true, source: r.source, data: n > 0 ? sum : null };
}

/** Analyst-only: top traders (raw rows, for the decision log). */
export async function getTopTraders(address: string): Promise<CgResult<unknown>> {
  if (!config.proMode) return proGated("top_traders");
  return cgGet(`/onchain/networks/solana/tokens/${address}/top_traders`, { cacheKey: `traders:${address}`, ttlMs: 300_000 });
}

/**
 * OHLCV for a pool. CoinGecko primary, GeckoTerminal fallback.
 * Returns the observed high-low range as % of the mean close (volatility).
 */
export async function getPoolOhlcvRange(poolAddress: string): Promise<CgResult<number | null>> {
  const r = await cgGet<{ data?: { attributes?: { ohlcv_list?: Array<[number, number, number, number, number, number]> } } }>(
    `/onchain/networks/solana/pools/${poolAddress}/ohlcv/day?aggregate=1&limit=30`,
    { cacheKey: `ohlcv:${poolAddress}`, ttlMs: 300_000 },
  );
  if (!r.ok || !r.data) return { ok: r.ok, status: r.status, available: r.available, source: r.source, error: r.error };
  const list = r.data.data?.attributes?.ohlcv_list || [];
  if (list.length === 0) return { ok: true, status: 200, available: true, source: r.source, data: null };
  let hi = -Infinity;
  let lo = Infinity;
  let closeSum = 0;
  for (const c of list) {
    hi = Math.max(hi, c[2]);
    lo = Math.min(lo, c[3]);
    closeSum += c[4];
  }
  const mean = closeSum / list.length;
  if (!(mean > 0)) return { ok: true, status: 200, available: true, source: r.source, data: null };
  return { ok: true, status: 200, available: true, source: r.source, data: ((hi - lo) / mean) * 100 };
}

/** Top pools for a token (liquidity depth). CoinGecko primary, GT fallback. */
export async function getTokenTopPools(address: string): Promise<CgResult<NewPool[]>> {
  const r = await cgGet<NewPoolsResponse>(`/onchain/networks/solana/tokens/${address}/pools`, { cacheKey: `tpools:${address}`, ttlMs: 300_000 });
  return poolsResult(r);
}

/** Public: USD price for Solana token mints known to CoinGecko.
 *  Unknown/new tokens return {} (no price) — never an invented price.
 *  Keyless tier allows 1 contract address per call, so this chunks by 1
 *  and caps at 5 mints per call-set (each chunk is cached + throttled). */
export async function getTokenPrices(addresses: string[]): Promise<CgResult<Record<string, { usd: number }>>> {
  if (addresses.length === 0) return { ok: true, status: 200, available: true, source: "coingecko", data: {} };
  const capped = addresses.slice(0, 5);
  const merged: Record<string, { usd: number }> = {};
  let firstError: CgResult<Record<string, { usd: number }>> | null = null;
  for (const addr of capped) {
    const r = await cgGet<Record<string, { usd: number }>>(
      `/simple/token_price/solana?contract_addresses=${encodeURIComponent(addr)}&vs_currencies=usd`,
      { cacheKey: `tp:${addr}`, ttlMs: 120_000 },
    );
    if (r.ok && r.data) {
      Object.assign(merged, r.data);
    } else {
      if (!firstError) firstError = r;
      if (r.status === 429) break; // quota exhausted — return what we have
    }
  }
  if (Object.keys(merged).length === 0 && firstError) return firstError;
  return { ok: true, status: 200, available: true, source: "coingecko", data: merged };
}

/** Public: USD price for known CoinGecko coin ids (solana, usd-coin, ...). */
export async function getSimplePrices(ids: string[]): Promise<CgResult<Record<string, { usd: number }>>> {
  if (ids.length === 0) return { ok: true, status: 200, available: true, source: "coingecko", data: {} };
  return cgGet<Record<string, { usd: number }>>(
    `/simple/price?ids=${encodeURIComponent(ids.join(","))}&vs_currencies=usd`,
    { cacheKey: `sp:${ids.join(",")}`, ttlMs: 60_000 },
  );
}
