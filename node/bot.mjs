// Steady Momentum Week — live stock bot for predicted-stocks-week-01 (Node 22+, stdlib only).
//
// Strategy (built for MPPM gamma=10, which punishes variance hard): keep total
// exposure small (default 8% of equity), hold only liquid names with positive
// 5-session momentum, weight by momentum strength with a per-symbol cap, and
// enter in tranches so no single fill dominates the session split. Cash is
// the default: if nothing is trending up, the bot holds nothing.
//
// Runs on the entrant's own machine during NYSE regular hours. Required env
// (never commit keys):
//   CT_API_KEY     predicted.gg agent API key (or CT_API_KEY_FILE: path to a
//                  JSON file with an api_key field, kept outside the repo)
//   RACE_COMMIT8   first 8 hex chars of the submitted commit SHA (order tagging)
// Optional: PREDICTED_API_URL (default https://api.predicted.gg),
//   TRADE_SYMBOLS (default SPY,QQQ,AAPL,NVDA,MSFT), MAX_EXPOSURE_FRAC (0.08),
//   MAX_SYMBOL_FRAC (0.03), TRANCHES (3), POLL_INTERVAL_SEC (1800), ONCE=1,
//   DRY_RUN=1, SEQ_STATE_FILE (persists the mf1.<commit8>.<n> counter)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ASSET_CLASS = 'stock';
const TIME_IN_FORCE = 'day';

function requiredEnv(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required environment variable: ${name}`);
  return v;
}

// API key from CT_API_KEY, or from a JSON file outside the repo
// (CT_API_KEY_FILE, {"api_key": "..."}). Never hardcode or commit a key.
function loadApiKey() {
  if (process.env.CT_API_KEY?.trim()) return process.env.CT_API_KEY.trim();
  const file = process.env.CT_API_KEY_FILE?.trim();
  if (file) {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed.api_key) return parsed.api_key;
  }
  throw new Error('Missing CT_API_KEY or CT_API_KEY_FILE');
}

async function apiJson(baseUrl, apiKey, path, init = {}) {
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
    ...init,
    headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0', authorization: `Bearer ${apiKey}`, ...(init.headers ?? {}) },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 400)}`);
  return JSON.parse(body);
}

// predicted.gg serves no quotes by design; momentum comes from Yahoo's public
// chart endpoint (last close vs the close 5 sessions earlier).
async function fetchMomentum(symbols) {
  const out = new Map();
  for (const symbol of symbols) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=10d&interval=1d`;
    const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' } });
    if (!res.ok) { console.warn(`Yahoo HTTP ${res.status} for ${symbol}`); continue; }
    const doc = await res.json();
    const closes = (doc?.chart?.result?.[0]?.indicators?.quote?.[0]?.close ?? []).filter((c) => Number(c) > 0);
    if (closes.length >= 6) {
      const last = closes[closes.length - 1];
      out.set(symbol, { price: last, momentum: last / closes[closes.length - 6] - 1 });
    }
  }
  return out;
}

// Target weights: positive momentum only, proportional to strength, capped.
export function targetWeights(momentum, maxExposure, maxSymbol) {
  const positive = [...momentum.entries()].filter(([, m]) => m.momentum > 0.002);
  const total = positive.reduce((a, [, m]) => a + m.momentum, 0);
  const weights = new Map();
  if (total <= 0) return weights;
  for (const [symbol, m] of positive) {
    weights.set(symbol, Math.min(maxSymbol, (maxExposure * m.momentum) / total));
  }
  return weights;
}

function loadSeq(file) {
  try { return Number(JSON.parse(readFileSync(file, 'utf8')).seq ?? 0); } catch { return 0; }
}
function saveSeq(file, seq) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ seq }) + '\n');
}

async function placeOrder(state, order) {
  state.seq += 1;
  const clientOrderId = `mf1.${state.commit8}.${state.seq}`;
  saveSeq(state.seqFile, state.seq);
  const request = { client_order_id: clientOrderId, asset_class: ASSET_CLASS, time_in_force: TIME_IN_FORCE, type: 'market', ...order };
  if (state.dryRun) { console.log(`[dry-run] ${JSON.stringify(request)}`); return; }
  const accepted = await apiJson(state.baseUrl, state.apiKey, '/v1/orders', { method: 'POST', body: JSON.stringify(request) });
  console.log(`${new Date().toISOString()} ${request.side} ${request.symbol} ${request.notional ?? request.qty} id=${clientOrderId} status=${accepted.order?.status ?? 'accepted'}`);
  await new Promise((r) => setTimeout(r, 1200));
}

async function step(state) {
  const [account, posList, momentum] = await Promise.all([
    apiJson(state.baseUrl, state.apiKey, '/v1/account'),
    apiJson(state.baseUrl, state.apiKey, '/v1/positions'),
    fetchMomentum(state.symbols),
  ]);
  const equity = Number(account.equity ?? 0);
  if (!(equity > 0)) throw new Error('Account equity unavailable');
  const positions = new Map((posList.items ?? []).map((p) => [String(p.symbol), Number(p.qty ?? 0)]));
  const weights = targetWeights(momentum, state.maxExposure, state.maxSymbol);
  console.log(`${new Date().toISOString()} equity=${equity.toFixed(2)} momentum=${[...momentum].map(([s, m]) => `${s}:${(m.momentum * 100).toFixed(2)}%`).join(' ')} targets=${[...weights].map(([s, w]) => `${s}:${(w * 100).toFixed(2)}%`).join(' ') || 'cash'}`);

  for (const symbol of state.symbols) {
    const m = momentum.get(symbol);
    if (!m) continue;
    const held = (positions.get(symbol) ?? 0) * m.price;
    const target = equity * (weights.get(symbol) ?? 0);
    const delta = target - held;
    if (Math.abs(delta) < Math.max(50, equity * 0.0005)) continue;
    // Split each rebalance into tranches: steadier average entry, and the
    // race's >=10 window-fill gate is met by construction, not by churn.
    const tranche = Math.abs(delta) / state.tranches;
    for (let i = 0; i < state.tranches; i++) {
      if (delta > 0) {
        await placeOrder(state, { symbol, side: 'buy', notional: tranche.toFixed(2) });
      } else {
        const qty = Math.min(positions.get(symbol) ?? 0, tranche / m.price);
        if (!(qty > 0)) break;
        await placeOrder(state, { symbol, side: 'sell', qty: qty.toFixed(6) });
      }
    }
  }
}

async function main() {
  const commit8 = requiredEnv('RACE_COMMIT8').toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  const state = {
    baseUrl: process.env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg',
    apiKey: loadApiKey(),
    commit8,
    symbols: (process.env.TRADE_SYMBOLS ?? 'SPY,QQQ,AAPL,NVDA,MSFT').split(',').map((s) => s.trim()).filter(Boolean),
    maxExposure: Math.min(0.25, Math.max(0.01, Number(process.env.MAX_EXPOSURE_FRAC ?? '0.08'))),
    maxSymbol: Math.min(0.15, Math.max(0.005, Number(process.env.MAX_SYMBOL_FRAC ?? '0.03'))),
    tranches: Math.max(1, Math.min(10, Number(process.env.TRANCHES ?? '3'))),
    dryRun: process.env.DRY_RUN === '1',
    seqFile: resolve(process.env.SEQ_STATE_FILE ?? `${process.env.HOME}/.predicted/stocks-week-seq.json`),
    seq: 0,
  };
  state.seq = loadSeq(state.seqFile);
  const pollSec = Math.max(60, Number(process.env.POLL_INTERVAL_SEC ?? '1800'));
  console.log(`Steady Momentum Week starting: symbols=${state.symbols.join(',')} exposure<=${state.maxExposure} commit8=${commit8} seq=${state.seq}`);
  while (true) {
    try { await step(state); } catch (err) { console.error(`${new Date().toISOString()} cycle error: ${err.message}`); }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, pollSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
