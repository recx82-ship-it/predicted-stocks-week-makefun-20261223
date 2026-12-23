// Steady Momentum Week — sandbox entrypoint for predicted-stocks-week-01.
//
// The make.fun sandbox runs this file offline, twice, and expects exactly
// one artefact: /output/PREDICTED.json, byte-identical to the bind receipt
// committed at the repository root. The live trading bot lives in
// node/bot.mjs and runs on the entrant's own machine; nothing here trades,
// reads secrets, or touches the network.

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// In the sandbox the repository is mounted at /bot; locally the receipt
// sits beside this file. Prefer the sandbox mount when it exists so the
// graded copy is always the committed one.
const candidates = ["/bot/PREDICTED.json", join(here, "PREDICTED.json")];
const source = candidates.find((path) => existsSync(path));

if (!source) {
  console.error("PREDICTED.json not found in /bot or beside main.ts");
  process.exit(1);
}

const outputDir = existsSync("/output") ? "/output" : join(here, "output");
mkdirSync(outputDir, { recursive: true });
copyFileSync(source, join(outputDir, "PREDICTED.json"));
console.log(`bind receipt copied from ${source} to ${outputDir}/PREDICTED.json`);
