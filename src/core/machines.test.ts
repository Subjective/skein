// The SSH machine's link state: a connect that fails for a passing reason keeps trying, and a command that gets
// through while the machine is marked down or reconnecting brings it back up (no stale "not connected").
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Machine } from '../shared/types';

const runScript = vi.fn();
vi.mock('./exec', async orig => ({ ...(await orig<typeof import('./exec')>()), runScript: (...a: unknown[]) => runScript(...a) }));
vi.mock('./ssh/link', async orig => ({
  ...(await orig<typeof import('./ssh/link')>()),
  LinkWatch: class { watch() {} stop() {} stopAll() {} watching() { return false; } },
}));

const { Machines, isFatal } = await import('./machines');
const { sshHooks } = await import('./exec');
const { setSink } = await import('./events');
import type { Askpass } from './ssh/askpass';
import type { Store } from './store';

const ok = { code: 0, stdout: 'skein:os:Linux\nskein:home:/home/me\n', stderr: '' };
const closed = { code: 255, stdout: '', stderr: 'kex_exchange_identification: Connection closed by remote host\n' };

function setup() {
  const store = { rows: () => [{ id: 'dev', name: 'dev', ssh: { host: 'devbox' }, has: [] }], put: () => {}, del: () => {} } as unknown as Store;
  const askpass = {
    start: async () => {}, stop() {}, env: () => ({}), cancelAll() {}, forget() {}, unblock() {},
    wasCancelled: () => false, list: () => [],
  } as unknown as Askpass;
  const ms = new Machines(store, { askpass });
  return { ms, dev: () => ms.get('dev') as Machine };
}

beforeEach(() => { vi.useFakeTimers(); runScript.mockReset(); });
afterEach(() => vi.useRealTimers());

describe('machine link', () => {
  it('a machine removed while it connects does not come back', async () => {
    const { ms } = setup(), seen: string[] = [];
    setSink(e => { if (e.type === 'machine') seen.push(e.machine.link); });
    // the first round trip answers, and it goes during the second (tmux settings)
    runScript.mockResolvedValueOnce({ ...ok, stdout: ok.stdout + 'skein:tmux:tmux 3.4\n' }).mockImplementation(async () => { ms.remove('dev'); return ok; });
    await ms.connect('dev');
    expect(runScript).toHaveBeenCalledTimes(2);
    expect(ms.has('dev')).toBe(false);
    expect(seen).toEqual(['connecting']);
  });
  it('keeps trying after a connect fails because the connection closed', async () => {
    const { ms, dev } = setup();
    runScript.mockResolvedValueOnce(closed).mockResolvedValue(ok);
    await ms.connect('dev');
    expect(dev().link).toBe('connecting');
    expect(dev().note).toBe('The connection closed');
    await vi.advanceTimersByTimeAsync(1100);
    expect(dev().link).toBe('up');
    expect(dev().note).toBeUndefined();
    ms.dispose();
  });

  it('a reconnect that fails the same way shows reconnecting, not offline', async () => {
    const { ms, dev } = setup();
    runScript.mockResolvedValue(ok);
    await ms.connect('dev');
    runScript.mockReset(); runScript.mockResolvedValueOnce(closed).mockResolvedValue(ok);
    await ms.connect('dev');
    expect(dev().link).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1100);
    expect(dev().link).toBe('up');
    ms.dispose();
  });

  it('stops at down for failures retrying cannot fix', async () => {
    const { ms, dev } = setup();
    runScript.mockResolvedValue({ code: 255, stdout: '', stderr: 'Host key verification failed.\n' });
    await ms.connect('dev');
    expect(dev().link).toBe('down');
    await vi.advanceTimersByTimeAsync(5000);
    expect(runScript).toHaveBeenCalledTimes(1);
    ms.dispose();
  });

  it('a command getting through while marked down brings the machine back up', async () => {
    const { ms, dev } = setup();
    expect(dev().link).toBe('down');
    runScript.mockResolvedValue(ok);
    sshHooks.alive('dev');
    await vi.advanceTimersByTimeAsync(0);
    expect(dev().link).toBe('up');
    expect(runScript).toHaveBeenCalledTimes(1);
    // up already: more commands getting through check nothing
    sshHooks.alive('dev');
    expect(runScript).toHaveBeenCalledTimes(1);
    ms.dispose();
  });

  it('checks at most every few seconds while commands get through', async () => {
    const { ms } = setup();
    runScript.mockResolvedValue(closed);
    sshHooks.alive('dev'); await vi.advanceTimersByTimeAsync(0);
    sshHooks.alive('dev'); await vi.advanceTimersByTimeAsync(0);
    expect(runScript).toHaveBeenCalledTimes(1);
    ms.dispose();
  });

  it('tells fatal failures from passing ones', () => {
    for (const n of ['Sign-in cancelled', 'Sign-in failed', 'Host key not trusted', 'The host key for x changed. If that is expected, remove the old key with ssh-keygen -R x', 'ssh is not installed on this computer', 'OpenSSH Client is not installed. Add it in Settings > System > Optional features']) expect(isFatal(n)).toBe(true);
    for (const n of ['The connection closed', 'No answer from x', 'x refused the connection', "Can't find x", 'Could not connect']) expect(isFatal(n)).toBe(false);
  });
});
