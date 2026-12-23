// The SSH link note (G5). Shows nothing while the link is up. The terminal, which really waits for the link, gets a
// card over its bottom, and a thread that could not be read says so in place of its turns; everywhere else the status bar's link chip (LinkChip) says it, so a chat isn't crowded by a
// line above its composer while its machine reconnects.
import type { Machine } from '@shared/types';
import { api } from '../api';
import { Button, Dot } from './primitives';

/** What to say for a machine's link, or null when there is nothing to say. Pure, for tests. */
export function linkText(m: Machine | undefined): { dot: 'amber' | 'red'; pulse: boolean; text: string; name: string; connect: boolean } | null {
  if (!m?.ssh || m.link === 'up') return null;
  const keeps = m.persist ? ' The turn keeps running there.' : '';
  switch (m.link) {
    case 'connecting': return { dot: 'amber', pulse: true, name: m.name, text: 'Connecting to {}', connect: false };
    case 'reconnecting': return { dot: 'amber', pulse: true, name: m.name, text: `Reconnecting to {}.${keeps}`, connect: false };
    case 'auth': return { dot: 'amber', pulse: false, name: m.name, text: 'Sign in to {} to continue', connect: false };
    default: return { dot: 'red', pulse: false, name: m.name, text: `{} is not connected${m.note ? ': ' + m.note : ''}`, connect: true };
  }
}

/** The status bar's link dot and its tooltip, or null while up. Pure, for tests. */
export function linkChip(m: Machine | undefined): { dot: 'amber' | 'red'; pulse: boolean; title: string } | null {
  const t = linkText(m);
  if (!t || !m) return null;
  const act = m.link === 'down' ? ' · Click to connect' : m.link === 'auth' ? ' · Click to sign in' : '';
  return { dot: t.dot, pulse: t.pulse, title: t.text.replace('{}', m.name) + act };
}

function Link({ machine, className }: { machine: Machine | undefined; className: string }) {
  const t = linkText(machine);
  if (!t || !machine) return null;
  const [a, b] = t.text.split('{}');
  return (
    <div className={className} role="status">
      <Dot color={t.dot} pulse={t.pulse} />
      <span>{a}<b>{t.name}</b>{b}</span>
      {t.connect && <Button small variant="ghost" onClick={() => void api.machines.connect(machine.id)}>Connect</Button>}
    </div>
  );
}
export const LinkNote = ({ machine }: { machine: Machine | undefined }) => <Link machine={machine} className="t-over link" />;
/** In place of a thread's turns, while its machine can't be reached to read them. */
export const LinkWait = ({ machine }: { machine: Machine | undefined }) => <Link machine={machine} className="link-wait" />;
