// TailWatch risk scoring — pure functions, no I/O.
// Every factor cites the exact CoinGecko field it was computed from.
// Scores are TailWatch's own judgement, NOT a CoinGecko field.

export interface PoolTxBucket {
  buys: number;
  sells: number;
  buyers: number;
  sellers: number;
  unique_traders: number;
}

export interface NewPool {
  address: string;
  name: string;
  pool_created_at: string;
  fdv_usd: string | null;
  market_cap_usd: string | null;
  reserve_in_usd: string | null;
  base_token_price_usd: string | null;
  base_token_address: string;
  quote_token_address: string;
  dex: string;
  price_change_percentage: { m5: string; h1: string; h24: string };
  volume_usd: { h1: string; h24: string };
  transactions: { h24: PoolTxBucket };
}

export interface ProEnrichment {
  /** GT Score 0-100 (higher = better). Pro/Analyst only. */
  gtScore?: number | null;
  /** Mint authority address, or null when renounced/unknown. Pro only. */
  mintAuthority?: string | null;
  /** Freeze authority address, or null when renounced/unknown. Pro only. */
  freezeAuthority?: string | null;
  /** Share of supply held by top 10 holders, 0-1. Pro only. */
  top10Share?: number | null;
  /** Net buy/sell pressure from top traders. Pro only. */
  topTradersNetBuys?: number | null;
  /** Token-level total reserve in USD (GeckoTerminal token info, public). */
  reserveUsd?: number | null;
  /** OHLCV high-low range as % of mean close (public via GeckoTerminal). */
  ohlcvRangePct?: number | null;
  /** Pump.fun-style launchpad graduation %, 0-100 (public via GeckoTerminal). */
  graduationPct?: number | null;
}

export interface ScoreFactor {
  factor: string;
  points: number;
  max: number;
  value: string;
  source: string;
}

export type Verdict = "Watch" | "Deep-dive" | "Avoid";

export interface ScoreResult {
  score: number;
  verdict: Verdict;
  factors: ScoreFactor[];
  /** Pro-only signals that were unavailable in this run (public mode). */
  unavailable: string[];
}

const SRC_NEW_POOLS = "GET /onchain/networks/solana/new_pools";

function num(x: string | null | undefined): number | null {
  if (x === null || x === undefined || x === "") return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

export function scorePool(pool: NewPool, nowMs: number, pro: ProEnrichment = {}): ScoreResult {
  const factors: ScoreFactor[] = [];
  const unavailable: string[] = [];

  // 1. Age — brand-new pools are the riskiest (rug window).
  const createdMs = Date.parse(pool.pool_created_at);
  const ageMin = Number.isFinite(createdMs) ? Math.max(0, (nowMs - createdMs) / 60000) : null;
  if (ageMin === null) {
    factors.push({ factor: "pool_age_unknown", points: 10, max: 25, value: "pool_created_at missing", source: `${SRC_NEW_POOLS} · attributes.pool_created_at` });
  } else if (ageMin < 60) {
    factors.push({ factor: "pool_age_lt_1h", points: 25, max: 25, value: `${Math.round(ageMin)} min old`, source: `${SRC_NEW_POOLS} · attributes.pool_created_at` });
  } else if (ageMin < 360) {
    factors.push({ factor: "pool_age_lt_6h", points: 15, max: 25, value: `${Math.round(ageMin / 60)} h old`, source: `${SRC_NEW_POOLS} · attributes.pool_created_at` });
  } else if (ageMin < 1440) {
    factors.push({ factor: "pool_age_lt_24h", points: 8, max: 25, value: `${Math.round(ageMin / 60)} h old`, source: `${SRC_NEW_POOLS} · attributes.pool_created_at` });
  } else {
    factors.push({ factor: "pool_age_ok", points: 0, max: 25, value: `${Math.round(ageMin / 60)} h old`, source: `${SRC_NEW_POOLS} · attributes.pool_created_at` });
  }

  // 2. Liquidity — reserve_in_usd is null for most brand-new pools; fall back
  //    to the token-level total reserve from token info when available.
  const reserve = num(pool.reserve_in_usd) ?? (pro.reserveUsd ?? null);
  const reserveSrc =
    num(pool.reserve_in_usd) !== null
      ? `${SRC_NEW_POOLS} · attributes.reserve_in_usd`
      : "GET /onchain/networks/solana/tokens/{address} · attributes.total_reserve_in_usd";
  if (reserve === null) {
    factors.push({ factor: "liquidity_unknown", points: 15, max: 15, value: "reserve unknown (pool + token)", source: `${SRC_NEW_POOLS} · attributes.reserve_in_usd` });
  } else if (reserve < 1000) {
    factors.push({ factor: "liquidity_thin", points: 12, max: 15, value: `$${reserve.toFixed(0)} reserve`, source: reserveSrc });
  } else if (reserve < 10000) {
    factors.push({ factor: "liquidity_low", points: 6, max: 15, value: `$${reserve.toFixed(0)} reserve`, source: reserveSrc });
  } else {
    factors.push({ factor: "liquidity_ok", points: 0, max: 15, value: `$${reserve.toFixed(0)} reserve`, source: reserveSrc });
  }

  // 3. Trader concentration — how many distinct wallets traded in 24h.
  const tx = pool.transactions?.h24;
  const traders = tx ? tx.unique_traders : null;
  if (traders === null || traders === undefined) {
    factors.push({ factor: "traders_unknown", points: 10, max: 15, value: "unique_traders missing", source: `${SRC_NEW_POOLS} · attributes.transactions.h24.unique_traders` });
  } else if (traders <= 2) {
    factors.push({ factor: "traders_tiny", points: 15, max: 15, value: `${traders} unique traders (24h)`, source: `${SRC_NEW_POOLS} · attributes.transactions.h24.unique_traders` });
  } else if (traders <= 5) {
    factors.push({ factor: "traders_few", points: 10, max: 15, value: `${traders} unique traders (24h)`, source: `${SRC_NEW_POOLS} · attributes.transactions.h24.unique_traders` });
  } else if (traders <= 10) {
    factors.push({ factor: "traders_low", points: 5, max: 15, value: `${traders} unique traders (24h)`, source: `${SRC_NEW_POOLS} · attributes.transactions.h24.unique_traders` });
  } else {
    factors.push({ factor: "traders_ok", points: 0, max: 15, value: `${traders} unique traders (24h)`, source: `${SRC_NEW_POOLS} · attributes.transactions.h24.unique_traders` });
  }

  // 4. Sell-side absence — buys exist but nobody has ever sold.
  const buys = tx ? tx.buys : 0;
  const sells = tx ? tx.sells : 0;
  if (buys > 0 && sells === 0) {
    factors.push({ factor: "no_sells_observed", points: 10, max: 10, value: `${buys} buys / 0 sells (24h)`, source: `${SRC_NEW_POOLS} · attributes.transactions.h24.buys/sells` });
  } else if (buys + sells > 0 && sells / (buys + sells) < 0.1) {
    factors.push({ factor: "sell_ratio_tiny", points: 5, max: 10, value: `${buys} buys / ${sells} sells (24h)`, source: `${SRC_NEW_POOLS} · attributes.transactions.h24.buys/sells` });
  } else {
    factors.push({ factor: "sell_side_ok", points: 0, max: 10, value: `${buys} buys / ${sells} sells (24h)`, source: `${SRC_NEW_POOLS} · attributes.transactions.h24.buys/sells` });
  }

  // 5. Volatility — violent 24h / 5m moves.
  const ch24 = num(pool.price_change_percentage?.h24);
  const ch5 = num(pool.price_change_percentage?.m5);
  let volPts = 0;
  const volBits: string[] = [];
  if (ch24 !== null) {
    volBits.push(`h24 ${ch24.toFixed(1)}%`);
    if (Math.abs(ch24) > 50) volPts += 10;
    else if (Math.abs(ch24) > 25) volPts += 5;
  }
  if (ch5 !== null) {
    volBits.push(`m5 ${ch5.toFixed(1)}%`);
    if (Math.abs(ch5) > 20) volPts += 5;
  }
  factors.push({ factor: "volatility", points: Math.min(volPts, 15), max: 15, value: volBits.join(", ") || "n/a", source: `${SRC_NEW_POOLS} · attributes.price_change_percentage` });

  // 6. FDV vs volume — valuation far above actual trading.
  const fdv = num(pool.fdv_usd);
  const vol24 = num(pool.volume_usd?.h24);
  if (fdv !== null && vol24 !== null) {
    if (vol24 === 0) {
      factors.push({ factor: "no_volume", points: 5, max: 10, value: `FDV $${fdv.toFixed(0)} / $0 volume (24h)`, source: `${SRC_NEW_POOLS} · attributes.fdv_usd, volume_usd.h24` });
    } else if (fdv / vol24 > 100) {
      factors.push({ factor: "fdv_vs_volume_high", points: 10, max: 10, value: `FDV $${fdv.toFixed(0)} / $${vol24.toFixed(0)} volume (24h)`, source: `${SRC_NEW_POOLS} · attributes.fdv_usd, volume_usd.h24` });
    } else {
      factors.push({ factor: "fdv_vs_volume_ok", points: 0, max: 10, value: `FDV $${fdv.toFixed(0)} / $${vol24.toFixed(0)} volume (24h)`, source: `${SRC_NEW_POOLS} · attributes.fdv_usd, volume_usd.h24` });
    }
  } else {
    factors.push({ factor: "fdv_vs_volume_unknown", points: 5, max: 10, value: "fdv or volume missing", source: `${SRC_NEW_POOLS} · attributes.fdv_usd, volume_usd.h24` });
  }

  // 7. OHLCV volatility — real high-low range over the last 30 daily candles.
  if (pro.ohlcvRangePct !== undefined && pro.ohlcvRangePct !== null) {
    const v = `high-low range ${pro.ohlcvRangePct.toFixed(0)}% of mean close (30d)`;
    const src = "GET /onchain/networks/solana/pools/{address}/ohlcv/day · attributes.ohlcv_list";
    if (pro.ohlcvRangePct > 100) factors.push({ factor: "ohlcv_range_huge", points: 10, max: 10, value: v, source: src });
    else if (pro.ohlcvRangePct > 50) factors.push({ factor: "ohlcv_range_high", points: 5, max: 10, value: v, source: src });
    else factors.push({ factor: "ohlcv_range_ok", points: 0, max: 10, value: v, source: src });
  }

  // 8. Launchpad graduation — bonding curve progress (pump.fun-style).
  if (pro.graduationPct !== undefined && pro.graduationPct !== null) {
    const v = `bonding curve ${pro.graduationPct.toFixed(0)}% graduated`;
    const src = "GET /onchain/networks/solana/tokens/{address} · attributes.launchpad_details.graduation_percentage";
    if (pro.graduationPct < 50) factors.push({ factor: "graduation_low", points: 5, max: 5, value: v, source: src });
    else factors.push({ factor: "graduation_ok", points: 0, max: 5, value: v, source: src });
  }

  // 9-11. Pro-only signals (Analyst endpoints). Skipped in public mode, flagged.
  if (pro.gtScore === undefined || pro.gtScore === null) {
    unavailable.push("GT Score — GET /onchain/networks/solana/tokens/{address} (requires API key)");
  } else if (pro.gtScore < 30) {
    factors.push({ factor: "gt_score_low", points: 10, max: 10, value: `GT Score ${pro.gtScore}`, source: "GET /onchain/networks/solana/tokens/{address} · attributes.gt_score" });
  } else if (pro.gtScore < 60) {
    factors.push({ factor: "gt_score_mid", points: 5, max: 10, value: `GT Score ${pro.gtScore}`, source: "GET /onchain/networks/solana/tokens/{address} · attributes.gt_score" });
  } else {
    factors.push({ factor: "gt_score_ok", points: 0, max: 10, value: `GT Score ${pro.gtScore}`, source: "GET /onchain/networks/solana/tokens/{address} · attributes.gt_score" });
  }

  if (pro.mintAuthority === undefined && pro.freezeAuthority === undefined) {
    unavailable.push("mint/freeze authority — GET /onchain/networks/solana/tokens/{address} (requires API key)");
  } else {
    if (pro.mintAuthority) factors.push({ factor: "mint_authority_active", points: 10, max: 10, value: `mint authority ${pro.mintAuthority.slice(0, 8)}…`, source: "GET /onchain/networks/solana/tokens/{address} · attributes.mint_authority" });
    if (pro.freezeAuthority) factors.push({ factor: "freeze_authority_active", points: 5, max: 10, value: `freeze authority ${pro.freezeAuthority.slice(0, 8)}…`, source: "GET /onchain/networks/solana/tokens/{address} · attributes.freeze_authority" });
  }

  if (pro.top10Share === undefined || pro.top10Share === null) {
    unavailable.push("top-10 holder share — GET /onchain/networks/solana/tokens/{address}/top_holders (Analyst only)");
  } else if (pro.top10Share > 0.5) {
    factors.push({ factor: "holders_concentrated", points: 10, max: 10, value: `top 10 hold ${(pro.top10Share * 100).toFixed(1)}%`, source: "GET /onchain/networks/solana/tokens/{address}/top_holders" });
  } else if (pro.top10Share > 0.3) {
    factors.push({ factor: "holders_mid", points: 5, max: 10, value: `top 10 hold ${(pro.top10Share * 100).toFixed(1)}%`, source: "GET /onchain/networks/solana/tokens/{address}/top_holders" });
  } else {
    factors.push({ factor: "holders_ok", points: 0, max: 10, value: `top 10 hold ${(pro.top10Share * 100).toFixed(1)}%`, source: "GET /onchain/networks/solana/tokens/{address}/top_holders" });
  }

  const score = Math.min(100, factors.reduce((s, f) => s + f.points, 0));
  const verdict: Verdict = score >= 65 ? "Avoid" : score >= 40 ? "Deep-dive" : "Watch";
  return { score, verdict, factors, unavailable };
}
