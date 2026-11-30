// Mouse reports to a full-screen program, paced so they cannot turn into typed text.
// Codex (crossterm) reads its input 1 KB at a time, and a report cut right after its ESC is read as the Escape
// key followed by the characters "[<65;20;10M", which land in the composer. A cut only happens when more than
// 1 KB of input waits unread: scrolling or moving the mouse while the program, ssh or Skein's main process is
// briefly busy. So wheel and hover reports keep to a small budget, refilled whenever the program draws (it has
// read them) and slowly while it is silent; what does not fit waits, coalesced, for the next refill.
// Clicks and drags are never held.

export const BUDGET = 384; // bytes of wheel and hover reports in flight before the program draws again
export const RATE = 256; // bytes per second the budget refills while the program is silent
export const MAX_WHEEL = 8; // wheel steps that may wait; more are dropped

const REPORT = /\x1b\[<(\d+);\d+;\d+[Mm]/y;

export interface MouseGate {
  /** Handle what xterm wants to send; false when it is not only mouse reports (the caller sends it). */
  input(data: string): boolean;
  /** The program wrote output. */
  output(): void;
  dispose(): void;
}

export function mouseGate(
  send: (data: string) => void,
  now: () => number = () => performance.now(),
  later: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
  cancel: (t: unknown) => void = t => clearTimeout(t as ReturnType<typeof setTimeout>),
): MouseGate {
  let tokens = BUDGET, at = now(), timer: unknown = null;
  let wheel: { b: number; r: string }[] = [], hover: string | null = null;

  const pump = () => {
    const t = now();
    tokens = Math.min(BUDGET, tokens + (t - at) * RATE / 1000); at = t;
    let out = '';
    while (wheel.length && wheel[0].r.length <= tokens) { const { r } = wheel.shift()!; tokens -= r.length; out += r; }
    if (!wheel.length && hover && hover.length <= tokens) { tokens -= hover.length; out += hover; hover = null; }
    if (out) send(out);
    const next = wheel[0]?.r ?? hover;
    if (next && timer === null) timer = later(() => { timer = null; pump(); }, Math.max(8, (next.length - tokens) * 1000 / RATE));
  };

  return {
    input(data) {
      const reports: [number, string][] = [];
      REPORT.lastIndex = 0;
      for (let m; REPORT.lastIndex < data.length && (m = REPORT.exec(data));) reports.push([+m[1], m[0]]);
      if (!reports.length || REPORT.lastIndex !== data.length) return false;
      for (const [b, r] of reports) {
        if (b & 64 && !(b & 128)) { // wheel: a step the other way cancels the waiting ones
          if (wheel.length && (wheel[wheel.length - 1].b & 3) !== (b & 3)) wheel = [];
          if (wheel.length < MAX_WHEEL) wheel.push({ b, r });
        } else if (b & 32 && (b & 3) === 3) hover = r; // motion with no button: only the latest place matters
        else { tokens -= r.length; send(r); } // press, release, drag
      }
      pump();
      return true;
    },
    output() {
      tokens = BUDGET; at = now();
      if (wheel.length || hover) pump();
    },
    dispose() { if (timer !== null) cancel(timer); timer = null; },
  };
}
