// Bring your own ticks: ways for a host to decide when time moves.
//
// The runtime never advances by itself: `rt.step()` runs one tick, and that is the
// whole of its notion of time. *When* to call it is the host's decision, because only
// the host knows what an instant means for it: a frame of a game, a keystroke, a
// request, a second of wall-clock time, a scene of a story. These drivers are the
// common answers. Each is a few lines over the public API, so a host with other needs
// (a game loop, a test that steps by hand) can write its own.
//
//   manual     the host calls step() (or run()) itself: scripted scenes, tests
//   onInput    a tick when input arrives: everything sent in the same turn of the
//              event loop lands in one tick, then the ticks it causes run until quiet
//   every      a tick every N milliseconds, like a game or a simulation clock

import type { Runtime, TickRecord } from "../semantics/runtime.ts";
import type { Value } from "../semantics/values.ts";
import { fromJS } from "../semantics/values.ts";

export interface Driver {
  /** Queue a message for an actor (`"@cart"`); values may be plain JS (see fromJS). */
  send(to: string, message: string, args?: unknown[]): void;
  /** Stop: no more ticks from this driver. Messages already queued stay queued. */
  stop(): void;
}

export interface OnInputOptions {
  /** How to run the tick later. Default: queueMicrotask, so sends in one turn of the event loop share a tick. */
  schedule?: (run: () => void) => void;
  /** Keep ticking while messages are in flight, so one input's consequences all happen before the host hears back. Default true. */
  settle?: boolean;
  /** At most this many ticks per input when settling, in case messages loop forever. Default 100. */
  maxTicks?: number;
  /** Called after each burst of ticks with the ticks it ran. */
  onSettled?: (ticks: TickRecord[]) => void;
}

const toValues = (args: unknown[]) => args.map((a) => fromJS(a) as Value);

/**
 * Event-driven time: a tick happens because input arrived. Inputs sent together are
 * one tick (as a UI framework batches the updates of one event); with `settle`, the
 * messages that tick sends are delivered in further ticks until nothing is in flight,
 * as a synchronous language's reaction runs to completion before the next input.
 */
export function onInput(rt: Runtime, opts: OnInputOptions = {}): Driver & { flush(): TickRecord[] } {
  const schedule = opts.schedule ?? queueMicrotask;
  const settle = opts.settle ?? true;
  const max = opts.maxTicks ?? 100;
  let scheduled = false, stopped = false;
  const flush = (): TickRecord[] => {
    scheduled = false;
    if (stopped || !rt.pending.length) return [];
    const ran = [rt.step()];
    while (settle && rt.pending.length && ran.length < max) ran.push(rt.step());
    if (settle && rt.pending.length) {
      ran[ran.length - 1].errors.push({ message: `Stopped after ${max} ticks for one input: messages are still flowing. Is there a message loop?`, from: "host" });
    }
    opts.onSettled?.(ran);
    return ran;
  };
  if (rt.tick < 0) rt.init();
  return {
    send(to, message, args = []) {
      if (stopped) return;
      rt.send(to, message, toValues(args));
      if (!scheduled) { scheduled = true; schedule(flush); }
    },
    flush,
    stop() { stopped = true; },
  };
}

export interface EveryOptions {
  /** Timer functions; default the global ones. Tests pass fakes. */
  timers?: { setInterval: (f: () => void, ms: number) => unknown; clearInterval: (h: unknown) => void };
  /** Tick even when nothing is queued or scheduled (time passes, and `now` moves). Default false. */
  idleTicks?: boolean;
  onTick?: (rec: TickRecord) => void;
}

/** Clock-driven time: a tick every `ms` milliseconds. Messages sent between ticks wait for the next one. */
export function every(rt: Runtime, ms: number, opts: EveryOptions = {}): Driver {
  const timers = opts.timers ?? { setInterval: (f, t) => setInterval(f, t), clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>) };
  if (rt.tick < 0) rt.init();
  const handle = timers.setInterval(() => {
    if (rt.stopped !== undefined || (!opts.idleTicks && rt.idle)) return;
    const rec = rt.step(); // not inside `onTick?.(...)`, which would skip the step when there's no onTick
    opts.onTick?.(rec);
  }, ms);
  return {
    send(to, message, args = []) { rt.send(to, message, toValues(args)); },
    stop() { timers.clearInterval(handle); },
  };
}

/** The host steps by hand; this only converts arguments. */
export function manual(rt: Runtime): Driver & { step(): TickRecord } {
  if (rt.tick < 0) rt.init();
  return {
    send(to, message, args = []) { rt.send(to, message, toValues(args)); },
    step: () => rt.step(),
    stop() {},
  };
}
