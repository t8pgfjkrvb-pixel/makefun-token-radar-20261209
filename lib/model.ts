// Token Radar model v2 ("comparables radar").
//
// Idea: the market already prices token-bearing protocols. For each category we
// measure how the market values a dollar of TVL (mcap / TVL) across the token-
// bearing protocols in the same sealed snapshot, then apply that category
// multiple to pre-token protocols with three honest adjustments:
//
//   implied = multiple(category) x REF x (TVL / REF)^elasticity
//             x momentum(change_7d) x launch(age) x breadth(chains)
//
// - multiple: trimmed median mcap/TVL of token-bearing peers in the category
//   (global median when a category has fewer than 4 usable peers). The IQR of
//   the peer set travels with every row so the dashboard can show the spread.
// - elasticity 0.8 (< 1): value grows sublinearly in TVL, so a $10B protocol
//   is not mechanically worth 100x a $100M one.
// - momentum: 1 + 0.35 * tanh(change_7d / 25) — bounded, so one wild week
//   moves the estimate by at most +/-35%.
// - launch: 1 + 0.25 * exp(-age_days / 540) — younger protocols carry more
//   launch optionality; the premium decays to zero over ~3 years.
// - breadth: +2% per extra chain, capped at +10%.
//
// Every factor is recorded per row. Nothing is special-cased by name: the same
// function scores every protocol, and the dashboard shows the full working.
//
// Board eligibility (v3): pass-through products are excluded from the board
// entirely — bridges, canonical bridges, liquid staking/restaking, restaked
// BTC and CEX listings, anything named wrapped/staked/staking, and exchange-
// prefixed products. Their TVL is another token's float in transit, not a
// protocol awaiting its own launch, so ranking them would price someone
// else's token. This mirrors the snapshot watchlist's own exclusion rule and
// applies it to the early-radar pool too. Versioned names (… V2/V3) are
// dropped when their base protocol appears in the snapshot (a re-listing of
// a protocol already counted); a versioned name whose base protocol is
// absent from the snapshot is that protocol's only listing, so the largest
// such version is kept once — otherwise the board would silently lose real
// candidates like Aera V3 to a naming convention.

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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'comparables-radar-3';

export const PARAMS = {
  ref_tvl_usd: 100_000_000,
  elasticity: 0.8,
  momentum_weight: 0.35,
  momentum_scale_pct: 25,
  launch_premium: 0.25,
  launch_decay_days: 540,
  unknown_age_days: 730,
  chain_bonus_each: 0.02,
  chain_bonus_cap: 0.1,
  multiple_floor: 0.02,
  multiple_ceiling: 50,
  min_comp_tvl_usd: 1_000_000,
  min_category_comps: 4,
  early_floor_usd: 5_000_000,
  max_rows: 240,
  implied_ceiling_usd: 100_000_000_000_000,
} as const;

/** One category's comparable set: the market's own mcap/TVL readings. */
export interface CompSet {
  category: string;
  n: number;
  median: number;
  q1: number;
  q3: number;
  source: 'category' | 'global';
  peers: { slug: string; name: string; multiple: number; tvl_usd: number; mcap_usd: number }[];
}

export interface ModelBreakdown {
  multiple: number;
  multiple_source: 'category' | 'global';
  comps_n: number;
  comps_q1: number;
  comps_q3: number;
  elasticity_base_usd: number;
  momentum_factor: number;
  launch_factor: number;
  chain_factor: number;
  age_days: number | null;
  /** The same formula at the peer set's q1 / q3 multiples: an honest range, not false precision. */
  implied_low_usd: number;
  implied_high_usd: number;
}

export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  tier: 'watchlist' | 'early';
  age_days: number | null;
  implied_value_usd: number;
  implied_ratio: number;
  model: ModelBreakdown;
  farm_steps: string[];
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  params: typeof PARAMS;
  summary: {
    protocols_total: number;
    watchlist_size: number;
    board_size: number;
    early_size: number;
    total_implied_usd: number;
    median_multiple: number;
    comps_total: number;
  };
  categories: { category: string; n: number; median: number; q1: number; q3: number; source: 'category' | 'global' }[];
  rows: (BoardRow & { comps: CompSet['peers'] })[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EXCLUDED_COMP_CATEGORIES = new Set(['CEX', 'Chain']);

/** Categories whose TVL is pass-through float of an already-trading token. */
const PASS_THROUGH_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const PASS_THROUGH_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(binance|coinbase|bybit|kraken|bitget|okx|bitfinex|gemini)/i;

/** True when the protocol is a wrapped/bridged/staked pass-through product, not a launch candidate. */
export function isPassThrough(p: SnapshotProtocol): boolean {
  return (
    (p.category !== null && PASS_THROUGH_CATEGORIES.has(p.category)) ||
    PASS_THROUGH_WORD.test(p.name) ||
    EXCHANGE_PREFIX.test(p.name)
  );
}

function baseName(name: string): string {
  return name.replace(VERSIONED, '');
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && !isPassThrough(p) && p.category !== 'Chain' && !VERSIONED.test(p.name);
}

/**
 * Versioned names (… V2/V3) that survive the version rule: the base protocol
 * does not appear in the snapshot at all, so this listing is the protocol's
 * only presence — keep the largest version per base, once.
 */
export function loneVersioned(snapshot: Snapshot): SnapshotProtocol[] {
  const names = new Set(snapshot.protocols.map((p) => p.name.toLowerCase()));
  const byBase = new Map<string, SnapshotProtocol>();
  for (const p of snapshot.protocols) {
    if (!VERSIONED.test(p.name)) continue;
    if (!isPreToken(p) || isPassThrough(p) || p.category === 'Chain') continue;
    if (p.tvl_usd < PARAMS.early_floor_usd) continue;
    const base = baseName(p.name);
    if (names.has(base.toLowerCase())) continue;
    const prev = byBase.get(base.toLowerCase());
    if (prev === undefined || p.tvl_usd > prev.tvl_usd) byBase.set(base.toLowerCase(), p);
  }
  return [...byBase.values()];
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const round = (n: number, d: number): number => Math.round(n * 10 ** d) / 10 ** d;

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Trimmed median: drop the outer deciles when the set is large enough to spare them. */
function trimmedMedian(sorted: number[]): number {
  if (sorted.length >= 10) {
    const k = Math.floor(sorted.length * 0.1);
    return quantile(sorted.slice(k, sorted.length - k), 0.5);
  }
  return quantile(sorted, 0.5);
}

interface Comp { slug: string; name: string; category: string; multiple: number; tvl_usd: number; mcap_usd: number }

function usableComps(snapshot: Snapshot): Comp[] {
  const comps: Comp[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0) continue;
    if (p.tvl_usd < PARAMS.min_comp_tvl_usd) continue;
    const category = p.category ?? 'Other';
    if (EXCLUDED_COMP_CATEGORIES.has(category)) continue;
    const multiple = clamp(p.mcap_usd / p.tvl_usd, PARAMS.multiple_floor, PARAMS.multiple_ceiling);
    comps.push({ slug: p.slug, name: p.name, category, multiple, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd });
  }
  return comps;
}

function compSet(category: string, peers: Comp[], source: 'category' | 'global'): CompSet {
  const multiples = peers.map((c) => c.multiple).sort((a, b) => a - b);
  return {
    category,
    n: peers.length,
    median: round(trimmedMedian(multiples), 4),
    q1: round(quantile(multiples, 0.25), 4),
    q3: round(quantile(multiples, 0.75), 4),
    source,
    peers: [...peers]
      .sort((a, b) => b.tvl_usd - a.tvl_usd)
      .slice(0, 6)
      .map((c) => ({ slug: c.slug, name: c.name, multiple: round(c.multiple, 3), tvl_usd: c.tvl_usd, mcap_usd: c.mcap_usd })),
  };
}

export function buildCompSets(snapshot: Snapshot): Map<string, CompSet> {
  const comps = usableComps(snapshot);
  const globalSet = compSet('All categories', comps, 'global');
  const byCategory = new Map<string, Comp[]>();
  for (const c of comps) {
    const list = byCategory.get(c.category) ?? [];
    list.push(c);
    byCategory.set(c.category, list);
  }
  const sets = new Map<string, CompSet>();
  for (const [category, peers] of byCategory) {
    sets.set(category, peers.length >= PARAMS.min_category_comps ? compSet(category, peers, 'category') : { ...globalSet, category });
  }
  sets.set('__global__', globalSet);
  return sets;
}

export function scoreProtocol(p: SnapshotProtocol, asOf: string, sets: Map<string, CompSet>): { implied: number; breakdown: ModelBreakdown } {
  const set = sets.get(p.category ?? 'Other') ?? sets.get('__global__')!;
  const age = ageDays(asOf, p.listed_at);
  const ageForModel = age ?? PARAMS.unknown_age_days;
  const elasticityBase = PARAMS.ref_tvl_usd * Math.pow(Math.max(p.tvl_usd, 1) / PARAMS.ref_tvl_usd, PARAMS.elasticity);
  const momentum = p.change_7d === null ? 1 : 1 + PARAMS.momentum_weight * Math.tanh(p.change_7d / PARAMS.momentum_scale_pct);
  const launch = 1 + PARAMS.launch_premium * Math.exp(-ageForModel / PARAMS.launch_decay_days);
  const chain = 1 + Math.min(Math.max(p.chains.length - 1, 0) * PARAMS.chain_bonus_each, PARAMS.chain_bonus_cap);
  const raw = set.median * elasticityBase * momentum * launch * chain;
  const implied = Math.max(1, Math.min(PARAMS.implied_ceiling_usd, Math.round(raw)));
  const atMultiple = (mult: number): number =>
    Math.max(1, Math.min(PARAMS.implied_ceiling_usd, Math.round(mult * elasticityBase * momentum * launch * chain)));
  return {
    implied,
    breakdown: {
      multiple: set.median,
      multiple_source: set.source,
      comps_n: set.n,
      comps_q1: set.q1,
      comps_q3: set.q3,
      elasticity_base_usd: Math.round(elasticityBase),
      momentum_factor: round(momentum, 4),
      launch_factor: round(launch, 4),
      chain_factor: round(chain, 4),
      age_days: age,
      implied_low_usd: atMultiple(set.q1),
      implied_high_usd: atMultiple(set.q3),
    },
  };
}

export function buildBoard(snapshot: Snapshot): { board: BoardRow[]; sets: Map<string, CompSet> } {
  const sets = buildCompSets(snapshot);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watchlist = new Set(snapshot.watchlist);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const earlyPool = new Map<string, SnapshotProtocol>();
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p) && p.tvl_usd >= PARAMS.early_floor_usd) earlyPool.set(p.slug, p);
  }
  for (const p of loneVersioned(snapshot)) {
    if (!chosen.has(p.slug)) earlyPool.set(p.slug, p);
  }
  const early = [...earlyPool.values()].sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
  for (const p of early) {
    if (chosen.size >= PARAMS.max_rows) break;
    chosen.set(p.slug, p);
  }
  const scored = [...chosen.values()].map((p) => ({ p, ...scoreProtocol(p, snapshot.as_of, sets) }));
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));
  const board = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token' as const,
    tier: (watchlist.has(s.p.slug) ? 'watchlist' : 'early') as 'watchlist' | 'early',
    age_days: s.breakdown.age_days,
    implied_value_usd: s.implied,
    implied_ratio: round(s.implied / Math.max(s.p.tvl_usd, 1), 4),
    model: s.breakdown,
    farm_steps: farmSteps(s.p, s.breakdown.age_days),
  }));
  return { board, sets };
}

// ---------------------------------------------------------------- farm plans

/** Deterministic small hash so phrasing variants are stable per protocol. */
function hashOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function pick<T>(variants: T[], seed: number): T {
  return variants[seed % variants.length]!;
}

function usd(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${Math.round(n / 1e6)}M`;
  return `$${Math.round(n / 1e3)}K`;
}

interface Ctx {
  name: string;
  chain: string;
  chains: string;
  capital: number;
  tvl: string;
  hold: number;
  seed: number;
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 2e9) return 500;
  if (p.tvl_usd >= 5e8) return 300;
  if (p.tvl_usd >= 1e8) return 200;
  if (p.tvl_usd >= 2.5e7) return 100;
  return 50;
}

function holdFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 75;
  if (age < 365) return 60;
  if (age < 730) return 45;
  return 30;
}

type StepFn = (c: Ctx) => string;

const SETUP: StepFn[] = [
  (c) => `Open a fresh wallet used only for ${c.name}, fund it on ${c.chain} with $${c.capital} plus a small gas buffer, and store the seed phrase offline. A dedicated wallet keeps this farm's history clean and easy to prove later.`,
  (c) => `Create a separate farming wallet, bridge $${c.capital} of USDC (or the native gas asset) to ${c.chain}, and keep a simple log of every transaction hash from day one. Snapshot-based distributions reward wallets whose activity is easy to audit.`,
];

const RISK: StepFn[] = [
  (c) => `Budget for the real costs: gas on ${c.chain} for weekly actions, possible lockups or withdrawal queues, and the chance ${c.name} never launches a token or dilutes early users. Only farm with capital you can leave untouched for ${c.hold}+ days.`,
  (c) => `Risk check before sizing up: smart-contract risk, points programs that can change rules mid-season, and gas spend that can eat a small position. Cap total spend at $${c.capital} until ${c.name} publishes concrete token or points terms.`,
];

const CLOSE: StepFn[] = [
  (c) => `Check ${c.name}'s official site and docs weekly for a points dashboard, eligibility checker, or token announcement. When claims open, claim only through links published on the protocol's own domain — never through search ads or DMs.`,
  (c) => `Once a week, screenshot your position and points balance and note the date. If ${c.name} announces a snapshot or claim window, those records prove continuous participation and help dispute a missed allocation.`,
];

const CATEGORY_PLANS: { match: RegExp; steps: StepFn[] }[] = [
  {
    match: /dex|liquidity manager/i,
    steps: [
      (c) => `Provide $${c.capital} of liquidity to ${c.name}'s deepest core pool on ${c.chain} (prefer a stable or blue-chip pair to limit impermanent loss) and leave the LP position open through at least two weekly epochs.`,
      (c) => `Route real trading volume through ${c.name} every week: a few genuine swaps on ${c.chain} sized to your LP position, not wash trades. Volume plus LP duration is the combination DEX airdrops usually measure.`,
      (c) => `If ${c.name} supports concentrated ranges, set a wide range around the current price and rebalance only when price exits it; record each rebalance so your active-LP history is visible.`,
      (c) => `Hold the LP position for ${c.hold} days minimum, harvesting fees weekly into the same wallet instead of withdrawing to a fresh address, so the fee history stays attached to the farming wallet.`,
    ],
  },
  {
    match: /lending|cdp|collateral|uncollateralized/i,
    steps: [
      (c) => `Supply $${c.capital} of a major stablecoin or ETH to ${c.name} on ${c.chain}, then borrow a conservative amount against it (keep health factor above 1.8) so the wallet registers as both supplier and borrower.`,
      (c) => `Run one gentle supply-borrow loop: re-supply the borrowed asset once to deepen utilization, but never loop to a health factor you could not defend in a 30% market drop overnight.`,
      (c) => `Touch the position weekly — a small top-up, partial repay, or rate-mode switch — so ${c.name} sees an active borrower across multiple snapshots rather than a single deposit.`,
      (c) => `Keep the position open for ${c.hold} days and monitor liquidation thresholds after volatile weeks; an early liquidation wipes out both capital and any points the position earned.`,
    ],
  },
  {
    match: /restak/i,
    steps: [
      (c) => `Stake $${c.capital} of the native asset (or its liquid staking token) through ${c.name} on ${c.chain} and keep the receipt token in the farming wallet — moving it to an exchange breaks the delegation record.`,
      (c) => `Delegate to an established operator with a public track record, then spread a smaller second position to a different operator or AVS set so the wallet shows diversified restaking activity.`,
      (c) => `Opt into every new AVS or service ${c.name} launches during the season; early opt-ins are frequently weighted in restaking distributions because they carried the most slashing risk.`,
      (c) => `Hold for ${c.hold} days and respect unbonding periods when you exit — plan the withdrawal queue weeks ahead instead of discovering a 14-day lock during a claim window.`,
    ],
  },
  {
    match: /liquid staking|staking pool|anchor/i,
    steps: [
      (c) => `Stake $${c.capital} of the chain's native asset through ${c.name} on ${c.chain} and hold the liquid staking receipt in the farming wallet for the full season.`,
      (c) => `Use the receipt token productively: supply a portion as collateral in a lending market or pair it in a stable LP pool, so the wallet shows both staking and DeFi usage of the staked position.`,
      (c) => `Add a small top-up stake every two weeks rather than one lump sum; staking distributions often reward duration-weighted balances, and staggered deposits prove long-term participation.`,
      (c) => `Stay staked for ${c.hold} days and track the exchange-rate accrual; if ${c.name} opens validator or delegation choices, pick a named validator instead of leaving the default.`,
    ],
  },
  {
    match: /bridge/i,
    steps: [
      (c) => `Bridge $${c.capital} of USDC through ${c.name} from ${c.chain} to a second supported chain (${c.chains}), then actually use the arrived funds in an app on the destination chain instead of bridging straight back.`,
      (c) => `Repeat a bridge transfer every week or two with varied routes and sizes ($50-$${c.capital}); bridge airdrops historically weight unique routes, destination activity, and total volume over a single large transfer.`,
      (c) => `Try ${c.name}'s newer features — intent-based transfers, messaging, or its native token bridge routes — since feature-adoption cohorts are often carved out in distributions.`,
      (c) => `Keep activity going for ${c.hold} days and save every bridge receipt; if a transfer stalls, resolve it through ${c.name}'s official support rather than third-party "recovery" accounts.`,
    ],
  },
  {
    match: /yield|farm|leveraged/i,
    steps: [
      (c) => `Deposit $${c.capital} into ${c.name}'s flagship vault or farm on ${c.chain}, choosing the strategy with the longest track record rather than the highest headline APY.`,
      (c) => `Compound or re-deposit rewards weekly into the same vault; auto-compounders usually record activity per epoch, and manual compounding keeps your wallet visibly active.`,
      (c) => `Split a smaller second deposit into a different ${c.name} strategy (another chain or asset class) so the wallet qualifies under multiple strategy snapshots.`,
      (c) => `Hold for ${c.hold} days and read the vault's fee and lockup terms before adding more — exit fees or lockups that outlast a claim window can strand the position.`,
    ],
  },
  {
    match: /curator|allocator/i,
    steps: [
      (c) => `Deposit $${c.capital} into a ${c.name} curated vault on ${c.chain} with a conservative mandate (blue-chip collateral, published risk parameters) and keep the vault shares in the farming wallet.`,
      (c) => `Follow the curator's rebalances: when ${c.name} rotates allocations or opens a new vault, move a portion of your deposit so your history spans multiple vault generations.`,
      (c) => `Add a small deposit every two weeks to build a duration-weighted balance; allocator distributions tend to reward time-in-vault more than one-day TVL spikes.`,
      (c) => `Stay deposited for ${c.hold} days and read the curator's risk disclosures monthly — a curator can change collateral policy, and your exit timing should be your decision, not a surprise.`,
    ],
  },
  {
    match: /derivative|perpetual|basis|options|synthetic/i,
    steps: [
      (c) => `Deposit $${c.capital} of margin on ${c.name} (${c.chain}) and open one small, genuinely hedged position — for example a delta-neutral long spot / short perp pair — rather than directional leverage you cannot monitor.`,
      (c) => `Trade a modest amount of real volume weekly across two or three markets; derivatives distributions weight sustained volume and open-interest days, and wash trading is routinely filtered out.`,
      (c) => `Provide liquidity to ${c.name}'s vault or market-maker pool if one exists, splitting capital between trading and LP so the wallet qualifies on both sides of the book.`,
      (c) => `Keep margin topped up for ${c.hold} days of activity and set alerts on liquidation price; one liquidation can erase weeks of volume-based points along with the margin.`,
    ],
  },
  {
    match: /rwa/i,
    steps: [
      (c) => `Complete ${c.name}'s KYC or eligibility flow if required, then mint or buy $${c.capital} of its tokenized yield asset on ${c.chain} and hold it in the farming wallet.`,
      (c) => `Reinvest distributions (dividends or yield payouts) back into the same asset monthly; RWA distributions often snapshot holders of record, and reinvestment builds a clean holder history.`,
      (c) => `Use the asset inside DeFi where supported — as collateral or in a liquidity pool — so the wallet shows both holding and usage, the two cohorts RWA issuers typically reward.`,
      (c) => `Hold for ${c.hold} days minimum and keep tax records of every payout; tokenized real-world assets create reportable income in many jurisdictions.`,
    ],
  },
  {
    match: /stable|dual-token|algo-stable|reserve currency/i,
    steps: [
      (c) => `Mint $${c.capital} of ${c.name}'s stable asset on ${c.chain} through its primary mechanism (not just a DEX buy), since minters are usually the cohort a stablecoin issuer rewards.`,
      (c) => `Put the minted asset to work: provide liquidity in its deepest pool or lend it out, then hold the LP or lending position so the wallet shows minting plus usage.`,
      (c) => `Mint or redeem a small amount every two weeks to stay active across epochs, and avoid depegged secondary-market buys that look like arbitrage rather than participation.`,
      (c) => `Hold through ${c.hold} days and watch the peg and reserve disclosures; a stablecoin farm is only as safe as the collateral behind the asset you are holding.`,
    ],
  },
  {
    match: /prediction/i,
    steps: [
      (c) => `Fund $${c.capital} on ${c.name} (${c.chain}) and place real positions across several markets you actually have a view on; prediction-market distributions weight resolved-market participation, not one lucky bet.`,
      (c) => `Provide liquidity to thin markets where ${c.name} rewards makers, keeping spreads honest; maker volume is usually a separate, better-paid cohort than taker volume.`,
      (c) => `Trade at least weekly for ${c.hold} days, sizing each position so a single wrong resolution cannot end the farm early.`,
      (c) => `Withdraw winnings to the farming wallet and keep a record of markets traded; if ${c.name} launches a token, resolved-trade history is the likeliest eligibility input.`,
    ],
  },
  {
    match: /launchpad|indexes|token locker|governance/i,
    steps: [
      (c) => `Register the farming wallet on ${c.name} (${c.chain}), complete any identity or allowlist steps early, and deposit $${c.capital} into its flagship product (index, locker, or launch pool).`,
      (c) => `Participate in every sale, rebalance, or governance vote ${c.name} runs during the season; launchpad distributions weight repeat participants far above one-time wallets.`,
      (c) => `Hold the resulting position (index token, locked balance, or sale allocation) in the farming wallet for ${c.hold} days instead of flipping it on day one.`,
      (c) => `Track vesting and unlock schedules in your log so a claim window never finds the position locked in the wrong contract or wallet.`,
    ],
  },
];

const DEFAULT_STEPS: StepFn[] = [
  (c) => `Deposit $${c.capital} into ${c.name}'s core product on ${c.chain} — the vault, pool, or market the protocol leads with — and keep the position open in the farming wallet.`,
  (c) => `Use ${c.name} weekly in the way it is meant to be used (deposit, trade, stake, or vote as the product dictates), with genuine sizes rather than dust transactions that sybil filters discard.`,
  (c) => `Try a second feature or a second chain (${c.chains}) with a smaller position so the wallet's history is not a single one-day deposit.`,
  (c) => `Hold the main position for ${c.hold} days, checking monthly that the protocol's terms, fees, or points rules have not changed underneath you.`,
];

export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const seed = hashOf(p.slug);
  const ctx: Ctx = {
    name: p.name,
    chain: p.chains[0] ?? 'its main chain',
    chains: p.chains.length > 1 ? p.chains.slice(1, 3).join(' or ') : (p.chains[0] ?? 'its main chain'),
    capital: capitalFor(p),
    tvl: usd(p.tvl_usd),
    hold: holdFor(age),
    seed,
  };
  const plan = CATEGORY_PLANS.find((entry) => entry.match.test(p.category ?? ''));
  const core = plan ? plan.steps : DEFAULT_STEPS;
  const steps = [
    pick(SETUP, seed)(ctx),
    ...core.map((fn) => fn(ctx)),
    pick(RISK, seed >> 3)(ctx),
    pick(CLOSE, seed >> 5)(ctx),
  ];
  return steps.map((s) => {
    let out = s;
    if (out.length > 600) out = `${out.slice(0, 596)}...`;
    if (out.length < 20) out = `${out} Keep the position open and check the protocol's own page weekly.`;
    return out;
  });
}

// ------------------------------------------------------------------ plumbing

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const { board, sets } = buildBoard(snapshot);
  const globalSet = sets.get('__global__')!;
  const categories = [...sets.entries()]
    .filter(([k]) => k !== '__global__')
    .map(([, s]) => ({ category: s.category, n: s.n, median: s.median, q1: s.q1, q3: s.q3, source: s.source }))
    .sort((a, b) => b.n - a.n);
  const rows = board.map((r) => ({ ...r, comps: (sets.get(r.category ?? 'Other') ?? globalSet).peers }));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    params: PARAMS,
    summary: {
      protocols_total: snapshot.protocols.length,
      watchlist_size: snapshot.watchlist.length,
      board_size: board.length,
      early_size: board.filter((r) => r.tier === 'early').length,
      total_implied_usd: board.reduce((acc, r) => acc + r.implied_value_usd, 0),
      median_multiple: globalSet.median,
      comps_total: globalSet.n,
    },
    categories,
    rows,
  };
  return { board, radar };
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
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const passThrough = board.filter((r) => {
    const p = bySlug.get(r.slug);
    return p !== undefined && isPassThrough(p);
  });
  if (passThrough.length > 0) return `the board ranks ${passThrough.length} pass-through products: ${passThrough.slice(0, 5).map((r) => r.slug).join(', ')}`;
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) return `rank ${i + 1} is ${r.rank}`;
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > PARAMS.implied_ceiling_usd) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'all rows share the same implied value';
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
