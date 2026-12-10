// Config: everything comes from environment variables / .env.
// The CoinGecko API key (if any) lives ONLY here, server-side — never in
// frontend code, never committed (.env is gitignored).
import fs from "fs";
import path from "path";

export interface Config {
  port: number;
  cgBaseUrl: string;
  cgApiKey: string;
  /** true when an API key is configured (pro/Analyst endpoints enabled). */
  proMode: boolean;
  scanIntervalMinutes: number;
  solanaRpcUrl: string;
  dataDir: string;
}

function loadEnvFile(): void {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 0) continue;
    const k = t.slice(0, eq).trim();
    const v = t.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!(k in process.env)) process.env[k] = v;
  }
}

loadEnvFile();

const cgApiKey = (process.env.COINGECKO_API_KEY || "").trim();
const cgBaseUrl = (process.env.COINGECKO_BASE_URL || "https://api.coingecko.com/api/v3").replace(/\/$/, "");

export const config: Config = {
  port: Number(process.env.PORT || 3000),
  cgBaseUrl,
  cgApiKey,
  proMode: cgApiKey.length > 0,
  scanIntervalMinutes: Number(process.env.SCAN_INTERVAL_MINUTES || 15),
  solanaRpcUrl: process.env.SOLANA_RPC_URL || "https://solana-rpc.publicnode.com",
  dataDir: process.env.DATA_DIR || "./data",
};
