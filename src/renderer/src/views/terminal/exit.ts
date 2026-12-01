// What a shell tab does when its shell ends.

/** A shell that fails this soon after it starts failed to start (a broken profile, a cwd it can't enter). */
export const FAILED_START_MS = 3000;
/** ssh's own exit code: the connection failed or dropped (core/exec LINK_FAILED). */
const SSH_FAILED = 255;

/** A shell tab closes when its shell ends (exit, ctrl-d, the process is killed), as a tmux pane does. It stays,
 *  with the exit row and Restart, when the shell failed as it started (a non-zero code within FAILED_START_MS)
 *  or an SSH shell lost its connection, so the error can be read. */
export function closesOnExit(code: number | null, ranMs: number, ssh: boolean): boolean {
  if (ssh && code === SSH_FAILED) return false;
  return !code || ranMs >= FAILED_START_MS;
}
