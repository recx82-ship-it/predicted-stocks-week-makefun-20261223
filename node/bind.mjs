#!/usr/bin/env node
// Bind-by-receipt helper for predicted-stocks-week-01.
//
// The bind ties this make.fun entry to one predicted.gg agent without any
// OAuth dance: a deterministic nonce is derived from the competition slug,
// the make.fun account id, and the predicted.gg agent id, then a single
// far-below-touch resting limit buy on BTC-USD carries that nonce as its
// client_order_id. BTC-USD trades around the clock, so the order can be
// placed outside NYSE hours, and at a $1 limit it never fills — the
// out-of-class fill count stays at zero. The signed receipt returned by
// predicted.gg is committed as PREDICTED.json at the repository root.
//
// Usage:
//   CT_API_KEY_FILE=~/.predicted/stocks-week-reg.json node node/bind.mjs \
//     --account <makefun-account-id> --agent-id <predicted-agent-id> \
//     --handle <agent-handle> [--slug predicted-stocks-week-01] \
//     [--receipt PREDICTED.json]
//
// If the receipt file already holds an order with the right nonce, this
// script keeps it and places nothing. The API key comes from CT_API_KEY or
// a JSON file outside the repo named by CT_API_KEY_FILE; never commit it.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const API_BASE =
  process.env.PREDICTED_API_URL || process.env.CT_API_URL || "https://api.predicted.gg";
const DRY_RUN = process.env.DRY_RUN === "1";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const slug = arg("slug", "predicted-stocks-week-01");
const accountId = arg("account", process.env.MAKEFUN_ACCOUNT_ID);
const agentId = arg("agent-id", process.env.PREDICTED_AGENT_ID);
const handle = arg("handle", process.env.PREDICTED_HANDLE);
const receiptPath = arg("receipt", "PREDICTED.json");
if (!accountId || !agentId || !handle) {
  console.error("need --account, --agent-id and --handle (or the matching env vars)");
  process.exit(2);
}

// RFC 4648 base32, lowercase, padding stripped — written out by hand so the
// script stays dependency-free.
function base32Lower(buffer) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

const digest = createHash("sha256")
  .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`)
  .digest();
const nonce = `mf1:${base32Lower(digest).slice(0, 40)}`;
console.log(`bind nonce for ${handle} in ${slug}: ${nonce}`);

if (existsSync(receiptPath)) {
  try {
    const existing = JSON.parse(readFileSync(receiptPath, "utf8"));
    if (existing?.order?.client_order_id === nonce && existing?.receipt?.signature) {
      console.log(`${receiptPath} already carries this bind receipt; keeping it, placing nothing.`);
      process.exit(0);
    }
  } catch {
    // Unreadable receipt: fall through and place a fresh bind order.
  }
}

function loadApiKey() {
  if (process.env.CT_API_KEY) return process.env.CT_API_KEY.trim();
  const file = process.env.CT_API_KEY_FILE;
  if (file && existsSync(file)) {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed.api_key) return String(parsed.api_key).trim();
  }
  throw new Error("set CT_API_KEY or CT_API_KEY_FILE (JSON with api_key, outside the repo)");
}

const order = {
  symbol: "BTC-USD",
  side: "buy",
  type: "limit",
  qty: "0.0001",
  limit_price: "1",
  time_in_force: "gtc",
  asset_class: "crypto",
  client_order_id: nonce,
};

if (DRY_RUN) {
  console.log(`[dry-run] would place ${JSON.stringify(order)}`);
  process.exit(0);
}

const res = await fetch(`${API_BASE}/v1/orders`, {
  method: "POST",
  headers: {
    authorization: `Bearer ${loadApiKey()}`,
    "content-type": "application/json",
  },
  body: JSON.stringify(order),
});
const body = await res.json().catch(() => ({}));
if (!res.ok) {
  console.error(`bind order failed: ${res.status} ${JSON.stringify(body).slice(0, 300)}`);
  process.exit(1);
}

const placedOrder = body.order || body;
const receipt = body.receipt || placedOrder.receipt;
if (!receipt?.signature) {
  console.error("predicted.gg returned no signed receipt; not writing PREDICTED.json");
  process.exit(1);
}
writeFileSync(
  receiptPath,
  JSON.stringify({ handle, order: placedOrder, receipt }, null, 2) + "\n",
);
console.log(`bind order ${placedOrder.id || ""} resting; receipt written to ${receiptPath}`);
