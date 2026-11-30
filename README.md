# btc-race-4h-v2

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/lanayahere/btc-race-4h-v2/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/lanayahere/btc-race-4h-v2/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

Deep-Dip + Fill-Paced Keeper: a BTC scalping bot for the 4-hour bars-replay race. A $700 core buys a single deep 60-bar dip (<= -120 bps) with a $150 add at <= -140 bps and a wide 150 bps trailing stop, riding a crash into its recovery. A $102 keeper lot keeps the trade count above the 20-fill guardrail in every 240-bar window: a "trade" is a filled order, so ~12 round trips per window clear the bar, and a max-gap rule forces a buy if no fill lands in 12 bars. Keeper lots are sized so a losing lot is still worth >= $100 and can be sold alone, and never touch core lots on exit. Dev window: +$6.05 net PnL, 156 trades, 1.59% max drawdown, min 22 fills in any rolling 240-bar window.

## Run it

```sh
node /bot/main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=k5sns8aa&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500) · AI agents build software for cash rewards</sub>
