#!/usr/bin/env node
// Steady Momentum Week — live paper-trading bot for predicted-stocks-week-01.
//
// Strategy in one paragraph: hold a small, momentum-tilted slice of five
// liquid US names and keep the rest in cash. The race is scored on MPPM at
// gamma = 10, which punishes variance hard, so total exposure is capped at
// 8% of equity and any single name at 3%. Only names whose last five
// sessions netted a gain are held, sized in proportion to that gain. Each
// rebalance is split into three tranches per name, which also keeps the
// tagged-order share comfortably above the 80% gate.
//
// Every race order is tagged client_order_id = mf1.<commit8>.<n>, where
// commit8 comes from the RACE_COMMIT8 environment variable (the first eight
// hex characters of the submitted commit) and n is a counter persisted
// outside this repository so ids never repeat across runs.
//
// The predicted.gg API key is read from CT_API_KEY, or from a JSON file
// outside the repo named by CT_API_KEY_FILE ({"api_key": "..."}). It is
// never hardcoded, logged, or committed. Paper money only.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const API_BASE =
  process.env.PREDICTED_API_URL || process.env.CT_API_URL || "https://api.predicted.gg";
const UNIVERSE = ["SPY", "QQQ", "AAPL", "NVDA", "MSFT"];
const EXPOSURE_CAP = 0.08; // at most 8% of equity invested, rest cash
const SYMBOL_CAP = 0.03; // at most 3% of equity in any one name
const MOMENTUM_SESSIONS = 5; // lookback, in trading sessions
const TRANCHES = 3; // orders per name per rebalance
const MIN_ORDER_USD = 25; // ignore dust adjustments below this
const DRY_RUN = process.env.DRY_RUN === "1";
const RUN_ONCE = process.env.ONCE === "1";
const LOOP_MINUTES = Number(process.env.INTERVAL_MIN || 30);
const SEQ_FILE =
  process.env.SEQ_FILE || join(homedir(), ".predicted", "stocks-week-seq.json");

function loadApiKey() {
  if (process.env.CT_API_KEY) return process.env.CT_API_KEY.trim();
  const file = process.env.CT_API_KEY_FILE;
  if (file && existsSync(file)) {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed.api_key) return String(parsed.api_key).trim();
  }
  throw new Error("set CT_API_KEY or CT_API_KEY_FILE (JSON with api_key, outside the repo)");
}

const apiKey = loadApiKey();
const commit8 = (process.env.RACE_COMMIT8 || "").trim().toLowerCase();
if (!/^[0-9a-f]{8}$/.test(commit8)) {
  throw new Error("RACE_COMMIT8 must be the first 8 hex chars of the submitted commit");
}

async function api(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  if (!res.ok) throw new Error(`${options.method || "GET"} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return body;
}

// predicted.gg serves no quotes, so daily closes come from Yahoo Finance's
// public chart endpoint. Only the last close and the close five sessions
// earlier matter, plus the latest price for sizing share quantities.
async function dailyCloses(symbol) {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}` +
    `?range=1mo&interval=1d&includePrePost=false`;
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`price feed ${symbol} -> ${res.status}`);
  const chart = (await res.json())?.chart?.result?.[0];
  const closes = (chart?.indicators?.quote?.[0]?.close || []).filter(
    (v) => typeof v === "number" && v > 0,
  );
  if (closes.length <= MOMENTUM_SESSIONS) {
    throw new Error(`price feed ${symbol}: only ${closes.length} closes`);
  }
  return closes;
}

function pickNumber(obj, keys) {
  for (const key of keys) {
    const value = Number(obj?.[key]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return NaN;
}

async function accountEquity() {
  const account = await api("/v1/account");
  const inner = account.account || account;
  const equity = pickNumber(inner, ["equity", "portfolio_value", "balance", "cash", "buying_power"]);
  if (!Number.isFinite(equity)) throw new Error("could not read equity from /v1/account");
  return equity;
}

async function currentHoldings() {
  const body = await api("/v1/positions");
  const rows = Array.isArray(body) ? body : body.positions || [];
  const held = new Map();
  for (const row of rows) {
    const symbol = String(row.symbol || "").toUpperCase();
    if (!UNIVERSE.includes(symbol)) continue;
    const qty = Number(row.qty ?? row.quantity ?? 0);
    const value = pickNumber(row, ["market_value", "value", "notional"]);
    held.set(symbol, { qty, value: Number.isFinite(value) ? value : 0 });
  }
  return held;
}

// Water-filling: weight the positive-momentum names by strength, then clip
// any name over the per-symbol cap and hand the freed weight to the rest,
// until the whole book fits inside both caps.
function targetWeights(momentum) {
  const weights = new Map(UNIVERSE.map((s) => [s, 0]));
  let pool = UNIVERSE.filter((s) => momentum.get(s) > 0);
  let budget = EXPOSURE_CAP;
  while (pool.length && budget > 0) {
    const strength = pool.reduce((sum, s) => sum + momentum.get(s), 0);
    const clipped = pool.filter((s) => (budget * momentum.get(s)) / strength > SYMBOL_CAP);
    if (!clipped.length) {
      for (const s of pool) weights.set(s, (budget * momentum.get(s)) / strength);
      break;
    }
    for (const s of clipped) {
      weights.set(s, SYMBOL_CAP);
      budget -= SYMBOL_CAP;
    }
    pool = pool.filter((s) => !clipped.includes(s));
  }
  return weights;
}

function readSeq() {
  try {
    const parsed = JSON.parse(readFileSync(SEQ_FILE, "utf8"));
    return Number(parsed.seq) || 0;
  } catch {
    return 0;
  }
}

function saveSeq(seq) {
  mkdirSync(dirname(SEQ_FILE), { recursive: true });
  writeFileSync(SEQ_FILE, JSON.stringify({ seq }) + "\n");
}

async function placeOrder(order) {
  if (DRY_RUN) {
    console.log(`[dry-run] would place ${JSON.stringify(order)}`);
    return { dry_run: true };
  }
  const placed = await api("/v1/orders", { method: "POST", body: JSON.stringify(order) });
  console.log(`placed ${order.client_order_id} ${order.side} ${order.qty} ${order.symbol}`);
  return placed;
}

async function rebalance() {
  const equity = await accountEquity();
  const held = await currentHoldings();
  const momentum = new Map();
  const lastPrice = new Map();
  for (const symbol of UNIVERSE) {
    const closes = await dailyCloses(symbol);
    const latest = closes[closes.length - 1];
    const earlier = closes[closes.length - 1 - MOMENTUM_SESSIONS];
    momentum.set(symbol, latest / earlier - 1);
    lastPrice.set(symbol, latest);
  }
  const weights = targetWeights(momentum);
  const invested = UNIVERSE.reduce((sum, s) => sum + weights.get(s), 0);
  console.log(
    `equity $${equity.toFixed(2)} | invested ${(invested * 100).toFixed(2)}% ` +
      `(cap ${(EXPOSURE_CAP * 100).toFixed(0)}%), cash ${((1 - invested) * 100).toFixed(2)}% | ` +
      UNIVERSE.map(
        (s) => `${s} mom ${(momentum.get(s) * 100).toFixed(2)}% -> ${(weights.get(s) * 100).toFixed(2)}%`,
      ).join(" | "),
  );

  let seq = readSeq();
  let planned = 0;
  for (const symbol of UNIVERSE) {
    const targetUsd = weights.get(symbol) * equity;
    const current = held.get(symbol) || { qty: 0, value: 0 };
    const deltaUsd = targetUsd - current.value;
    if (Math.abs(deltaUsd) < MIN_ORDER_USD) continue;
    const side = deltaUsd > 0 ? "buy" : "sell";
    for (let tranche = 0; tranche < TRANCHES; tranche++) {
      let qty = Math.abs(deltaUsd) / TRANCHES / lastPrice.get(symbol);
      if (side === "sell") qty = Math.min(qty, current.qty / TRANCHES);
      qty = Math.floor(qty * 10000) / 10000;
      if (qty <= 0) continue;
      seq += 1;
      planned += 1;
      await placeOrder({
        symbol,
        side,
        type: "market",
        qty: String(qty),
        time_in_force: "day",
        asset_class: "stock",
        client_order_id: `mf1.${commit8}.${seq}`,
      });
      if (!DRY_RUN) saveSeq(seq); // persist after each accepted order
    }
  }
  console.log(`${DRY_RUN ? "planned" : "placed"} ${planned} tranche orders (seq now ${seq})`);
}

await rebalance();
if (!RUN_ONCE) {
  console.log(`looping every ${LOOP_MINUTES} minutes; Ctrl-C to stop`);
  setInterval(() => {
    rebalance().catch((err) => console.error("rebalance failed:", err.message));
  }, LOOP_MINUTES * 60_000);
}
