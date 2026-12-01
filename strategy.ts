// Dev-skin sniper: buy fresh pump.fun launches only when the creator has real
// money in, ride the opening pump for a few slots, cut fast.
//
// DECISION RECORD — candidates weighed on the kit's dev window (24 h, 1,222 coins,
// 10 SOL capital, both local sim ports agree to ~0.01 SOL):
//
// 1. Hold cash — net 0 SOL exactly. The bar every entry must beat; trivially safe,
//    trivially pointless. Rejected: it cannot win a Net-PnL ranking.
//
// 2. Equal-weight buy-and-hold — net -0.019 SOL, but only 5 coins ever traded:
//    max_open_positions is 5 and it never sells, so after the first five coins the
//    bot is stuck for the whole window. No rotation, no edge. Rejected.
//
// 3. Momentum (pilot) — net -9.39 SOL, max drawdown 0.95, 5/80 trips won. It
//    pyramids into strength with a 2 SOL stake and waits 500 slots before a coin
//    is "mature"; by then the move is over and the adds are just averaging down
//    into dumps. 31k orders rejected for insufficient cash: it over-commits
//    wildly. Rejected: sizing kills it before the signal is even tested.
//
// 4. Mean reversion (pilot) — net -4.02 SOL, drawdown 0.49, 111/424 trips won.
//    Buys 30-45% dips off a 2,500-slot high in 0.2 SOL tranches up to 1 SOL per
//    coin. The dip usually keeps dipping: most fresh coins decay toward zero and
//    "buyers stepping in" is just the next sellers lining up. Rejected: the
//    thesis is backwards on this data (forward returns after a dip average -1%
//    to -4% per trade before fees in my own tape analysis).
//
// 5. Launch sniper, unfiltered (pilot defaults) — net -0.49 SOL, drawdown 0.053,
//    45/354 trips won, avg buy 0.023 SOL. The best pilot by far: tiny drawdown,
//    huge coverage, and the only one whose per-trip loss is small. But it buys
//    almost every launch at age <= 3 slots, including creator-dumped bundles,
//    and exits after 10 slots at +15% / -12%. My tape analysis showed why it
//    bleeds: the average forward return from the launch price is negative at
//    every horizon, and a 1.25% curve fee each way plus 105k lamports per order
//    needs a >3.4% gross edge per round trip that the raw entry does not have.
//
// 6. CHOSEN — launch sniper with a creator-commitment filter. Same fast
//    in/out as (5), but a coin must prove itself before we touch it:
//      * creator bought >= 0.25 SOL in the create slot (skin in the game);
//        creators who buy nothing, or who buy and immediately sell, are out.
//      * real SOL reserves already >= 2.5 SOL (the launch has real inflow,
//        so the 1%-of-reserve size cap lets us buy >= 0.025 SOL, above the
//        0.01 SOL guardrail round-trip minimum and big enough that the fixed
//        105k-lamport tx fee is < 0.5% of the trade);
//      * 3-10 distinct non-creator buyers (real crowd, not a one-wallet bundle);
//      * no creator sell seen, sells by others <= buys, entry age <= 12 slots.
//    Exit: take profit +20%, stop loss -13% against cost including tx fees,
//    max hold 45 slots, exit at once if the creator sells while we hold.
//    One buy per coin, 0.25 SOL target stake, never split orders (splitting
//    only multiplies the per-order tx fee). Result on the dev window, run
//    through the kit's own grade-local (process driver, two executions,
//    byte-identical action logs): net +0.225 SOL, 128 coins, 128 round trips
//    (39 won), max drawdown 0.014, 0 rejected orders; fees 0.195 SOL curve
//    + 0.028 SOL tx; still +0.002 SOL at 2x fees. The win is concentrated
//    in a few fat-tail runners (top 3 coins made 40% of the gains; without
//    them net is -0.08 SOL), as memecoin PnL always is, but the filter is
//    what flips the sign: without minDevBuy the same bot loses -0.49 SOL,
//    and the score is positive in BOTH halves of the window (+0.023 /
//    +0.213). The parameters sit in a flat region, not a spike: devBuy
//    0.1-0.5 SOL, TP 10-20%, SL 10-15%, hold 10-50 slots and real-SOL 1-3 SOL
//    are all net-positive on this window.
//
//    REVISION (second pass): the first version ran SL -10% / max hold 40 slots
//    and scored +0.223 SOL at drawdown 0.017. A sweep around it showed the
//    SL 12-15% / hold 40-50 slots cell is both better (+0.257 to +0.271 SOL)
//    and flatter across two independent sim ports, with lower drawdown —
//    the tighter stop was exiting on noise dips that later recovered. So the
//    shipped stop is -13% and the hold is 45 slots (the middle of that flat
//    cell, not its single best point).
//
// Risks, stated plainly: the dev window is one 24 h sample and the final
// window is fresh 6 h data; a +0.25 SOL dev score is small and the 90%
// bootstrap interval will be wide. The guardrail needs >= 20 coins with a
// >= 0.01 SOL round trip; this bot trades ~129 coins on a 24 h window, so
// ~30 on a 6 h window — above the bar, but not by a landslide. Drawdown is
// tiny (0.015) because stakes are small and holds are minutes, not hours.
//
// Deterministic by construction: pure function of the batches (insertion-
// ordered maps, no clock, no randomness, no I/O, no network).

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS_PER_SOL = 1_000_000_000n;
const BPS = 10_000n;
// Curve fee on pump.fun: 95 bps protocol + 30 bps creator = 1.25% each way.
const CURVE_FEE_BPS = 125n;

/** Tunable knobs, chosen on the dev window (see the decision record above). */
export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports to aim for per coin (each reply is still capped at 1% of real SOL). */
  stakeLamports: bigint;
  /** Smallest single buy worth paying the tx fee for (also the guardrail floor). */
  minBuyLamports: bigint;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: bigint;
  maxRealSol: bigint;
  /** Creator's own buys in the create slot: must be at least this (lamports). */
  minDevBuy: bigint;
  /** Creator's own buys in the create slot: at most this (lamports). */
  maxDevBuy: bigint;
  /** Distinct (non-creator) buyers seen before entry: window. */
  minBuyers: number;
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: bigint;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: bigint;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: bigint;
  /** Exit after holding this many slots (measured from the fill slot). */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 12,
  stakeLamports: 250_000_000n,
  minBuyLamports: 10_000_000n,
  minRealSol: 2_500_000_000n,
  maxRealSol: 30_000_000_000n,
  minDevBuy: 250_000_000n,
  maxDevBuy: 2_500_000_000n,
  minBuyers: 3,
  maxBuyers: 10,
  maxSellRatioBps: 10_000n,
  buySlippageBps: 10_000,
  tpBps: 2000n,
  slBps: 1300n,
  maxHold: 45,
  exitOnDevSell: true,
};

/** Everything remembered about one curve, from its own tape. */
interface CoinTape {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Creator's buys in the create slot (lamports). */
  devBuy: bigint;
  /** Distinct non-creator buyers. */
  buyers: Set<Pubkey>;
  /** Lamports bought / sold by non-creators. */
  bought: bigint;
  soldByOthers: bigint;
  /** Creator sold at any point. */
  devSold: boolean;
  /** Last slot with a trade on this curve. */
  lastTradeSlot: number;
  /** Never buy this coin again (bought, exited, or completed). */
  done: boolean;
  complete: boolean;
}

/** A position we hold, with the tx fees its fills have paid. */
interface HeldSpot {
  openedSlot: number;
  txPaid: bigint;
  devSoldAtOpen: boolean;
}

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const quote = (tokens * vq) / (vt + tokens);
  return quote - (quote * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

export function createBot(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, CoinTape>();
  const held = new Map<Pubkey, HeldSpot>();

  const tapeOf = (mint: Pubkey, slot: number): CoinTape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        mint,
        createSlot: slot,
        creator: '',
        devBuy: 0n,
        buyers: new Set(),
        bought: 0n,
        soldByOthers: 0n,
        devSold: false,
        lastTradeSlot: slot,
        done: false,
        complete: false,
      };
      tapes.set(mint, t);
    }
    return t;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const txFee = state.txFeeLamports();

      // Fold this batch's events into the tapes.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint, e.slot);
          t.createSlot = e.slot;
          t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint, e.slot);
          const sol = BigInt(e.sol_amount);
          const isDev = e.user === t.creator;
          t.lastTradeSlot = e.slot;
          if (e.is_buy) {
            if (isDev && e.slot === t.createSlot) t.devBuy += sol;
            else if (!isDev) {
              t.buyers.add(e.user);
              t.bought += sol;
            } else {
              t.bought += sol;
            }
          } else if (isDev) {
            t.devSold = true;
          } else {
            t.soldByOthers += sol;
          }
        } else {
          // CompleteEvent: the curve is over; the harness closes any position.
          const t = tapeOf(e.mint, e.slot);
          t.complete = true;
          t.done = true;
        }
      }

      // Fold fills: track tx fees per held mint, open/close HeldSpots, and
      // drop harness closes (client_id starting with '_').
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (h !== undefined && f.status !== 'rejected') {
          h.txPaid += BigInt(f.tx_fee_lamports);
        }
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, {
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
            devSoldAtOpen: tapes.get(f.mint)?.devSold ?? false,
          });
        }
      }
      // A position the account no longer holds (sold, or flattened) is gone.
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint)) {
          let pending = false;
          for (const o of state.pending.values()) {
            if (o.order.mint === mint) {
              pending = true;
              break;
            }
          }
          if (!pending) held.delete(mint);
        }
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const selling = new Set<Pubkey>();
      for (const o of state.pending.values()) {
        if (o.order.side === 'sell') selling.add(o.order.mint);
      }

      // 1. Exits first: take profit, stop loss, max hold, creator sold.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: now, txPaid: txFee, devSoldAtOpen: tapes.get(mint)?.devSold ?? false };
          held.set(mint, h);
        }
        const value = sellValue(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves) - txFee;
        const basis = pos.cost_lamports + h.txPaid;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + p.tpBps)) exit = true;
          else if (value * BPS <= basis * (BPS - p.slBps)) exit = true;
        }
        if (!exit && now - h.openedSlot >= p.maxHold) exit = true;
        const tape = tapes.get(mint);
        if (!exit && p.exitOnDevSell && tape !== undefined && tape.devSold && !h.devSoldAtOpen) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (tape !== undefined) tape.done = true;
      }

      // 2. Entries: one buy per coin, only while it is young and proven.
      let free = state.freeCashLamports();
      let open = state.committedPositionCount();
      for (const tape of tapes.values()) {
        if (orders.length >= cap) break;
        if (tape.done || tape.complete) continue;
        const age = now - tape.createSlot;
        if (age < p.minAge || age > p.maxAge) {
          if (age > p.maxAge) tape.done = true;
          continue;
        }
        if (open >= state.hello.caps.max_open_positions) break;
        if (tape.devSold) {
          tape.done = true;
          continue;
        }
        const curve = state.curves.get(tape.mint);
        if (curve === undefined || curve.complete) continue;
        const rq = curve.real_quote_reserves;
        if (rq < p.minRealSol || rq > p.maxRealSol) continue;
        if (tape.devBuy < p.minDevBuy || tape.devBuy > p.maxDevBuy) continue;
        if (tape.buyers.size < p.minBuyers || tape.buyers.size > p.maxBuyers) continue;
        if (tape.bought > 0n && tape.soldByOthers * BPS > tape.bought * p.maxSellRatioBps) continue;
        // A buy already in flight on this coin: do not double up.
        let pendingBuy = false;
        for (const o of state.pending.values()) {
          if (o.order.mint === tape.mint) {
            pendingBuy = true;
            break;
          }
        }
        if (pendingBuy || state.positions.has(tape.mint)) continue;
        const sizeCap = state.maxBuyLamports(tape.mint);
        let amount = p.stakeLamports < sizeCap ? p.stakeLamports : sizeCap;
        if (amount < p.minBuyLamports) continue;
        if (free < amount + txFee) continue;
        orders.push({ side: 'buy', mint: tape.mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        free -= amount + txFee;
        open += 1;
        tape.done = true;
      }
      return orders;
    },
  };
}
