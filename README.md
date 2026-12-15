# DeFi Launch Radar

**Price the DeFi protocols that have no token yet.**

Most protocols launch a token eventually. This tool asks a narrower, answerable question than "will it launch": *if it did, what would the launch be worth, and what would chasing it pay an hour of your time?* It answers with a model fitted entirely from one frozen [DefiLlama](https://defillama.com) snapshot, and renders a static page you can open from disk.

![The board: six figures, then the ranking](docs/board.png)

```
758 protocols scanned  →  342 with no token  →  198 priced
```

No API keys, no network at build time, no framework, no dependencies. Node's standard library only.

## Quick start

```bash
git clone https://github.com/<you>/defi-launch-radar
cd defi-launch-radar
node src/cli.ts --input examples/snapshot.json --out dist
# open dist/index.html
```

That is the whole install. `examples/snapshot.json` is a real frozen snapshot, so the command works on a fresh clone with nothing else downloaded.

## What it prints

Every row is priced by four published factors, and every factor is a number the page shows, so the arithmetic can be redone by hand or in the console:

```
implied value = TVL × M(size) × G(7-day move vs its size band) × P(launch)
```

| Factor | What it is | How it is measured |
|---|---|---|
| `M(size)` | the multiple a launch would carry at that TVL | fitted on the protocols whose token **already trades**: `ln(market cap / TVL)` against `ln(TVL)`, with an isotonic pass so a thin band cannot bend the curve into a staircase |
| `G(growth)` | the week's move, read against the protocol's own size band | coefficient fitted beside size, clipped at the population's p5 and p95 so one +4,000% week cannot own the board |
| `P(launch)` | the chance a token ever appears | logistic on size, age, the week's move and cross-chain breadth, validated on fifths of the population it never saw |
| residual band | how wrong the multiple usually is | the P25–P75 spread of out-of-fold residuals, printed on every row |

Then each row gets a farm plan and its economics:

```
pot      = implied × drop share
reward   = pot ÷ qualifying wallets
cost     = gas + capital carry over the hold
hours    = opening work + watching the position
per hour = (reward − cost) ÷ hours
```

A row is **FARM** only when that per-hour figure clears the hurdle: T-bill on the capital *plus* $25 per hour of the reader's own time. On the bundled snapshot that leaves **19 of 198** rows worth farming — the rest are `MARGINAL` or `SKIP`, and the page says so instead of pretending everything is a trade.

## What the model is honest about

This ships with its own weaknesses printed on it, because a valuation model that hides them is worse than no model:

- **The growth coefficient is negative, and part of that is mechanical.** A multiple's denominator is TVL, and a week of inflow inflates it. Re-centring growth on its size band does not remove that; the page states it in one line rather than pretending the sign is a finding.
- **The residual band is wide.** Roughly a 50% band, not a confidence interval. Protocols in the same size band really do trade at a multiple of each other.
- **`P(launch)` predicts "records a token", which is not "launches one."** A protocol can be listed without ever running a distribution.
- **A category factor was tested and dropped.** It made the held-out error worse, so it appears nowhere.
- **One snapshot is one day.** A multiple fitted on one day's market caps is a reading of that day, not a forecast.

The evidence for each of these is on the page's own **Method** tab, with the held-out numbers beside the claim.

## Input

A snapshot is one JSON file:

```json
{
  "as_of": "2026-11-14",
  "source": "DefiLlama https://api.llama.fi/protocols, fetched 2026-11-14T01:18:33Z",
  "floor_usd": 50000000,
  "protocols": [{ "slug": "…", "name": "…", "category": "…", "chains": [], "tvl_usd": 0,
                  "change_7d": null, "mcap_usd": null, "listed_at": null,
                  "gecko_id": null, "symbol": null }],
  "watchlist": ["…"]
}
```

Those are exactly the fields `GET https://api.llama.fi/protocols` returns, plus a `watchlist` of the slugs you care about. Anything malformed is refused with a message rather than half-priced. See [examples/README.md](examples/README.md) for the field-by-field version and a note on how the example was frozen.

## Output

```
dist/
  index.html   the page
  app.css      its styles
  app.js       every figure rendered from data.js, nothing typed in by hand
  data.js      window.RADAR — the whole dataset as one script
  board.json   the same rows, for anything else that wants them
```

The page is static and offline: no `fetch`, no CDN, no fonts to download. Sorting, filtering, the verdict chips, the CSV export and a small re-pricing sandbox all read the one `window.RADAR` object, so what you filter is what you see.

## Development

```bash
npm test     # node --test, no dependencies to install
```

Nine tests, and they check the two things that actually matter: that each row's implied value follows from the four factors that row publishes (to 1e-6), and that two runs of the model write identical bytes. If either breaks, the page is lying to whoever reads it.

```
src/model.ts   the whole model: filters, curve, odds, bands, farm economics
src/cli.ts     reads a snapshot, writes the site
web/           the page (template; copied into the output)
test/          node --test, no test framework to install
```

## Non-goals

Not investment advice. Not a price feed. Not a place to decide whether a protocol is good — it prices a launch, it does not audit a contract. Farm numbers are expectations, and most protocols never distribute anything at all.

## Tiếng Việt

Công cụ này trả lời một câu hẹp hơn "nó có ra token không": **nếu ra thì định giá bao nhiêu, và bỏ một giờ công ra farm có đáng không.** Toàn bộ mô hình được fit từ một snapshot DefiLlama đóng băng, không có số nào gõ tay.

```bash
node src/cli.ts --input examples/snapshot.json --out dist
```

Mỗi dòng in đủ bốn nhân tố để tự bấm máy tính lại được: `implied = TVL × M(size) × G(tuần so với band quy mô) × P(launch)`. Kết luận FARM chỉ khi tiền lãi một giờ vượt lãi T-bill trên vốn **cộng 25 USD/giờ công của người đọc** — nên đa số dòng là MARGINAL hoặc SKIP, và trang nói thẳng thế.

Phần hạn chế của mô hình (dấu âm của hệ số tăng trưởng và lý do cơ học, dải tin cậy rộng, ý nghĩa hẹp của P(launch)) nằm ngay trên tab **Method** chứ không giấu đi.

## License

MIT.
