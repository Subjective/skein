import { expect, test } from 'vitest';
import { closesOnExit, FAILED_START_MS } from './exit';

test('a shell that ends closes its tab, whatever its last command returned', () => {
  expect(closesOnExit(0, 60_000, false)).toBe(true);
  expect(closesOnExit(1, 60_000, false)).toBe(true);     // ctrl-d after a failed command
  expect(closesOnExit(null, 60_000, true)).toBe(true);    // killed
  expect(closesOnExit(0, 100, false)).toBe(true);         // `exit` straight away
});

test('a shell that failed as it started stays, so its error can be read', () => {
  expect(closesOnExit(1, 200, false)).toBe(false);
  expect(closesOnExit(127, FAILED_START_MS - 1, true)).toBe(false);
  expect(closesOnExit(1, FAILED_START_MS, false)).toBe(true);
});

test('an SSH shell whose connection failed or dropped stays', () => {
  expect(closesOnExit(255, 60_000, true)).toBe(false);
  expect(closesOnExit(255, 60_000, false)).toBe(true);    // a local program's 255 is just a code
});
