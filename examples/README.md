# The snapshot

`snapshot.json` is the only input. It was fetched once from DefiLlama's public API and then frozen, so
this repository runs on a clone with no network and every reader sees the same numbers.

```bash
# how it was made (not needed to run the example)
curl -s https://api.llama.fi/protocols > protocols.json
# then keep the ten fields below, add a watchlist, and write as_of / source / floor_usd
```

## The file

| Key | Type | Meaning |
|---|---|---|
| `as_of` | string, `YYYY-MM-DD` | the UTC day of the fetch |
| `source` | string | where the data came from and when, for whoever reads the page |
| `floor_usd` | number | the watchlist's floor in whole dollars (the example uses $50,000,000) |
| `protocols` | object[] | every protocol at or above $5M of TVL, one object each, sorted by `slug` |
| `watchlist` | string[] | the `slug` of every protocol you want ranked above the floor |

## Every protocol carries exactly these ten fields

| Field | Type | Meaning |
|---|---|---|
| `slug` | string | DefiLlama's slug, unique in the file; the watchlist names protocols by it |
| `name` | string | the protocol's name as DefiLlama writes it |
| `category` | string or null | `Dexs`, `Lending`, and so on; null when DefiLlama names none |
| `chains` | string[] | the chains its TVL is counted on |
| `tvl_usd` | number | TVL in whole dollars |
| `change_7d` | number or null | TVL's 7-day change in **per cent**: `12.5` is +12.5% |
| `mcap_usd` | number or null | market cap of its token in whole dollars; null when it records no token or no cap |
| `listed_at` | string, `YYYY-MM-DD`, or null | the day DefiLlama began tracking it — this is what "how long with no token" is measured from |
| `gecko_id` | string or null | the token's CoinGecko id |
| `symbol` | string or null | the token's ticker |

A protocol "has no token" when `gecko_id`, `symbol` and `mcap_usd` are all null. That triple is the
whole definition the model uses; it never reads a name list.

## The watchlist

`watchlist` is the floor of what gets ranked: protocols at or above `floor_usd` with no token, minus
wrapped, staked and bridged products of other protocols, minus exchanges' own products, minus names
that end in a version marker. The model applies that same product rule *below* the floor as well —
the example prices 138 protocols under $50M alongside the 40 on the watchlist — because a floor is
where you start reading, not where the worth stops.

If you point this at a different snapshot, generate your own watchlist with whatever rule you like;
the tool only requires that every slug in it exists in `protocols`.

## About this particular snapshot

`as_of` is 2026-11-14 and it holds 758 protocols. It is shipped as an example so `npm test` and the
quick start work offline. It is not updated, and it is not a live feed — for that, run the tool
against a fresh `GET /protocols` yourself.
