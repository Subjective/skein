// Wheel and hover reports to a program that asked for the mouse (Claude Code's fullscreen mode, Codex), paced
// by its redraws. Every scroll step makes the program redraw, and over ssh each step also waits a round trip,
// so a trackpad flick sent in full piles up: the view keeps scrolling for seconds after the fingers stop, and a
// pile-up of more than the program reads at once can cut a report in half, which it then types as text.
// So only a few steps are in flight at a time: the next goes when the program has drawn (it read the last ones),
// or after a quiet spell (it had nothing to redraw, e.g. already at the top). Steps beyond a short queue are
// dropped, and only the latest hover position is kept. Clicks and drags are never held.

export const IN_FLIGHT = 3; // wheel/hover reports sent before the program draws again
export const QUIET_MS = 250; // no output this long: send the next anyway
export const MAX_WAITING = 2; // wheel steps that may wait; more are dropped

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
  later: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
  cancel: (t: unknown) => void = t => clearTimeout(t as ReturnType<typeof setTimeout>),
): MouseGate {
  let sent = 0, timer: unknown = null;
  let wheel: { b: number; r: string }[] = [], hover: string | null = null;

  const pump = () => {
    let out = '';
    while (wheel.length && sent < IN_FLIGHT) { out += wheel.shift()!.r; sent++; }
    if (!wheel.length && hover && sent < IN_FLIGHT) { out += hover; hover = null; sent++; }
    if (out) send(out);
    if ((wheel.length || hover) && timer === null) timer = later(() => { timer = null; sent = 0; pump(); }, QUIET_MS);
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
          if (wheel.length < MAX_WAITING + Math.max(0, IN_FLIGHT - sent)) wheel.push({ b, r });
        } else if (b & 32 && (b & 3) === 3) hover = r; // motion with no button: only the latest place matters
        else send(r); // press, release, drag
      }
      pump();
      return true;
    },
    output() {
      sent = 0;
      if (timer !== null) { cancel(timer); timer = null; }
      pump();
    },
    dispose() { if (timer !== null) cancel(timer); timer = null; },
  };
}
