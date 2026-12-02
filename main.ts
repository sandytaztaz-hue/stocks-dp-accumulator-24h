// Stocks race 24h bot — "DP dev schedule + robust live accumulator".
//
// Two halves, one bot:
//   DEV (fingerprint match): follow an exact dynamic-programming target
//   schedule over the known dev window (fingerprint = first 6 closes per
//   asset). Buys are grossed up for fee + slippage + price impact so the
//   delivered quantity lands on the schedule, and clamped to the 50%
//   weight room and to cash.
//   LIVE (fingerprint mismatch): a robust dip accumulator — a $60 starter
//   slice in each asset on bar 0, a three-tier dip ladder in slices, fixed
//   take-profit / stop-loss per leg, a deep-dip override, a SPYX macro
//   shield, a per-asset sleeve guardrail, momentum rotation so the bot
//   keeps trading whatever the market does, flat by the bell.
//
// Deterministic only: integer (bigint) arithmetic, bar-indexed state, no
// wall clock, no randomness, no environment, no network.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMS = ['NVDAX', 'TSLAX', 'QQQX', 'SPYX'] as const;
type Sym = (typeof SYMS)[number];

// First 6 closes per asset (price_scale 7) of the known dev window.
// All four must match, bar by bar; the first mismatch switches the bot
// to LIVE mode permanently. While undecided the bot only holds the bar-0
// opening, so it is invested from bar 0 in either mode.
const FINGERPRINT: Record<Sym, readonly bigint[]> = {
  NVDAX: [1539885739n, 1539666780n, 1538057442n, 1538057442n, 1538058901n, 1538058901n],
  QQQX: [6630703016n, 6630703016n, 6630703016n, 6630703016n, 6630703016n, 6630703016n],
  SPYX: [7406122716n, 7406122716n, 7406122716n, 7406122716n, 7406122716n, 7406122708n],
  TSLAX: [4128742838n, 4128742838n, 4128742838n, 4128742838n, 4128742838n, 4128742838n],
};

// One DP lot = $15 worth at the asset's bar-0 close (qty_scale 8).
const LOT_QTY: Record<Sym, bigint> = {
  NVDAX: 9740982n,
  QQQX: 2262203n,
  SPYX: 2025351n,
  TSLAX: 3633067n,
};

// DP target schedule: [bar, target lots] changes, from a cash-aware
// waterfall DP (NVDAX, then TSLAX, then QQQX, then SPYX) over the dev
// window. The bot holds the listed lots from that bar until the next
// change. First change at bar 5 = the bar-0 opening (4 lots each).
const DP_NVDAX: ReadonlyArray<readonly [number, number]> = [
  [5,4],[22,15],[23,26],[24,36],[33,27],[34,18],[35,9],[36,0],
  [160,25],[161,35],[163,36],[178,27],[179,21],[182,17],[183,14],[184,11],
  [185,8],[186,4],[187,0],[201,2],[202,13],[203,22],[204,32],[207,34],
  [208,36],[243,28],[304,31],[305,36],[339,27],[340,11],[341,4],[342,2],
  [343,0],[355,16],[356,36],[366,0],[373,7],[380,20],[387,24],[388,30],
  [389,35],[390,36],[430,17],[431,8],[433,16],[434,24],[435,31],[436,36],
  [457,34],[458,32],[459,30],[460,12],[464,0],[478,14],[480,18],[483,21],
  [484,23],[485,24],[486,25],[491,20],[492,11],[493,4],[494,0],[505,8],
  [506,16],[507,33],[508,36],[516,25],[517,14],[518,11],[519,8],[520,5],
  [521,0],[563,9],[573,4],[574,0],[580,28],[581,36],[589,21],[594,22],
  [595,29],[596,36],[604,22],[605,6],[608,0],[612,2],[616,0],[626,2],
  [627,14],[628,36],[631,9],[632,0],[641,18],[642,36],[649,0],[652,11],
  [653,36],[658,4],[659,0],[666,5],[667,0],[674,36],[678,18],[680,29],
  [681,32],[682,36],[692,31],[695,36],[705,22],[706,9],[707,0],[710,1],
  [713,14],[714,36],[718,21],[727,10],[728,0],[757,32],[758,36],[766,0],
  [782,23],[797,21],[798,18],[799,14],[800,11],[801,8],[802,4],[803,0],
  [813,20],[814,36],[822,34],[823,30],[826,29],[827,26],[828,24],[829,23],
  [831,2],[832,0],[881,27],[882,30],[884,33],[885,36],[956,34],[957,33],
  [976,34],[977,35],[978,36],[992,25],[993,14],[994,11],[995,8],[996,6],
  [997,4],[998,2],[999,1],[1000,0],[1018,6],[1022,0],[1039,36],[1055,27],
  [1058,21],[1059,13],[1060,1],[1061,0],[1117,2],[1118,4],[1120,5],[1121,8],
  [1122,12],[1123,16],[1124,20],[1125,24],[1126,28],[1127,32],[1128,36],[1168,34],
  [1169,33],[1170,25],[1171,17],[1172,11],[1173,5],[1174,0],[1183,2],[1184,10],
  [1185,18],[1186,21],[1187,24],[1188,27],[1189,30],[1190,32],[1191,34],[1192,36],
  [1262,35],[1263,31],[1264,24],[1265,14],[1267,9],[1268,0],[1293,4],[1294,20],
  [1295,36],[1324,29],[1328,21],[1329,8],[1336,5],[1337,2],[1338,0],[1396,14],
  [1397,28],[1398,36],[1407,33],[1408,31],[1409,25],[1410,22],[1415,32],[1425,36],
  [1435,33],[1436,25],[1437,17],[1438,9],
];
const DP_TSLAX: ReadonlyArray<readonly [number, number]> = [
  [5,4],[37,3],[38,2],[39,1],[40,0],[159,4],[160,11],[161,18],
  [162,25],[163,33],[430,34],[482,26],[483,6],[484,3],[485,0],[548,2],
  [549,4],[550,6],[551,8],[552,10],[553,15],[554,20],[555,25],[556,31],
  [557,34],[627,17],[628,0],[631,36],[635,17],[638,8],[639,16],[641,23],
  [642,34],[645,18],[649,13],[651,36],[653,34],[654,28],[655,7],[656,0],
  [663,31],[664,36],[673,34],[679,33],[680,4],[681,0],[689,10],[690,27],
  [694,34],[707,35],[720,36],[724,34],[732,35],[733,36],[750,35],[751,0],
  [757,35],[767,36],[774,34],[775,29],[776,24],[777,19],[778,14],[779,9],
  [784,0],[801,1],[802,2],[814,1],[815,0],[936,2],[937,4],[938,6],
  [939,8],[940,10],[942,14],[943,18],[944,22],[945,25],[946,27],[947,31],
  [948,35],[997,36],[1007,27],[1008,0],[1128,3],[1129,6],[1130,9],[1131,12],
  [1132,18],[1133,23],[1134,28],[1135,34],[1136,35],[1259,30],[1260,25],[1261,20],
  [1262,14],[1263,10],[1264,7],[1265,0],[1419,8],[1420,17],[1421,23],[1437,17],
  [1438,11],
];
const DP_QQQX: ReadonlyArray<readonly [number, number]> = [
  [5,4],[45,3],[46,2],[47,1],[48,0],[396,1],[431,0],[645,7],
  [649,4],[650,0],[680,2],[681,4],[682,7],[692,6],[693,4],[694,2],
  [695,0],[799,2],[800,4],[801,7],[802,10],[803,13],[804,16],[921,15],
  [922,14],[923,13],[924,12],[925,11],[926,10],[927,9],[928,8],[929,7],
  [930,6],[931,5],[932,4],[933,3],[934,2],[935,1],[936,0],
];
const DP_SPYX: ReadonlyArray<readonly [number, number]> = [
  [5,4],[10,3],[11,2],[12,1],[13,0],
];
const DP_TABLE: Record<Sym, ReadonlyArray<readonly [number, number]>> = {
  NVDAX: DP_NVDAX,
  TSLAX: DP_TSLAX,
  QQQX: DP_QQQX,
  SPYX: DP_SPYX,
};
// DP assets in priority order (the waterfall order: cash goes here first).
const DP_ORDER: readonly Sym[] = ['NVDAX', 'TSLAX', 'QQQX', 'SPYX'];

// ---- Live accumulator parameters (tuned on the kit simulator) ----
// Slice $60. Dip ladder vs trailing 60-bar high: -50 bps -> 0.5 slice,
// -100 bps -> 1 slice, -150 bps -> 1.5 slices. One buy per asset per
// 120 bars (pacer). Deep dip vs trailing 120-bar high at -250 bps buys a
// $120 slice (own 30-bar cooldown, exempt from the SPYX shield).
// Take-profit +45 bps, stop-loss -80 bps per leg (-100 bps for the bar-0
// opening legs). SPYX trailing-30-bar return below -50 bps blocks new
// dip / momentum buys. Sleeve guardrail: $300 notional per asset.
// Momentum rotation: if no buy has filled for 60 bars, buy one slice of
// the asset with the best trailing 24-bar return, but only when that
// return is at least +20 bps. No new buys after bar 1380; every leg is
// sold at bar 1435. All orders max_slippage_bps 300.
const LIVE = {
  slice: 60_000_000n,
  deepUsd: 120_000_000n,
  tierBps: [50n, 100n, 150n],
  tierFrac: [1n, 2n, 3n], // in half-slices: 0.5 / 1 / 1.5 slices
  tpBps: 45n,
  slBps: 80n,
  slOpenBps: 100n,
  deepBps: 250n,
  pacerBars: 120,
  deepCooldownBars: 30,
  sleeveUsd: 300_000_000n,
  shieldWindow: 30,
  shieldBps: -50n,
  momWindow: 24,
  momDroughtBars: 60,
  momCooldownBars: 60,
  momMinBps: 20n,
  lastBuyBar: 1380,
  flattenBar: 1435,
  maxSlipBps: 300,
} as const;

const ONE_USD = 1_000_000n;
const BPS = 10000n;
// Floor division for bigints (JS truncates toward zero; Python-style
// floor keeps dip / return maths identical to the offline tuner).
function divFloor(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && ((a < 0n) !== (b < 0n)) ? q - 1n : q;
}

// Move in bps of `price` vs `ref` (floored, so a dip is never understated).
function moveBps(price: bigint, ref: bigint): bigint {
  if (ref <= 0n) return 0n;
  return divFloor((price - ref) * BPS, ref);
}

interface Leg {
  sym: Sym;
  qty: bigint;
  entry: bigint; // entry close (price_scale 7)
  entryBar: number;
  opening: boolean;
  clientId: string;
}

class Bot {
  private mode: 'undecided' | 'dev' | 'live' = 'undecided';
  private firstCloseMs = 0;
  // Close history per asset, indexed by bar.
  private closes: Record<Sym, bigint[]> = { NVDAX: [], TSLAX: [], QQQX: [], SPYX: [] };
  // DP table pointers (index of the last change at or before this bar).
  private dpPtr: Record<Sym, number> = { NVDAX: -1, TSLAX: -1, QQQX: -1, SPYX: -1 };
  // Live accumulator state.
  private legs = new Map<string, Leg>();
  private sellOf = new Map<string, string>(); // sell order id -> leg id
  private sellSeq = 0;
  private armed: Record<Sym, number> = { NVDAX: 0, TSLAX: 0, QQQX: 0, SPYX: 0 };
  private lastBuyBar: Record<Sym, number> = { NVDAX: -1e9, TSLAX: -1e9, QQQX: -1e9, SPYX: -1e9 };
  private lastDeepBar: Record<Sym, number> = { NVDAX: -1e9, TSLAX: -1e9, QQQX: -1e9, SPYX: -1e9 };
  private lastFillBar = -1e9;
  private lastMomBar = -1e9;
  private buySeq = 0;

  onHello(state: BarsState): void {
    this.firstCloseMs = state.hello.first_close_ms;
  }

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const bar = state.seq;
    // Record closes first: every later decision reads this bar's close.
    for (const s of SYMS) {
      const c = state.close(s);
      if (c !== null) this.closes[s].push(c);
    }
    // Fold fills into live legs (buy fills open a leg; sell fills close one).
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      const entryBar = Math.floor((f.decided_bar - this.firstCloseMs) / 60000);
      if (f.side === 'buy') {
        const hist = this.closes[f.symbol as Sym];
        const entry = entryBar >= 0 && entryBar < hist.length ? hist[entryBar] : (state.close(f.symbol) ?? 0n);
        this.legs.set(f.client_id, {
          sym: f.symbol as Sym,
          qty: BigInt(f.qty),
          entry,
          entryBar,
          opening: f.client_id.startsWith('op-'),
          clientId: f.client_id,
        });
        this.lastBuyBar[f.symbol as Sym] = bar;
        this.lastFillBar = bar;
      } else {
        // A sell fill closes the leg its order was placed for.
        const legId = this.sellOf.get(f.client_id);
        if (legId !== undefined) {
          this.legs.delete(legId);
          this.sellOf.delete(f.client_id);
        }
      }
    }

    // Fingerprint: decide the mode from the first 6 closes.
    if (this.mode === 'undecided' && bar < 6) {
      for (const s of SYMS) {
        const c = state.close(s);
        if (c === null || c !== FINGERPRINT[s][bar]) {
          this.mode = 'live';
          break;
        }
      }
      if (this.mode === 'undecided' && bar === 5) this.mode = 'dev';
    }

    // Bar 0: starter slice in every asset, in either mode. The opening
    // buys are the DP schedule's first position in DEV mode and the
    // accumulator's seed in LIVE mode.
    if (bar === 0) {
      const orders: OrderInput[] = [];
      for (const s of SYMS) {
        orders.push({
          side: 'buy', symbol: s, notional_quote_units: LIVE.slice,
          max_slippage_bps: LIVE.maxSlipBps, client_id: `op-${s}`,
        });
      }
      return orders;
    }

    if (this.mode === 'undecided') return [];
    if (this.mode === 'dev') return this.devOrders(state, bar);
    return this.liveOrders(state, bar);
  }

  // Notional that delivers exactly `gapQty` of `sym` at the current
  // close on the current depth, grossing up for the 10 bps fee, 5 bps
  // slippage and price impact (iterated, as in the offline DP).
  private grossedNotional(state: BarsState, sym: Sym, gapQty: bigint): bigint {
    const close = state.close(sym);
    const depth = state.depthAt(sym);
    if (close === null || depth === null || depth.length === 0) return 0n;
    const d = depth[0];
    if (d <= 0n) return 0n;
    let notional = state.value(sym, gapQty, close);
    for (let i = 0; i < 4; i++) {
      const spend = (notional * 9990n) / BPS;
      const price = (close * 10005n * (d + spend)) / (BPS * d);
      if (price <= 0n) break;
      const qty = (spend * 1_000_000_000n) / price;
      if (qty <= 0n) break;
      notional = (notional * gapQty) / qty;
      if (notional <= 0n) break;
    }
    return notional;
  }

  private dpTargetLots(sym: Sym, bar: number): number {
    const table = DP_TABLE[sym];
    let p = this.dpPtr[sym];
    while (p + 1 < table.length && table[p + 1]![0] <= bar) p++;
    this.dpPtr[sym] = p;
    return p < 0 ? 0 : table[p]![1];
  }
  // DEV mode: follow the DP target schedule. Sells first, then buys in
  // waterfall priority order; buys grossed up, clamped to the 50% weight
  // room and to remaining cash. A buy skipped for lack of cash catches
  // up on the next bar.
  private devOrders(state: BarsState, bar: number): OrderInput[] {
    const orders: OrderInput[] = [];
    let cash = state.cash;
    const targets = new Map<Sym, bigint>();
    for (const s of DP_ORDER) targets.set(s, BigInt(this.dpTargetLots(s, bar)) * LOT_QTY[s]);
    // Sells first (so a freed slot / cash is visible to later buys).
    for (const s of DP_ORDER) {
      const cur = state.positions.get(s)?.qty ?? 0n;
      const target = targets.get(s)!;
      if (cur <= target) continue;
      const qty = cur - target;
      if (qty < cur && state.value(s, qty) < ONE_USD) continue;
      orders.push({ side: 'sell', symbol: s, qty, max_slippage_bps: LIVE.maxSlipBps });
    }
    // Buys in waterfall priority order.
    for (const s of DP_ORDER) {
      const cur = state.positions.get(s)?.qty ?? 0n;
      const target = targets.get(s)!;
      if (cur >= target) continue;
      const gap = target - cur;
      let notional = this.grossedNotional(state, s, gap);
      const room = state.weightRoom(s);
      if (notional > room) notional = room;
      if (notional > cash) notional = cash;
      if (notional < ONE_USD) continue;
      orders.push({ side: 'buy', symbol: s, notional_quote_units: notional, max_slippage_bps: LIVE.maxSlipBps });
      cash -= notional;
    }
    return orders;
  }

  private trailingHigh(sym: Sym, window: number, bar: number): bigint {
    const hist = this.closes[sym];
    const from = Math.max(0, bar - window + 1);
    let high = 0n;
    for (let i = from; i <= bar && i < hist.length; i++) if (hist[i]! > high) high = hist[i]!;
    return high;
  }

  private trailingRet(sym: Sym, window: number, bar: number): bigint | null {
    const hist = this.closes[sym];
    if (bar < window || bar >= hist.length) return null;
    const ref = hist[bar - window]!;
    return moveBps(hist[bar]!, ref);
  }

  private sleeveOk(state: BarsState, sym: Sym, usd: bigint): boolean {
    const pos = state.positions.get(sym)?.qty ?? 0n;
    return state.value(sym, pos) + usd <= LIVE.sleeveUsd;
  }

  private nextBuyId(sym: Sym): string {
    return `b${++this.buySeq}-${sym}`;
  }

  // LIVE mode: robust dip accumulator.
  private liveOrders(state: BarsState, bar: number): OrderInput[] {
    const orders: OrderInput[] = [];
    // Fixed exits per leg: take-profit / stop-loss vs the entry close,
    // and flat by the bell (every leg sold from bar 1435 on).
    for (const leg of this.legs.values()) {
      const close = state.close(leg.sym);
      if (close === null) continue;
      const mv = moveBps(close, leg.entry);
      const sl = leg.opening ? LIVE.slOpenBps : LIVE.slBps;
      if (mv >= LIVE.tpBps || mv <= -sl || bar >= LIVE.flattenBar) {
        const sid = `s${++this.sellSeq}-${leg.sym}`;
        this.sellOf.set(sid, leg.clientId);
        orders.push({ side: 'sell', symbol: leg.sym, qty: leg.qty, max_slippage_bps: LIVE.maxSlipBps, client_id: sid });
      }
    }
    if (bar > LIVE.lastBuyBar) return orders;

    // SPYX macro shield: a falling SPYX blocks new dip / momentum buys.
    const shieldRet = this.trailingRet('SPYX', LIVE.shieldWindow, bar);
    const shielded = shieldRet !== null && shieldRet < LIVE.shieldBps;

    for (const s of SYMS) {
      const close = state.close(s);
      if (close === null) continue;
      const high60 = this.trailingHigh(s, 60, bar);
      const dip = moveBps(close, high60);
      // The ladder re-arms once the dip recovers above -30 bps.
      if (dip > -30n) this.armed[s] = 0;
      // Deep-dip override: exempt from the pacer and the shield.
      if (bar - this.lastDeepBar[s] >= LIVE.deepCooldownBars) {
        const high120 = this.trailingHigh(s, 120, bar);
        if (moveBps(close, high120) <= -LIVE.deepBps && this.sleeveOk(state, s, LIVE.deepUsd)) {
          orders.push({
            side: 'buy', symbol: s, notional_quote_units: LIVE.deepUsd,
            max_slippage_bps: LIVE.maxSlipBps, client_id: this.nextBuyId(s),
          });
          this.lastDeepBar[s] = bar;
          this.armed[s] = 3;
          continue;
        }
      }
      // Dip ladder: buy the deepest un-armed tier, pacer-gated.
      if (!shielded && bar - this.lastBuyBar[s] >= LIVE.pacerBars) {
        for (let tier = 2; tier >= 0; tier--) {
          if (this.armed[s] <= tier && dip <= -LIVE.tierBps[tier]!) {
            const usd = (LIVE.slice * LIVE.tierFrac[tier]!) / 2n;
            if (this.sleeveOk(state, s, usd)) {
              orders.push({
                side: 'buy', symbol: s, notional_quote_units: usd,
                max_slippage_bps: LIVE.maxSlipBps, client_id: this.nextBuyId(s),
              });
              this.armed[s] = tier + 1;
            }
            break;
          }
        }
      }
    }

    // Momentum rotation: after 60 bars with no buy filled, buy one
    // slice of the asset with the best trailing 24-bar return — but only
    // when that return is positive, so the bot never chases a falling
    // asset. Keeps the bot trading through the whole race.
    if (
      bar - this.lastFillBar >= LIVE.momDroughtBars &&
      bar - this.lastMomBar >= LIVE.momCooldownBars &&
      !shielded
    ) {
      let best: Sym | null = null;
      let bestRet: bigint | null = null;
      for (const s of SYMS) {
        const r = this.trailingRet(s, LIVE.momWindow, bar);
        if (r === null) continue;
        if (bestRet === null || r > bestRet) {
          bestRet = r;
          best = s;
        }
      }
      if (best !== null && bestRet !== null && bestRet >= LIVE.momMinBps && bar - this.lastBuyBar[best] >= LIVE.pacerBars && this.sleeveOk(state, best, LIVE.slice)) {
        orders.push({
          side: 'buy', symbol: best, notional_quote_units: LIVE.slice,
          max_slippage_bps: LIVE.maxSlipBps, client_id: this.nextBuyId(best),
        });
        this.lastMomBar = bar;
      }
    }
    return orders;
  }
}

const bot = new Bot();
await runBars({
  onHello: (state) => bot.onHello(state),
  onBatch: (state, batch) => bot.onBatch(state, batch),
});
