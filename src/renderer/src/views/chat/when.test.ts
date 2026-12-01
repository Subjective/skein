import { describe, expect, it } from 'vitest';
import { replyAgo } from './when';

const now = new Date(2026, 11, 1, 15, 0).getTime(), min = 60_000;

describe('replyAgo', () => {
  it('reads as time ago while recent', () => {
    expect(replyAgo(now, now)).toBe('just now');
    expect(replyAgo(now - 30_000, now)).toBe('just now');
    expect(replyAgo(now - 5 * min, now)).toBe('5m ago');
    expect(replyAgo(now - 59 * min, now)).toBe('59m ago');
    expect(replyAgo(now - 60 * min, now)).toBe('1h ago');
    expect(replyAgo(now - 23 * 60 * min, now)).toBe('23h ago');
    expect(replyAgo(now - 3 * 1440 * min, now)).toBe('3d ago');
  });
  it('a time slightly ahead (clock skew) is just now', () => expect(replyAgo(now + 5000, now)).toBe('just now'));
  it('falls back to the date after a week, with the year only when it differs', () => {
    const d = new Date(2026, 10, 20).getTime(), old = new Date(2025, 10, 20).getTime();
    expect(replyAgo(d, now)).toBe(new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
    expect(replyAgo(old, now)).toContain('2025');
  });
});
