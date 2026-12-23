// Removing an SSH machine (Settings > Machines) asks first, saying what goes and what stays. A machine with a thread
// at work is refused, as moving that thread is. Keys (VIM-MODEL rule 16, a row of buttons): h / l or tab move,
// enter / space press, d removes, esc or q cancels. Remove is first in line.
import { useEffect, useRef, useState } from 'react';
import type { Machine } from '@shared/types';
import { removeMachine } from '../state/actions';
import { openLayer, S, toast } from '../state/store';
import { Dialog, useDialogSurface } from '../ui/Dialog';
import { Button, Icon } from '../ui/primitives';

export function askRemoveMachine(m: Machine) {
  const busy = S.threads.find(t => t.machine === m.id && (t.status === 'running' || t.status === 'wait'));
  if (busy) { toast(<span><b>{busy.title}</b> is still working on {m.name}. Stop it first</span>, { icon: 'alert' }); return; }
  openLayer(close => <RemoveDialog m={m} close={close} />);
}

function RemoveDialog({ m, close }: { m: Machine; close: () => void }) {
  const [btn, setBtn] = useState(1);
  const refs = [useRef<HTMLButtonElement>(null), useRef<HTMLButtonElement>(null)];
  useEffect(() => { refs[btn].current?.focus(); }, [btn]); // eslint-disable-line react-hooks/exhaustive-deps
  const remove = () => { close(); removeMachine(m); };
  useDialogSurface({
    onEsc: close,
    key: k => {
      if (k === 'h' || k === 'left' || k === 'shift-tab') { setBtn(0); return true; }
      if (k === 'l' || k === 'right' || k === 'tab') { setBtn(1); return true; }
      if (k === 'enter' || k === 'space') { if (btn) remove(); else close(); return true; }
      if (k === 'd') { remove(); return true; }
      if (k === 'q') { close(); return true; }
      return k.length === 1;
    },
  }, [btn]);
  const title = `Remove ${m.name}?`;
  return (
    <Dialog onClose={close} className="auth unsaved" label={title}>
      <header><Icon name="host" /><h3>{title}</h3></header>
      <p className="dim">Its tabs close and its threads leave Skein. Nothing on {m.name} is deleted, and adding it again brings the threads back.</p>
      <div className="af kbrow">
        <span className="sp" />
        <Button ref={refs[0]} onClick={close} onFocus={() => setBtn(0)} title="esc">Cancel</Button>
        <Button ref={refs[1]} variant="primary" onClick={remove} onFocus={() => setBtn(1)} title="d">Remove</Button>
      </div>
    </Dialog>
  );
}
