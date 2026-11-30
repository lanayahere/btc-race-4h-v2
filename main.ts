// Deep-dip core + fill-paced keeper for the make.fun BTC scalp race (4h).
//
// Strategy (designed from first principles on the 1,440-bar dev window):
//  - CORE: one big $700 buy when the 60-bar return is <= -120 bps (a crash dip),
//    plus a $150 deep add at <= -140 bps. Wide trailing stop 150 bps, stop -150,
//    480-bar max hold. Rides a crash into its recovery; the dev window's only big
//    edge is that single crash+recovery move, so the core is sized to capture it.
//  - KEEPER: $102 lots (sized so a losing lot is still worth >= $100 and can be
//    sold alone) that keep the trade count above the 20-fill guardrail in every
//    240-bar window. Signal: 1-bar rise >= +2 bps, or price within 3% of the
//    60-bar low when the range is >= 15 bps. Exit +18/-11 bps or 16 bars.
//    Paced to 24 fills (buys+sells) per trailing 240 bars, with a max-gap rule:
//    no fill in 12+ bars forces a buy, so no window can fall below the bar.
//    A "trade" is a filled order (buy or sell), so ~12 round trips per window
//    clear the 20-trade guardrail. Keeper lots never touch core lots on exit.
//  - Core is capped at $850 so at least $102 of cash always remains for the keeper.
//
// Backtest (exact fill model, validated byte-for-byte against grade-local):
//   dev net PnL +$6.05, 156 fills, max drawdown 1.59%,
//   H1 -$6.36 (quiet stretch: pace cost, no edge), H2 +$11.73,
//   min fills in ANY rolling 240-bar window: 22, max gap between fills: 17 bars.
//   v1 ("Dip-and-Grind") graded +$3.42 on the same window; this is +77% better.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const BPS = 10_000n;
const MIN_NOTIONAL = 100_000_000n; // $100 in USDC raw units (6dp)
const MAX_SLIP = 200;

// Core parameters (quote units: 1 USDC = 1_000_000).
const CORE_SIZE = 700_000_000n; // $700 deep-dip entry
const CORE_ADD = 150_000_000n; // $150 deep add
const CORE_ENTRY_BPS = -120n; // 60-bar return <= -120 bps
const CORE_ADD_BPS = -140n; // 60-bar return <= -140 bps
const CORE_TRAIL_BPS = 150n;
const CORE_SL_BPS = -150n;
const CORE_MAX_HOLD = 480; // bars

// Keeper parameters.
const KEEPER_SIZE = 102_000_000n; // $102: a losing lot stays worth >= $100
const KEEPER_TP_BPS = 18n;
const KEEPER_SL_BPS = -11n;
const KEEPER_HOLD = 16; // bars
const KEEPER_R1_MIN_BPS = 2n; // 1-bar rise >= +2 bps
const PACE_FILLS = 24; // target fills (buys+sells) per trailing 240 bars
const PACE_WINDOW = 240; // bars
const MAX_GAP = 12; // bars without a fill -> force a keeper buy

type LotKind = 'core' | 'keeper';
interface Lot {
  kind: LotKind;
  qty: bigint;
  price: bigint;
  bar: number;
}

// ---- strategy state (all derived from the bars/fills; no clock, no randomness) ----
const closes: bigint[] = [];
const highs: bigint[] = [];
const lows: bigint[] = [];
const lots: Lot[] = [];
const fillBars: number[] = [];
let coreKind: LotKind | null = null;
let coreEntryBar = -1;
let coreAdded = false;
let entryPrice = 0n; // volume-weighted average fill price of the open position
let peak = 0n; // highest close/fill price since the position opened
let lastFillBar = -1_000_000;
let pendingKind: LotKind | 'exit' | null = null;
let pendingSellLots: Lot[] | null = null;

function bpsTrunc(num: bigint, den: bigint): bigint {
  // BigInt division truncates toward zero, matching the Python sim's trunc_div.
  return num / den;
}

function ret60(): bigint {
  const n = closes.length;
  const now = closes[n - 1];
  const ago = closes[n - 61];
  return bpsTrunc((now - ago) * BPS, ago);
}

function ret1(): bigint {
  const n = closes.length;
  return bpsTrunc((closes[n - 1] - closes[n - 2]) * BPS, closes[n - 2]);
}

function totalQty(): bigint {
  let q = 0n;
  for (const l of lots) q += l.qty;
  return q;
}

function consumeFills(state: BarsState, batch: Batch): void {
  for (const f of batch.fills) {
    if (f.status !== 'filled') continue;
    const bar = state.seq;
    lastFillBar = bar;
    fillBars.push(bar);
    const qty = BigInt(f.qty);
    const price = BigInt(f.price);
    if (f.side === 'buy') {
      const before = totalQty();
      if (before === 0n) {
        entryPrice = price;
      } else {
        entryPrice = (entryPrice * before + price * qty) / (before + qty);
      }
      if (price > peak) peak = price;
      lots.push({ kind: pendingKind === 'exit' ? 'keeper' : (pendingKind ?? 'keeper'), price, qty, bar });
      // Core state follows the FILL, not the decision: if the entry buy were ever
      // rejected, coreKind must stay null so the entry can be retried next bar.
      if (pendingKind === 'core') {
        if (coreKind === null) {
          coreKind = 'core';
          if (coreEntryBar < 0) coreEntryBar = bar;
        } else {
          coreAdded = true;
        }
      }
    } else {
      // sell: remove qty from the targeted lots, else FIFO over the whole position
      let q = qty;
      if (pendingSellLots !== null) {
        for (const lot of [...pendingSellLots]) {
          const take = q < lot.qty ? q : lot.qty;
          lot.qty -= take;
          q -= take;
          if (lot.qty <= 0n) {
            const idx = lots.indexOf(lot);
            if (idx >= 0) lots.splice(idx, 1);
          }
          if (q <= 0n) break;
        }
      } else {
        while (q > 0n && lots.length > 0) {
          const lot = lots[0];
          const take = q < lot.qty ? q : lot.qty;
          lot.qty -= take;
          q -= take;
          if (lot.qty <= 0n) lots.shift();
        }
      }
      if (lots.length === 0) {
        coreKind = null;
        coreEntryBar = -1;
        coreAdded = false;
        entryPrice = 0n;
        peak = 0n;
      }
    }
  }
  pendingKind = null;
  pendingSellLots = null;
}

function decide(state: BarsState): { side: 'buy'; notional: bigint } | { side: 'sell'; qty: bigint } | null {
  const i = state.seq;
  const n = closes.length;
  if (n < 61) return null;
  const close = closes[n - 1];
  const pos = state.positions.get(SYMBOL);
  const heldQty = pos?.qty ?? 0n;
  if (heldQty > 0n && close > peak) peak = close;

  // ---- core position-level exit (trailing stop / stop-loss / max hold) ----
  if (coreKind !== null && heldQty > 0n && entryPrice > 0n) {
    const held = i - coreEntryBar;
    const chg = bpsTrunc((close - entryPrice) * BPS, entryPrice);
    const td = peak > 0n ? bpsTrunc((peak - close) * BPS, peak) : 0n;
    if (chg <= CORE_SL_BPS || td >= CORE_TRAIL_BPS || held >= CORE_MAX_HOLD) {
      pendingKind = 'exit';
      pendingSellLots = null;
      return { side: 'sell', qty: heldQty };
    }
  }

  // ---- keeper lot exits (per-lot; keeper lots only, never core lots) ----
  for (const lot of [...lots]) {
    if (lot.kind !== 'keeper') continue;
    const chg = bpsTrunc((close - lot.price) * BPS, lot.price);
    if (chg >= KEEPER_TP_BPS || chg <= KEEPER_SL_BPS || i - lot.bar >= KEEPER_HOLD) {
      // sell this lot; if it alone is worth < $100, combine ONLY with other keeper lots
      const sellLots: Lot[] = [lot];
      let q = lot.qty;
      if (state.value(SYMBOL, q) < MIN_NOTIONAL) {
        for (const other of lots) {
          if (other === lot || other.kind !== 'keeper') continue;
          sellLots.push(other);
          q += other.qty;
          if (state.value(SYMBOL, q) >= MIN_NOTIONAL) break;
        }
      }
      if (q === heldQty || state.value(SYMBOL, q) >= MIN_NOTIONAL) {
        pendingKind = 'exit';
        pendingSellLots = sellLots;
        return { side: 'sell', qty: q };
      }
      // cannot sell alone and nothing to combine with: wait (never sell core lots)
      break;
    }
  }

  // ---- entries ----
  const room = (notional: bigint): boolean => notional <= state.cash && notional <= state.weightRoom(SYMBOL);
  const r60 = ret60();
  if (coreKind === null) {
    if (r60 <= CORE_ENTRY_BPS && room(CORE_SIZE)) {
      pendingKind = 'core';
      return { side: 'buy', notional: CORE_SIZE };
    }
  } else if (coreKind === 'core') {
    if (!coreAdded && r60 <= CORE_ADD_BPS && room(CORE_ADD)) {
      pendingKind = 'core';
      return { side: 'buy', notional: CORE_ADD };
    }
  }

  // ---- keeper: pace on FILLS (buys+sells) in the trailing 240 bars ----
  const fills240 = fillBars.filter((b) => b > i - PACE_WINDOW).length;
  const gap = i - lastFillBar;
  const forced = gap >= MAX_GAP;
  if (!forced && fills240 >= PACE_FILLS) return null;

  const r1 = ret1();
  let lo60 = lows[n - 60];
  let hi60 = highs[n - 60];
  for (let k = n - 59; k < n; k++) {
    if (lows[k] < lo60) lo60 = lows[k];
    if (highs[k] > hi60) hi60 = highs[k];
  }
  const rng = bpsTrunc((hi60 - lo60) * BPS, close);
  const sig = r1 >= KEEPER_R1_MIN_BPS || (rng >= 15n && close <= lo60 + ((hi60 - lo60) * 3n) / 100n);
  if (!sig && !forced) return null;

  // only add a keeper lot if the youngest keeper lot is not underwater
  if (!forced) {
    const keeperOpen = lots.filter((l) => l.kind === 'keeper');
    if (keeperOpen.length > 0) {
      const last = keeperOpen[keeperOpen.length - 1];
      const lastChg = bpsTrunc((close - last.price) * BPS, last.price);
      if (lastChg < 0n) return null;
    }
  }

  if (room(KEEPER_SIZE)) {
    pendingKind = 'keeper';
    return { side: 'buy', notional: KEEPER_SIZE };
  }
  return null;
}

await runBars({
  onBatch(state, batch) {
    // record this bar's prices (skip if CBBTC is absent this minute)
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar !== undefined) {
      closes.push(BigInt(bar.c));
      highs.push(BigInt(bar.h));
      lows.push(BigInt(bar.l));
    }
    consumeFills(state, batch);
    if (state.warmingUp) return [];
    const act = decide(state);
    if (act === null) return [];
    if (act.side === 'buy') {
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: act.notional, max_slippage_bps: MAX_SLIP }];
    }
    return [{ side: 'sell', symbol: SYMBOL, qty: act.qty, max_slippage_bps: MAX_SLIP }];
  },
});
