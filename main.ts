// Sandbox entrypoint for predicted-stocks-week-01 (Node 22, standard library only).
// The make.fun sandbox has no network and no secrets: this program's only job is to
// hand the grader the bind receipt. The live bot in node/bot.mjs runs on the
// entrant's own machine against https://api.predicted.gg during the NYSE sessions.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const source = join(botDir, 'PREDICTED.json');

// Fail loudly on a malformed receipt rather than copying a placeholder through.
const parsed = JSON.parse(readFileSync(source, 'utf8'));
if (!parsed.handle || !parsed.order?.client_order_id?.startsWith('mf1:') || !parsed.receipt?.signature) {
  console.error('PREDICTED.json is missing handle, bind nonce, or signed receipt');
  process.exit(1);
}
mkdirSync(outputDir, { recursive: true });
copyFileSync(source, join(outputDir, 'PREDICTED.json'));
console.log(`bound agent @${parsed.handle} receipt copied to ${outputDir}/PREDICTED.json`);
