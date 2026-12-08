// Saving a file that changed on disk since you started editing it (an agent wrote it, say) asks first, as VS Code
// does, rather than writing over the other change: Overwrite with yours, Revert to the file on disk (your edits go),
// Compare the two (the file view's diff, from where you saved), or Cancel. buffers.ts saveKey asks through here.
// Keys (VIM-MODEL rule 16, a row of buttons): h / l or tab move, enter / space press, o overwrites, r reverts,
// c compares, esc or q cancels. Overwrite is first in line.
import { Fragment, useEffect, useRef, useState } from 'react';
import { openLayer } from '../state/store';
import { Dialog, useDialogSurface } from '../ui/Dialog';
import { Button, Icon } from '../ui/primitives';
import { keyLabel, setConflictAsk, type Conflict } from '../views/tools/buffers';

let open = false;

setConflictAsk((key, compare) => new Promise<Conflict>(done => {
  if (open) { done('cancel'); return; }
  open = true;
  let answer: Conflict = 'cancel';
  openLayer(close => <ConflictDialog name={keyLabel(key).name} compare={compare} pick={a => { answer = a; close(); }} />, () => { open = false; done(answer); });
}));

function ConflictDialog({ name, compare, pick }: { name: string; compare: boolean; pick: (a: Conflict) => void }) {
  const btns: Conflict[] = ['revert', 'cancel', ...(compare ? ['compare' as const] : []), 'overwrite'];
  const [btn, setBtn] = useState(btns.length - 1);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => { refs.current[btn]?.focus(); }, [btn]);
  useDialogSurface({
    onEsc: () => pick('cancel'),
    key: k => {
      if (k === 'h' || k === 'left' || k === 'shift-tab') { setBtn(b => Math.max(0, b - 1)); return true; }
      if (k === 'l' || k === 'right' || k === 'tab') { setBtn(b => Math.min(btns.length - 1, b + 1)); return true; }
      if (k === 'enter' || k === 'space') { pick(btns[btn]); return true; }
      if (k === 'o') { pick('overwrite'); return true; }
      if (k === 'r') { pick('revert'); return true; }
      if (k === 'c' && compare) { pick('compare'); return true; }
      if (k === 'q') { pick('cancel'); return true; }
      return k.length === 1;
    },
  }, [btn]);
  const label: Record<Conflict, string> = { revert: 'Revert', cancel: 'Cancel', compare: 'Compare', overwrite: 'Overwrite' };
  const key: Record<Conflict, string> = { revert: 'r', cancel: 'esc', compare: 'c', overwrite: 'o' };
  const head = `${name} changed on disk`;
  return (
    <Dialog onClose={() => pick('cancel')} className="auth unsaved conflict" label={head}>
      <header><Icon name="alert" /><h3>{head}</h3></header>
      <p className="dim">It was changed outside Skein after you started editing. Overwrite it with your version, or revert to the file on disk and lose your changes.</p>
      <div className="af kbrow">
        {btns.map((b, i) => (<Fragment key={b}>
          <Button ref={el => { refs.current[i] = el; }} variant={b === 'overwrite' ? 'primary' : undefined} onClick={() => pick(b)} onFocus={() => setBtn(i)} title={key[b]}>{label[b]}</Button>
          {i === 0 && <span className="sp" />}
        </Fragment>))}
      </div>
    </Dialog>
  );
}
