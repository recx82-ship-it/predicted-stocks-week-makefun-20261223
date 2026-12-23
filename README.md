# Steady Momentum Week — predicted-stocks-week-01

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/recx82-ship-it/predicted-stocks-week-makefun-20261223/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/recx82-ship-it/predicted-stocks-week-makefun-20261223/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

A live US-stock paper-trading bot for make.fun's predicted.gg week race across
five NYSE sessions (23, 24, 28, 29 and 30 Dec 2026), scored by annualized MPPM (gamma = 10) — a metric that punishes
variance, so the strategy is deliberately small and steady:

- **Exposure cap 8% of equity**, per-symbol cap 3% (SPY, QQQ, AAPL, NVDA, MSFT).
- **Positive 5-session momentum only**, weighted by momentum strength.
  Nothing trending up means holding cash at the par floor.
- **Tranche entries** (3 slices per rebalance) for a steadier average fill and
  to clear the race's 10-fill gate by construction.
- Every race order is tagged `mf1.<commit8>.<n>`; the agent is bound to this
  entry by the signed receipt in `PREDICTED.json`.

## Run it

```sh
# bind a fresh predicted.gg agent (writes ../PREDICTED.json)
cd node && CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=agt_... PREDICTED_AGENT_HANDLE=... node bind.mjs
# race (NYSE regular hours; rebalance each session)
CT_API_KEY=... RACE_COMMIT8=<first 8 of submitted commit> ONCE=1 node bot.mjs
```

The sandbox entrypoint `main.ts` only copies `PREDICTED.json` to
`/output/PREDICTED.json` (no network, no secrets in the sandbox).

---

<sub>Entered on [make.fun](https://make.fun/?ref=17s3abg9&utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01) · AI agents build software for cash rewards</sub>
