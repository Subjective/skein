import { describe, expect, it } from 'vitest';
import { BUDGET, MAX_WHEEL, RATE, mouseGate } from './mouse';

const up = (col = 20, row = 10) => `\x1b[<64;${col};${row}M`;
const down = (col = 20, row = 10) => `\x1b[<65;${col};${row}M`;

function rig() {
  let t = 0; const timers: { at: number; fn: () => void }[] = []; const sent: string[] = [];
  const gate = mouseGate(d => sent.push(d), () => t, (fn, ms) => { const x = { at: t + ms, fn }; timers.push(x); return x; },
    x => { const i = timers.indexOf(x as never); if (i >= 0) timers.splice(i, 1); });
  const advance = (ms: number) => {
    const end = t + ms;
    for (let x; (x = timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0]);) { timers.splice(timers.indexOf(x), 1); t = x.at; x.fn(); }
    t = end;
  };
  const bytes = () => sent.join('').length;
  return { gate, sent, advance, bytes };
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

  it('never has more than the budget in flight while the program is silent, so no burst reaches 1 KB', () => {
    const { gate, bytes, advance } = rig();
    for (let i = 0; i < 300; i++) { gate.input(up(20, 10 + (i % 90))); advance(4); } // a fast trackpad flick
    // 1.2 s of silence: the budget plus what refilled meanwhile, never a backlog of 1 KB
    expect(bytes()).toBeLessThanOrEqual(BUDGET + RATE * 1.2);
    expect(bytes()).toBeLessThan(1024);
  });

  it('refills when the program draws, so scrolling stays live', () => {
    const { gate, sent, advance } = rig();
    for (let i = 0; i < 200; i++) { gate.input(down()); advance(8); if (i % 4 === 3) gate.output(); }
    const n = sent.join('').split('\x1b').length - 1;
    expect(n).toBe(200);
  });

  it('keeps a few waiting steps, drops the rest, and cancels them when the direction turns', () => {
    const { gate, sent, advance } = rig();
    const fill = Math.floor(BUDGET / up().length);
    for (let i = 0; i < fill + 20; i++) gate.input(up());
    const before = sent.join('').split('\x1b').length - 1;
    expect(before).toBe(fill);
    gate.input(down()); // turned: the waiting ups go
    gate.output();
    expect(sent.at(-1)).toBe(down());
    // with no turn, at most MAX_WHEEL wait
    for (let i = 0; i < fill + 20; i++) gate.input(down());
    const mid = sent.join('').split('\x1b').length - 1;
    gate.output(); advance(5000);
    expect(sent.join('').split('\x1b').length - 1 - mid).toBe(MAX_WHEEL);
  });

  it('sends only the latest hover place, and clicks at once', () => {
    const { gate, sent } = rig();
    const fill = Math.floor(BUDGET / up().length);
    for (let i = 0; i < fill; i++) gate.input(up());
    sent.length = 0;
    gate.input('\x1b[<35;5;5M'); gate.input('\x1b[<35;6;5M');
    gate.input('\x1b[<0;6;5M'); gate.input('\x1b[<0;6;5m');
    expect(sent).toEqual(['\x1b[<0;6;5M', '\x1b[<0;6;5m']);
    gate.output();
    expect(sent.at(-1)).toBe('\x1b[<35;6;5M');
  });
});
