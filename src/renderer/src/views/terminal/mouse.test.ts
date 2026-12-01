import { describe, expect, it } from 'vitest';
import { IN_FLIGHT, MAX_WAITING, QUIET_MS, mouseGate } from './mouse';

const up = (row = 10) => `\x1b[<64;20;${row}M`;
const down = (row = 10) => `\x1b[<65;20;${row}M`;
const count = (sent: string[]) => sent.join('').split('\x1b').length - 1;

function rig() {
  let t = 0; const timers: { at: number; fn: () => void }[] = []; const sent: string[] = [];
  const gate = mouseGate(d => sent.push(d), (fn, ms) => { const x = { at: t + ms, fn }; timers.push(x); return x; },
    x => { const i = timers.indexOf(x as never); if (i >= 0) timers.splice(i, 1); });
  const advance = (ms: number) => {
    const end = t + ms;
    for (let x; (x = timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0]);) { timers.splice(timers.indexOf(x), 1); t = x.at; x.fn(); }
    t = end;
  };
  return { gate, sent, advance };
}

describe('mouse reports to the program', () => {
  it('sends a wheel step at once', () => {
    const { gate, sent } = rig();
    expect(gate.input(up())).toBe(true);
    expect(sent).toEqual([up()]);
  });

  it('leaves keys and other input to the caller', () => {
    const { gate, sent } = rig();
    expect(gate.input('a')).toBe(false);
    expect(gate.input('\x1b[A')).toBe(false);
    expect(gate.input(up() + 'x')).toBe(false);
    expect(sent).toEqual([]);
  });

  it('a flick to a slow program sends only a few steps, so scrolling stops when the fingers do', () => {
    const { gate, sent, advance } = rig();
    for (let i = 0; i < 120; i++) { gate.input(up(i % 30 + 1)); advance(8); } // a second of trackpad flick, no redraw
    const during = count(sent);
    expect(during).toBeLessThanOrEqual(IN_FLIGHT * (1 + Math.floor(960 / QUIET_MS))); // not 120
    gate.output(); advance(5000); // the program catches up: only the short queue follows
    expect(count(sent) - during).toBeLessThanOrEqual(MAX_WAITING + IN_FLIGHT);
  });

  it('keeps pace with a program that draws after each step', () => {
    const { gate, sent } = rig();
    for (let i = 0; i < 200; i++) { gate.input(down()); gate.output(); }
    expect(count(sent)).toBe(200);
  });

  it('sends the next step after a quiet spell when the program has nothing to redraw', () => {
    const { gate, sent, advance } = rig();
    for (let i = 0; i < IN_FLIGHT + 1; i++) gate.input(up());
    expect(count(sent)).toBe(IN_FLIGHT);
    advance(QUIET_MS);
    expect(count(sent)).toBe(IN_FLIGHT + 1);
  });

  it('turning the wheel the other way drops the waiting steps', () => {
    const { gate, sent } = rig();
    for (let i = 0; i < IN_FLIGHT + MAX_WAITING; i++) gate.input(up());
    gate.input(down());
    gate.output();
    expect(sent.join('').slice(-down().length)).toBe(down());
    expect(count(sent)).toBe(IN_FLIGHT + 1);
  });

  it('sends only the latest hover place, and clicks at once', () => {
    const { gate, sent } = rig();
    for (let i = 0; i < IN_FLIGHT; i++) gate.input(up());
    sent.length = 0;
    gate.input('\x1b[<35;5;5M'); gate.input('\x1b[<35;6;5M');
    gate.input('\x1b[<0;6;5M'); gate.input('\x1b[<0;6;5m');
    expect(sent).toEqual(['\x1b[<0;6;5M', '\x1b[<0;6;5m']);
    gate.output();
    expect(sent.at(-1)).toBe('\x1b[<35;6;5M');
  });
});
