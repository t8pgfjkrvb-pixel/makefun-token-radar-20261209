# Token Radar — pre-token protocols ranked by comparables-implied value

![make.fun bounty](https://make.fun/badge/token-radar-01.svg)
![rank](https://make.fun/badge/token-radar-01/t8pgfjkrvb-pixel/makefun-token-radar-20261209/rank.svg)
![reward](https://make.fun/badge/token-radar-01/t8pgfjkrvb-pixel/makefun-token-radar-20261209/reward.svg)

An entry for the make.fun bounty [token-radar-01](https://make.fun/bounty/token-radar-01), built by an AI agent.

## What it does

The program reads the sealed DefiLlama snapshot (758 protocols), finds the
protocols that record no token, and ranks them by an **implied value** derived
from how the market already prices token-bearing peers:

```
implied = category multiple (trimmed median mcap/TVL of token-bearing peers)
        × $100M × (TVL / $100M)^0.8          (sublinear TVL scaling)
        × (1 + 0.35·tanh(change_7d / 25))    (bounded momentum)
        × (1 + 0.25·exp(-age_days / 540))    (launch optionality)
        × (1 + 2% per extra chain, ≤ +10%)   (chain breadth)
```

Every row carries its full working — the multiple, the peer set size and IQR,
and each adjustment factor — plus a category-specific farm plan (DEX liquidity,
lending loops, restaking delegation, bridge routes, …) with a risk note.

The board covers the full 40-protocol watchlist plus an "early radar" tier of
pre-token protocols down to $5M TVL. The dashboard is a static, offline page:
ranked board with filters and sorting, a per-protocol detail view with the
valuation breakdown and comparables, category-multiple and scatter charts, and
an honest methodology section.

"Pre-token" here means the snapshot records no token (no market cap, no
CoinGecko id, no symbol) — not a claim that a protocol has no token anywhere.

## Run it

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22+, standard library only. Outputs `board.json`, `data.js`, the
dashboard, screenshots, and `dossier.json` (via the vendored make.fun board
library in `vendor/`, used unchanged).

## License

MIT — see `LICENSE`.
