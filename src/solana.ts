// Solana JSON-RPC client (public endpoints, no key) — used by wallet mode.
// Reads token accounts owned by a wallet, then TailWatch prices them with
// CoinGecko data (/simple/token_price + the latest scan's pool prices).

import { config } from "./config";

export interface TokenHolding {
  mint: string;
  amount: number;
  decimals: number;
  program: "spl-token" | "token-2022";
}

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

const FALLBACK_RPCS = ["https://api.mainnet-beta.solana.com"];

function isBase58Address(s: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
}

interface RpcResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

async function rpcCall(url: string, method: string, params: unknown[]): Promise<RpcResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: ctrl.signal,
    });
    const json = (await res.json()) as { result?: unknown; error?: { message?: string } };
    if (!res.ok || json.error) {
      return { ok: false, error: json.error?.message || `HTTP ${res.status}` };
    }
    return { ok: true, data: json.result };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

export async function getSolBalance(owner: string): Promise<number | null> {
  const rpcUrls = [config.solanaRpcUrl, ...FALLBACK_RPCS.filter((u) => u !== config.solanaRpcUrl)];
  for (const url of rpcUrls) {
    const r = await rpcCall(url, "getBalance", [owner]);
    if (r.ok) {
      const lamports = Number((r.data as { value?: number }).value);
      if (Number.isFinite(lamports)) return lamports / 1e9;
    }
  }
  return null;
}

export async function getTokenAccountsByOwner(owner: string): Promise<{ holdings: TokenHolding[]; rpcUrl: string; errors: string[] }> {
  if (!isBase58Address(owner)) {
    throw new Error("invalid Solana address (expected base58, 32-44 chars)");
  }
  const rpcUrls = [config.solanaRpcUrl, ...FALLBACK_RPCS.filter((u) => u !== config.solanaRpcUrl)];
  const errors: string[] = [];
  const holdings: TokenHolding[] = [];
  let usedUrl = rpcUrls[0];

  for (const program of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    let done = false;
    for (const url of rpcUrls) {
      const r = await rpcCall(url, "getTokenAccountsByOwner", [
        owner,
        { programId: program },
        { encoding: "jsonParsed" },
      ]);
      if (!r.ok) {
        errors.push(`${url} ${program.slice(0, 8)}…: ${r.error}`);
        continue;
      }
      usedUrl = url;
      const value = (r.data as { value?: Array<{ account?: { data?: { parsed?: { info?: { mint?: string; tokenAmount?: { uiAmount?: number; decimals?: number } } } } } }> }).value || [];
      for (const item of value) {
        const info = item.account?.data?.parsed?.info;
        if (!info?.mint) continue;
        const amt = info.tokenAmount?.uiAmount ?? 0;
        if (amt > 0) {
          holdings.push({
            mint: info.mint,
            amount: amt,
            decimals: info.tokenAmount?.decimals ?? 0,
            program: program === TOKEN_PROGRAM ? "spl-token" : "token-2022",
          });
        }
      }
      done = true;
      break;
    }
    if (!done) {
      // Both RPCs failed for this program — keep the errors, continue with the other.
    }
  }
  if (holdings.length === 0 && errors.length > 0) {
    throw new Error(`Solana RPC unreachable: ${errors.join(" | ")}`);
  }
  return { holdings, rpcUrl: usedUrl, errors };
}
