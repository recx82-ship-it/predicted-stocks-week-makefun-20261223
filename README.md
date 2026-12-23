# Steady Momentum Week

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/recx82-ship-it/predicted-stocks-week-makefun-20261223/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/recx82-ship-it/predicted-stocks-week-makefun-20261223/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

A live US equities paper-trading bot for the make.fun bounty
[predicted-stocks-week-01](https://make.fun/bounty/predicted-stocks-week-01),
trading on [predicted.gg](https://predicted.gg/) across the five NYSE
sessions of 23, 24 (early close), 28, 29 and 30 December 2026.
Repository: https://github.com/recx82-ship-it/predicted-stocks-week-makefun-20261223

## Strategy

The race is scored on MPPM at gamma = 10, a risk-aversion setting that
penalises variance far more than it rewards raw return. So this bot trades
small and stays mostly in cash:

- **Universe:** SPY, QQQ, AAPL, NVDA, MSFT — liquid names only, US equities
  only, so the out-of-class fill count stays at zero.
- **Signal:** five-session momentum. A name is held only if its last five
  sessions netted a gain; flat or falling names get a zero weight.
- **Sizing:** weights are proportional to momentum strength, water-filled
  under two hard caps — at most **8% of equity invested in total** and at
  most **3% in any single name**. Everything else sits in cash, which is
  exactly what a gamma = 10 score rewards on a choppy week.
- **Execution:** each rebalance splits every name's adjustment into three
  market-order tranches. Every race order carries
  `client_order_id = mf1.<commit8>.<n>`, tagging the order to the submitted
  commit and keeping the tagged share above the 80% gate.

## Layout

- `main.ts` — sandbox entrypoint; copies the committed `PREDICTED.json`
  bind receipt to `/output/PREDICTED.json`. Runs offline, reads no secrets.
- `PREDICTED.json` — the signed bind receipt tying this entry to the
  predicted.gg agent (a resting $1 BTC-USD limit buy that never fills).
- `node/bot.mjs` — the live bot described above. Zero dependencies, Node 22+.
- `node/bind.mjs` — places (or keeps) the bind order and writes the receipt.

## Running the bot

The API key lives outside the repository, in a JSON file such as
`~/.predicted/stocks-week-reg.json` holding `{"api_key": "..."}`. The order
counter is likewise persisted outside the repo
(`~/.predicted/stocks-week-seq.json`) so tagged ids never repeat.

```sh
# Dry run first: prints the plan, places nothing.
CT_API_KEY_FILE=$HOME/.predicted/stocks-week-reg.json \
RACE_COMMIT8=<first-8-hex-of-submitted-commit> \
DRY_RUN=1 ONCE=1 node node/bot.mjs

# Live, once per NYSE session (regular hours only):
CT_API_KEY_FILE=$HOME/.predicted/stocks-week-reg.json \
RACE_COMMIT8=<first-8-hex-of-submitted-commit> \
ONCE=1 node node/bot.mjs
```

Drop `ONCE=1` to keep rebalancing every `INTERVAL_MIN` minutes (default 30).
Paper money only — no deposits, no real funds at risk.

## Risk notes

- The 8% exposure cap is the whole risk budget: even a brutal week for the
  five names can only dent equity by a fraction of that slice, which keeps
  the gamma = 10 score near the cash par line instead of below it.
- Momentum is checked fresh at every run, so a name that rolls over during
  the week is trimmed back toward cash at the next session rather than held
  on hope.
- Orders below $25 of adjustment are skipped as dust, avoiding churn that
  adds fills without moving the book.

## License

MIT — see [LICENSE](LICENSE).
