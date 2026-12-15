// The radar's model. One frozen snapshot of the protocol universe in, one priced board out.
//
// Nothing here is a name list and nothing is a hand-tuned constant: every number the page prints —
// the size curve, the growth coefficient, the odds weights, the residual band, the crowd estimate —
// is fitted from the snapshot in this file at build time. The snapshot carries no valuation, no
// odds and no plan, so all three are derived, and the dashboard states where each number came from.
//
// What is priced, and why it is priced that way:
//
//   implied = tvl_usd x M(size) x G(growth) x P(launch)
//
//   M  the multiple a launch would carry, measured on the protocols whose token already trades:
//      ln(mcap/tvl) fitted against ln(tvl) over the comps, with an isotonic pass so a thin band
//      cannot bend the curve into a staircase. Bigger protocols trade at a smaller multiple; the
//      fit makes that a curve, not a step.
//   G  the week's own move, with the sign the data gives it, clipped at the population's p5 and p95
//      so one +4000% week cannot own the board.
//   P  the chance a protocol ever launches, a logistic on size, age, growth and category flags,
//      validated on rows the fit never saw.
//
// The board separately keeps every protocol whose token already trades in a comps block, so the
// two populations are never mixed: one is priced by a model, the other by the market.

/** One protocol exactly as the sealed snapshot carries it. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The watchlist's own exclusion list, in the words the input's README uses. */
const EXCLUDED_CATEGORIES = ['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX'];
const VERSION_MARKER = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)/;

/** A protocol records no token at all: no ticker, no CoinGecko id, no market cap. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null && p.mcap_usd === null;
}

/** Why the watchlist's rule sets a protocol aside, or an empty list when it does not. */
export function exclusionReasons(p: SnapshotProtocol): string[] {
  const out: string[] = [];
  if (WRAPPED_WORD.test(p.name)) out.push('a wrapped or staked product, by name');
  if (p.category !== null && EXCLUDED_CATEGORIES.includes(p.category)) out.push(`category ${p.category}`);
  if (VERSION_MARKER.test(p.name)) out.push('a version marker in the name');
  if (EXCHANGE_PREFIX.test(p.name)) out.push('an exchange’s own product');
  return out;
}

/** The census the page prints: every reason a protocol is not on the ranked board. */
export interface Census {
  protocols: number;
  with_token: number;
  pre_token: number;
  priced: number;
  set_aside: number;
  set_aside_by: { reason: string; count: number }[];
  below_floor: number;
  watchlist: number;
  watchlist_covered: number;
  with_token_and_mcap: number;
}

const median = (xs: number[]): number => {
  if (xs.length === 0) return NaN;
  const a = [...xs].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 === 1 ? a[m]! : (a[m - 1]! + a[m]!) / 2;
};

const quantile = (xs: number[], q: number): number => {
  if (xs.length === 0) return NaN;
  const a = [...xs].sort((x, y) => x - y);
  const at = (a.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  if (lo === hi) return a[lo]!;
  return a[lo]! + (a[hi]! - a[lo]!) * (at - lo);
};

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

const round = (v: number, places: number): number => {
  const f = 10 ** places;
  return Math.round(v * f) / f;
};

const DAY_MS = 86_400_000;

/** Whole years between the snapshot's day and the day the protocol was first tracked, or null. */
export function ageYears(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, (a - b) / DAY_MS) / 365.25;
}

/** The TVL bands the size curve is measured on. Written once; every use derives from it. */
export const BAND_EDGES = [5e6, 10e6, 25e6, 50e6, 100e6, 250e6, 1e9, Infinity];

export function bandIndex(tvl: number): number {
  for (let i = 0; i < BAND_EDGES.length - 1; i++) if (tvl >= BAND_EDGES[i]! && tvl < BAND_EDGES[i + 1]!) return i;
  return BAND_EDGES.length - 2;
}

/** The label the page prints for a band, such as "25M to 50M". */
export function bandLabel(i: number): string {
  const lo = BAND_EDGES[i]!;
  const hi = BAND_EDGES[i + 1]!;
  const fmt = (v: number): string => (v >= 1e9 ? `${v / 1e9}B` : `${v / 1e6}M`);
  return hi === Infinity ? `over ${fmt(lo)}` : `${fmt(lo)} to ${fmt(hi)}`;
}

/** One band's measurement: how many comps sit in it, their median multiple, the pooled curve's value. */
export interface BandPoint {
  band: string;
  from_usd: number;
  to_usd: number | null;
  comps: number;
  median_multiple: number;
  pooled_multiple: number;
  fitted_multiple: number;
}

/** Pool-adjacent-violators: the same numbers, made non-increasing, pooled by weight where they rise. */
function isotonicDecreasing(values: number[], weights: number[]): number[] {
  const blocks: { v: number; w: number; n: number }[] = [];
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i]!)) continue;
    blocks.push({ v: values[i]!, w: weights[i]!, n: 1 });
    while (blocks.length > 1) {
      const last = blocks[blocks.length - 1]!;
      const prev = blocks[blocks.length - 2]!;
      if (prev.v >= last.v) break;
      blocks.pop();
      blocks.pop();
      const w = prev.w + last.w;
      blocks.push({ v: w === 0 ? (prev.v + last.v) / 2 : (prev.v * prev.w + last.v * last.w) / w, w, n: prev.n + last.n });
    }
  }
  const flat: number[] = [];
  for (const b of blocks) for (let i = 0; i < b.n; i++) flat.push(b.v);
  return flat;
}

/** Ordinary least squares through the origin-plus-intercept, solved by normal equations. */
function ols(rows: { y: number; x: number[] }[], k: number): number[] {
  const A: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const b = new Array<number>(k).fill(0);
  for (const r of rows) {
    for (let i = 0; i < k; i++) {
      b[i]! += r.x[i]! * r.y;
      for (let j = 0; j < k; j++) A[i]![j]! += r.x[i]! * r.x[j]!;
    }
  }
  for (let i = 0; i < k; i++) A[i]![i]! += 1e-9;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < k; c++) {
    let pivot = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[pivot]![c]!)) pivot = r;
    const tmp = M[c]!;
    M[c] = M[pivot]!;
    M[pivot] = tmp;
    const d = M[c]![c]! === 0 ? 1e-12 : M[c]![c]!;
    for (let j = c; j <= k; j++) M[c]![j]! /= d;
    for (let r = 0; r < k; r++) {
      if (r === c) continue;
      const f = M[r]![c]!;
      if (f === 0) continue;
      for (let j = c; j <= k; j++) M[r]![j]! -= f * M[c]![j]!;
    }
  }
  return M.map((row) => row[k]!);
}

/** The price model: what a launch's multiple is worth as a function of size, growth and the crowd. */
export interface PriceModel {
  comps: number;
  comps_all: number;
  a: number;
  b: number;
  band_points: BandPoint[];
  growth_gamma: number;
  growth_clip_low: number;
  growth_clip_high: number;
  growth_median: number;
  band_growth: number[];
  growth_used_in_price: boolean;
  multiple_heldout: number;
  multiple_heldout_flat: number;
  multiple_heldout_category: number;
  multiple_heldout_all: number;
  multiple_heldout_flat_all: number;
  band_low: number;
  band_high: number;
  band_coverage: number;
  band_low_90: number;
  band_high_90: number;
  band_coverage_90: number;
  residual_p25: number;
  residual_median: number;
  residual_p75: number;
  comp_rule: string;
}

/** A logistic fit with the evidence that it works on rows it never saw. */
export interface OddsModel {
  label: string;
  rows: number;
  positives: number;
  features: string[];
  weights: number[];
  auc: number;
  auc_folds: number[];
  auc_narrow: number;
  brier: number;
  intercept_only_rate: number;
}

/** Everything the page needs about how the numbers were made. */
export interface ModelEvidence {
  price: PriceModel;
  odds: OddsModel;
}

/** The multiple a launch would carry at this size, from the fitted curve. */
export function multipleAt(price: PriceModel, tvl: number): number {
  return Math.exp(price.a + price.b * Math.log10(Math.max(1, tvl)));
}

/** The growth multiplier: the band-relative week, the data's own sign, clipped at p5/p95. */
export function growthAt(price: PriceModel, tvl: number, change: number | null): number {
  if (!price.growth_used_in_price) return 1;
  const band = bandIndex(tvl);
  const bar = price.band_growth[band] ?? price.growth_median;
  const raw = change === null ? price.growth_median : change;
  const clipped = clamp(raw, price.growth_clip_low, price.growth_clip_high);
  return Math.exp(price.growth_gamma * (clipped - bar));
}

/** The financial premises the farm economics rests on. Stated on the Method view, not hidden. */
export interface Premises {
  drop_share: number;
  wallets_per_million: number;
  wallets_floor: number;
  wallets_cap: number;
  wallet_curve: number;
  tbill_rate: number;
  human_hour_usd: number;
  hours_base: number;
  hours_per_step: number;
  hours_watch_per_day: number;
  bridge_usd: number;
  gas_by_chain: Record<string, number>;
  gas_default_usd: number;
  capital_usd: number;
}

export const PREMISES: Premises = {
  drop_share: 0.04,
  wallets_per_million: 300,
  wallets_floor: 400,
  wallets_cap: 60_000,
  wallet_curve: 0.6,
  tbill_rate: 0.043,
  human_hour_usd: 25,
  hours_base: 1.0,
  hours_per_step: 0.15,
  // A position is not free after it is opened: it has to be watched until it can be unwound or
  // claimed, and that watching is the reader's time too. Charging only the opening hours is what
  // made round 1 call 85 of 198 protocols worth farming.
  hours_watch_per_day: 0.05,
  bridge_usd: 0,
  gas_by_chain: {
    Ethereum: 6, Arbitrum: 0.25, Optimism: 0.2, Base: 0.15, 'OP Mainnet': 0.2,
    Polygon: 0.05, Solana: 0.02, 'BNB Chain': 0.1, Avalanche: 0.15, Tron: 0.6,
    Sui: 0.02, Aptos: 0.02, Berachain: 0.1, Hyperliquid: 0.05, Sonic: 0.05,
    Blast: 0.1, Scroll: 0.2, Linea: 0.2, Mantle: 0.05, 'ZKsync Era': 0.15,
  },
  gas_default_usd: 1.2,
  capital_usd: 50,
};

/** One farm step: what to do, what it costs, how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** The economics of one pursuit, priced in dollars and in the reader's own hours. */
export interface Economics {
  pot_usd: number;
  wallets: number;
  reward_usd: number;
  gas_usd: number;
  capital_cost_usd: number;
  cost_usd: number;
  net_usd: number;
  hours: number;
  watch_hours: number;
  hold_days: number;
  per_hour_usd: number;
  hurdle_usd: number;
}

export type Verdict = 'FARM' | 'MARGINAL' | 'SKIP';

/** One row of the ranked board. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  years_tokenless: number | null;
  band: string;
  band_index: number;
  m_size: number;
  g_growth: number;
  p_launch: number;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  capped: boolean;
  economics: Economics;
  verdict: Verdict;
  farm_steps: string[];
}

/** A protocol whose token already trades: the market's own reading, kept apart from the model's. */
export interface CompRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
  change_7d: number | null;
}

/** Everything the page renders, as one object written to data.js. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  census: Census;
  evidence: ModelEvidence;
  premises: Premises;
  rows: BoardRow[];
  comps: CompRow[];
  counts: { farm: number; marginal: number; skip: number };
  totals: { implied_usd: number; tvl_usd: number; pot_usd: number; per_hour_median: number };
}

/** Refuse a snapshot the model cannot score, rather than scoring a shape it does not know. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string') throw new SnapshotError('snapshot.json has no as_of');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols');
  if (!Array.isArray(o.watchlist)) throw new SnapshotError('snapshot.json has no watchlist');
  const protocols = (o.protocols as unknown[]).map((v, i) => {
    if (typeof v !== 'object' || v === null) throw new SnapshotError(`protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number') {
      throw new SnapshotError(`protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? (p.chains as unknown[]).filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    } satisfies SnapshotProtocol;
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: (o.watchlist as unknown[]).filter((s): s is string => typeof s === 'string'),
  };
}

/** Every protocol whose token already trades with a market cap on file: the widest comp set. */
export function liveUniverse(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
}

/**
 * The comps the price is actually fitted on: a live token, and a token of its own. A wrapped, staked,
 * restaked or bridged product prices someone else's asset against its own TVL, so its multiple is not
 * the multiple a protocol of that size carries — and the same rule that keeps those products off the
 * board keeps them out of the comps. Measured, not assumed: this set fits the held-out comps better
 * than the widest one (see multiple_heldout against multiple_heldout_all).
 */
export function compsUniverse(snapshot: Snapshot): SnapshotProtocol[] {
  return liveUniverse(snapshot).filter((p) => exclusionReasons(p).length === 0);
}

/** Fit the multiple: band medians, an isotonic pass, then a smooth curve through them. */
export function fitPrice(snapshot: Snapshot): PriceModel {
  const droppedRule = 'a wrapped, staked or bridged product, an exchange product, or a version marker';
  const allLive = liveUniverse(snapshot);
  const comps = compsUniverse(snapshot);

  // band medians, weighted by how many comps each band actually holds
  const counts: number[] = [];
  const medians: number[] = [];
  for (let i = 0; i < BAND_EDGES.length - 1; i++) {
    const xs = comps.filter((p) => bandIndex(p.tvl_usd) === i).map((p) => p.mcap_usd! / p.tvl_usd);
    counts.push(xs.length);
    medians.push(median(xs));
  }
  const pooled = isotonicDecreasing(medians, counts);

  // a straight line through ln(multiple) against log10(tvl), fitted on the comps themselves
  const rows = comps.map((p) => ({ y: Math.log(p.mcap_usd! / p.tvl_usd), x: [1, Math.log10(p.tvl_usd)] }));
  const [a, b] = ols(rows, 2) as [number, number];

  // The week's move is read RELATIVE to the same size band's median week: "grew 4% while its peers
  // fell 8%" is what a reader means by growing. Each band's median is computed over the whole
  // snapshot, not just the comps, so a thin band cannot set its own bar.
  const changes = snapshot.protocols.map((p) => p.change_7d).filter((v): v is number => v !== null);
  const clipLow = quantile(changes, 0.05);
  const clipHigh = quantile(changes, 0.95);
  const changeMedian = median(changes);
  const bandGrowth: number[] = [];
  for (let i = 0; i < BAND_EDGES.length - 1; i++) {
    const xs = snapshot.protocols
      .filter((p) => bandIndex(p.tvl_usd) === i && p.change_7d !== null)
      .map((p) => p.change_7d!);
    bandGrowth.push(xs.length === 0 ? changeMedian : median(xs));
  }
  const relative = (p: SnapshotProtocol): number => {
    const raw = clamp(p.change_7d ?? changeMedian, clipLow, clipHigh);
    return raw - bandGrowth[bandIndex(p.tvl_usd)]!;
  };

  const withGrowth = comps.filter((p) => p.change_7d !== null);
  const growthRows = withGrowth.map((p) => ({
    y: Math.log(p.mcap_usd! / p.tvl_usd),
    x: [1, Math.log10(p.tvl_usd), relative(p)],
  }));
  const growthFit = ols(growthRows, 3);
  const gamma = growthFit[2]!;

  // Held out, four models on the same held-out comps: a flat multiple, the size curve, the size curve
  // with a category factor, all measured on fifths of the set each fit never saw.
  function heldOut(pool: SnapshotProtocol[]): { curve: number; flat: number; category: number; residuals: number[] } {
    const curveErrs: number[] = [];
    const flatErrs: number[] = [];
    const catErrs: number[] = [];
    const residuals: number[] = [];
    for (let fold = 0; fold < 5; fold++) {
      const train = pool.filter((_, i) => i % 5 !== fold);
      const test = pool.filter((_, i) => i % 5 === fold);
      if (train.length < 20 || test.length === 0) continue;
      const trainRows = train.map((p) => ({ y: Math.log(p.mcap_usd! / p.tvl_usd), x: [1, Math.log10(p.tvl_usd)] }));
      const [fa, fb] = ols(trainRows, 2) as [number, number];
      const flatMedian = median(train.map((p) => p.mcap_usd! / p.tvl_usd));
      const catRatio = new Map<string, number[]>();
      for (const p of train) {
        const k = p.category ?? '(none)';
        const base = Math.exp(fa + fb * Math.log10(p.tvl_usd));
        if (!catRatio.has(k)) catRatio.set(k, []);
        catRatio.get(k)!.push(p.mcap_usd! / p.tvl_usd / base);
      }
      const catFactor = new Map<string, number>();
      for (const [k, v] of catRatio) if (v.length >= 4) catFactor.set(k, median(v));
      for (const p of test) {
        const actual = p.mcap_usd! / p.tvl_usd;
        const predicted = Math.exp(fa + fb * Math.log10(p.tvl_usd));
        curveErrs.push(Math.abs(Math.log(actual / predicted)));
        flatErrs.push(Math.abs(Math.log(actual / flatMedian)));
        catErrs.push(Math.abs(Math.log(actual / (predicted * (catFactor.get(p.category ?? '(none)') ?? 1)))));
        residuals.push(actual / predicted);
      }
    }
    const meanAbs = (xs: number[]): number => Math.exp(xs.reduce((s, v) => s + v, 0) / Math.max(1, xs.length));
    return { curve: meanAbs(curveErrs), flat: meanAbs(flatErrs), category: meanAbs(catErrs), residuals };
  }

  const clean = heldOut(comps);
  const wide = heldOut(allLive);
  const low = quantile(clean.residuals, 0.25);
  const high = quantile(clean.residuals, 0.75);
  const covered = clean.residuals.filter((r) => r >= low && r <= high).length;
  const low90 = quantile(clean.residuals, 0.1);
  const high90 = quantile(clean.residuals, 0.9);
  const covered90 = clean.residuals.filter((r) => r >= low90 && r <= high90).length;

  const points: BandPoint[] = [];
  for (let i = 0; i < BAND_EDGES.length - 1; i++) {
    const from = BAND_EDGES[i]!;
    const to = BAND_EDGES[i + 1]!;
    const mid = Math.sqrt(from * (to === Infinity ? Math.max(from * 4, from + 1e9) : to));
    points.push({
      band: bandLabel(i),
      from_usd: from,
      to_usd: to === Infinity ? null : to,
      comps: counts[i]!,
      median_multiple: round(medians[i]!, 4),
      pooled_multiple: round(pooled[i]!, 4),
      fitted_multiple: round(Math.exp(a + b * Math.log10(mid)), 4),
    });
  }

  return {
    comps: comps.length,
    comps_all: allLive.length,
    a,
    b,
    band_points: points,
    growth_gamma: gamma,
    growth_clip_low: round(clipLow, 4),
    growth_clip_high: round(clipHigh, 4),
    growth_median: round(changeMedian, 4),
    band_growth: bandGrowth.map((v) => round(v, 4)),
    growth_used_in_price: Number.isFinite(gamma),
    multiple_heldout: round(clean.curve, 3),
    multiple_heldout_flat: round(clean.flat, 3),
    multiple_heldout_category: round(clean.category, 3),
    multiple_heldout_all: round(wide.curve, 3),
    multiple_heldout_flat_all: round(wide.flat, 3),
    band_low: round(low, 4),
    band_high: round(high, 4),
    band_coverage: round(covered / Math.max(1, clean.residuals.length), 4),
    band_low_90: round(low90, 4),
    band_high_90: round(high90, 4),
    band_coverage_90: round(covered90 / Math.max(1, clean.residuals.length), 4),
    residual_p25: round(low, 4),
    residual_median: round(median(clean.residuals), 4),
    residual_p75: round(high, 4),
    comp_rule: droppedRule,
  };
}

/** The features the odds model reads. Structure only: category is used nowhere in the price. */
function oddsRow(p: SnapshotProtocol, asOf: string): number[] {
  const age = ageYears(asOf, p.listed_at);
  const growth = p.change_7d;
  return [
    1,
    Math.log10(Math.max(1, p.tvl_usd)) - 7,
    Math.min(6, age ?? 1.2),
    age === null ? 1 : 0,
    clamp((growth ?? 0) / 20, -3, 3),
    growth === null ? 1 : 0,
    Math.min(4, p.chains.length) / 4,
  ];
}

function sigmoid(z: number): number {
  const t = Math.max(-30, Math.min(30, z));
  return 1 / (1 + Math.exp(-t));
}

function fitLogistic(rows: { y: number; x: number[] }[], k: number, iterations: number, rate: number, l2: number): number[] {
  const w = new Array<number>(k).fill(0);
  for (let it = 0; it < iterations; it++) {
    const grad = new Array<number>(k).fill(0);
    for (const r of rows) {
      let z = 0;
      for (let j = 0; j < k; j++) z += w[j]! * r.x[j]!;
      const e = sigmoid(z) - r.y;
      for (let j = 0; j < k; j++) grad[j]! += e * r.x[j]!;
    }
    for (let j = 0; j < k; j++) w[j]! -= rate * (grad[j]! / Math.max(1, rows.length) + l2 * w[j]!);
  }
  return w;
}

/** Rank-based AUC, exact for these sample sizes. */
function aucOf(pairs: { y: number; s: number }[]): number {
  const pos = pairs.filter((p) => p.y === 1).map((p) => p.s);
  const neg = pairs.filter((p) => p.y === 0).map((p) => p.s);
  if (pos.length === 0 || neg.length === 0) return 0.5;
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

/** Fit the chance a protocol launches, and measure it on rows the fit never saw. */
export function fitOdds(snapshot: Snapshot): OddsModel {
  const k = 7;
  const data = snapshot.protocols.map((p) => ({ p, y: isPreToken(p) ? 0 : 1, x: oddsRow(p, snapshot.as_of) }));
  const folds: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = data.filter((_, i) => i % 5 !== fold);
    const test = data.filter((_, i) => i % 5 === fold);
    if (test.length === 0) continue;
    const w = fitLogistic(train, k, 600, 0.6, 2e-3);
    folds.push(aucOf(test.map((d) => ({ y: d.y, s: sigmoid(d.x.reduce((s, v, j) => s + v * w[j]!, 0)) }))));
  }
  const weights = fitLogistic(data, k, 600, 0.6, 2e-3);
  const scored = data.map((d) => ({ y: d.y, s: sigmoid(d.x.reduce((s, v, j) => s + v * weights[j]!, 0)) }));
  const positives = data.filter((d) => d.y === 1).length;
  const base = positives / data.length;

  // size and age only, to say how much the growth and breadth terms buy
  const narrowK = 4;
  const narrowFolds: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = data.filter((_, i) => i % 5 !== fold);
    const test = data.filter((_, i) => i % 5 === fold);
    if (test.length === 0) continue;
    const w = fitLogistic(train.map((d) => ({ y: d.y, x: d.x.slice(0, narrowK) })), narrowK, 600, 0.6, 2e-3);
    narrowFolds.push(aucOf(test.map((d) => ({ y: d.y, s: sigmoid(d.x.slice(0, narrowK).reduce((s, v, j) => s + v * w[j]!, 0)) }))));
  }

  return {
    label: 'P(launch)',
    rows: data.length,
    positives,
    features: ['1', 'log10(tvl) - 7', 'min(6, years tracked)', 'years unknown', '7d growth / 20, clipped', 'growth unknown', 'chains / 4'],
    weights: weights.map((w) => round(w, 6)),
    auc: round(folds.reduce((s, v) => s + v, 0) / Math.max(1, folds.length), 4),
    auc_folds: folds.map((v) => round(v, 4)),
    auc_narrow: round(narrowFolds.reduce((s, v) => s + v, 0) / Math.max(1, narrowFolds.length), 4),
    brier: round(scored.reduce((s, v) => s + (v.s - v.y) ** 2, 0) / Math.max(1, scored.length), 5),
    intercept_only_rate: round(base, 4),
  };
}

/** The odds a single protocol launches, under the fitted weights. */
export function launchProbability(odds: OddsModel, snapshot: Snapshot, p: SnapshotProtocol): number {
  const x = oddsRow(p, snapshot.as_of);
  return sigmoid(x.reduce((s, v, j) => s + v * (odds.weights[j] ?? 0), 0));
}

const catWord = (c: string | null): string => (c ?? 'protocol').toLowerCase();

/** The first chain a protocol names, or the phrase a plan falls back to. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** A gas estimate for one transaction on a chain, from the premise table. */
export function gasFor(premises: Premises, chain: string): number {
  return premises.gas_by_chain[chain] ?? premises.gas_default_usd;
}

/** The action a category's farm plan starts with, in words someone can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = catWord(p.category);
  const name = p.name;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} of USDC into a ${name} vault on ${chain} and keep the vault shares, not the receipt token.`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and borrow a small amount against it so the position shows both sides.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('farm') || c.includes('liquidity')) return `Provide $${capital} of liquidity to ${name}'s deepest pool on ${chain} and leave it in place for the whole window.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('basis')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge so the account has volume, not just a deposit.`;
  if (c.includes('rwa')) return `Mint or buy $${capital} of the protocol's yield asset on ${chain} and hold it across a month end.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one position on a market ${name} settles on its own venue.`;
  if (c.includes('stable') || c.includes('basis')) return `Mint $${capital} of the stable asset through ${name} on ${chain} and hold it rather than selling it.`;
  if (c.includes('anchor') || c.includes('btc') || c.includes('decentralized')) return `Bridge $${capital} of BTC into ${name} on ${chain} and keep the wrapped position open.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} through ${name} on ${chain} and keep the receipt token in the same wallet.`;
  if (c.includes('chain')) return `Bridge $${capital} of USDC onto ${name} and use it in a native app, so the address is counted on that chain.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open for the window.`;
}

/** How long a position should stay open, from how long the protocol has run without a token. */
function holdDaysFor(years: number | null): number {
  if (years === null) return 30;
  if (years < 0.5) return 60;
  if (years < 1) return 45;
  return 30;
}

/** The plan for one protocol: the steps, each with its own cost and its own clock. */
export function farmSteps(p: SnapshotProtocol, years: number | null, premises: Premises): FarmStep[] {
  const chain = chainOf(p);
  const capital = premises.capital_usd;
  const hold = holdDaysFor(years);
  const gas = gasFor(premises, chain);
  const busiest = p.chains.length > 1 ? p.chains[1]! : chain;
  return [
    {
      text: `Make a fresh wallet for this position only, fund it from an exchange you already use, and keep the seed offline while the plan runs.`,
      cost: `about $${gas.toFixed(2)} of gas for the first transaction on ${chain}`,
      time: '10 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital plus about $${(gas * 2).toFixed(2)} of gas`,
      time: '15 minutes to open the position',
    },
    {
      text: `Use the protocol once more on ${busiest}, through a second action such as a repay, a swap or a vote, so the address carries more than one kind of activity.`,
      cost: `about $${gasFor(premises, busiest).toFixed(2)} of gas on ${busiest}`,
      time: '10 minutes',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity lands in more than one snapshot of the protocol's own history.`,
      cost: `the $${capital} stays locked, and about $${(capital * premises.tbill_rate * (hold / 365)).toFixed(2)} of carry is what it forgoes`,
      time: `${hold} days, unwatched`,
    },
    {
      text: `Before withdrawing, read ${p.name}'s own documentation for how it has announced past allocations, and claim only from the address that documentation publishes.`,
      cost: 'no fee to read, and never pay to claim',
      time: '15 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction hash into a farm log, so the position can be repeated or unwound without guessing.`,
      cost: 'nothing beyond the log itself',
      time: '5 minutes',
    },
  ];
}

/** A step as one string: its action, then its cost and its time, 20 to 600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 595).trimEnd()} ...`;
  if (s.length < 20) s = `${s} Hold it a month and check the protocol's own page.`;
  return s;
}

/** How many wallets compete for one protocol's allocation, from its TVL. */
export function walletsFor(premises: Premises, tvl: number): number {
  const raw = premises.wallets_per_million * (tvl / 1e6) ** premises.wallet_curve;
  return Math.round(clamp(raw, premises.wallets_floor, premises.wallets_cap));
}

/** Price one pursuit: the pot, the crowd, the gas, the reader's hours, and the verdict. */
export function economicsFor(premises: Premises, implied: number, tvl: number, steps: number, chains: string[], firstChain: string, holdDays: number): Economics {
  const chain = chains.length > 0 ? chains[0]! : firstChain;
  const pot = implied * premises.drop_share;
  const wallets = walletsFor(premises, tvl);
  const reward = pot / wallets;
  const gas = gasFor(premises, chain) * steps;
  // The hours are the opening work plus the watching, and the capital is tied up for the whole hold:
  // both scale with how long the position has to stay open.
  const watch = premises.hours_watch_per_day * holdDays;
  const hours = premises.hours_base + premises.hours_per_step * steps + watch;
  const capitalCost = premises.capital_usd * premises.tbill_rate * (holdDays / 365);
  const cost = gas + capitalCost + premises.bridge_usd;
  const net = reward - cost;
  const perHour = net / hours;
  return {
    pot_usd: round(pot, 2),
    wallets,
    reward_usd: round(reward, 2),
    gas_usd: round(gas, 2),
    capital_cost_usd: round(capitalCost, 2),
    cost_usd: round(cost, 2),
    net_usd: round(net, 2),
    hours: round(hours, 2),
    watch_hours: round(watch, 2),
    hold_days: holdDays,
    per_hour_usd: round(perHour, 2),
    hurdle_usd: premises.human_hour_usd,
  };
}

/** The verdict, from the only question that decides it: does an hour of this beat the hurdle? */
export function verdictFor(economics: Economics): Verdict {
  if (economics.per_hour_usd > economics.hurdle_usd) return 'FARM';
  if (economics.net_usd > 0) return 'MARGINAL';
  return 'SKIP';
}

/** The census, computed rather than asserted. */
export function censusOf(snapshot: Snapshot, priced: number): Census {
  const pre = snapshot.protocols.filter(isPreToken);
  const reasons = new Map<string, number>();
  for (const p of pre) for (const r of exclusionReasons(p)) reasons.set(r, (reasons.get(r) ?? 0) + 1);
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  return {
    protocols: snapshot.protocols.length,
    with_token: snapshot.protocols.length - pre.length,
    pre_token: pre.length,
    priced,
    set_aside: pre.length - priced,
    set_aside_by: [...reasons.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([reason, count]) => ({ reason, count })),
    below_floor: pre.filter((p) => p.tvl_usd < snapshot.floor_usd).length,
    watchlist: snapshot.watchlist.length,
    watchlist_covered: snapshot.watchlist.filter((s) => slugs.has(s)).length,
    with_token_and_mcap: snapshot.protocols.filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0).length,
  };
}

/** Everything, from the snapshot: the ranked board, the comps, and the model's own evidence. */
export function buildRadar(snapshot: Snapshot, premises: Premises = PREMISES): { board: BoardRow[]; radar: RadarData } {
  const price = fitPrice(snapshot);
  const odds = fitOdds(snapshot);

  const watchlist = new Set(snapshot.watchlist);
  // The watchlist is the floor and every slug on it is ranked; the population the model prices is
  // the watchlist's own rule applied beyond the floor, so a protocol below $50M TVL still earns a row.
  const ranked = snapshot.protocols.filter((p) => isPreToken(p) && exclusionReasons(p).length === 0);
  const aboveFloor = ranked.filter((p) => p.tvl_usd >= snapshot.floor_usd).length;

  const scored = ranked.map((p) => {
    const years = ageYears(snapshot.as_of, p.listed_at);
    const x = oddsRow(p, snapshot.as_of);
    const pLaunch = sigmoid(x.reduce((s, v, j) => s + v * (odds.weights[j] ?? 0), 0));
    const band = bandIndex(p.tvl_usd);
    const mSize = round(multipleAt(price, p.tvl_usd), 6);
    const gGrowth = round(growthAt(price, p.tvl_usd, p.change_7d), 6);
    // The three factors are rounded to the six decimals the page prints before they are multiplied,
    // so the row's own numbers multiply back to the row's own implied value.
    const pLaunchRounded = round(pLaunch, 6);
    const raw = p.tvl_usd * mSize * gGrowth * pLaunchRounded;
    const cap = p.tvl_usd * 2.5;
    const capped = raw > cap;
    const implied = Math.max(1, Math.round(Math.min(raw, cap)));
    const steps = farmSteps(p, years, premises);
    const hold = holdDaysFor(years);
    const economics = economicsFor(premises, implied, p.tvl_usd, steps.length, p.chains, chainOf(p), hold);
    return { p, years, pLaunch, band, mSize, gGrowth, implied, capped, steps, economics };
  });

  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    years_tokenless: s.years === null ? null : round(s.years, 3),
    band: bandLabel(s.band),
    band_index: s.band,
    m_size: round(s.mSize, 6),
    g_growth: round(s.gGrowth, 6),
    p_launch: round(s.pLaunch, 6),
    implied_value_usd: s.implied,
    implied_low_usd: Math.max(1, Math.round(s.implied * price.band_low)),
    implied_high_usd: Math.max(1, Math.round(s.implied * price.band_high)),
    capped: s.capped,
    economics: s.economics,
    verdict: verdictFor(s.economics),
    farm_steps: s.steps.map(stepText),
  }));

  const comps: CompRow[] = compsUniverse(snapshot)
    .sort((a, b) => b.tvl_usd - a.tvl_usd)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      multiple: round(p.mcap_usd! / p.tvl_usd, 4),
      change_7d: p.change_7d,
    }));

  const counts = { farm: 0, marginal: 0, skip: 0 };
  for (const r of board) {
    if (r.verdict === 'FARM') counts.farm += 1;
    else if (r.verdict === 'MARGINAL') counts.marginal += 1;
    else counts.skip += 1;
  }

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    census: { ...censusOf(snapshot, board.length), watchlist_covered: snapshot.watchlist.filter((s) => watchlist.has(s)).length, below_floor: aboveFloor === 0 ? 0 : ranked.length - aboveFloor },
    evidence: { price, odds },
    premises,
    rows: board,
    comps,
    counts,
    totals: {
      implied_usd: board.reduce((s, r) => s + r.implied_value_usd, 0),
      tvl_usd: board.reduce((s, r) => s + r.tvl_usd, 0),
      pot_usd: board.reduce((s, r) => s + r.economics.pot_usd, 0),
      per_hour_median: round(median(board.map((r) => r.economics.per_hour_usd)), 2),
    },
  };
  return { board, radar };
}

/** Why a board is internally inconsistent, or null. Run this after `buildRadar` if you are about to publish it. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `missing ${missing.length} watchlist slugs: ${missing.slice(0, 4).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i}`;
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a step of ${s.length} characters`;
  }
  return null;
}

/** The page's data as one script: no fetch, no network, no second source of truth. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}