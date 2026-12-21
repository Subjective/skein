// Closing the last tab on a file with unsaved text asks first, as VS Code does: Save, Don't Save or Cancel. So do
// closing a pane, a popup, the other panes (only), a workspace, the window and quitting (main/index.ts holds those
// back while files are unsaved and sends `leave`). Keys (VIM-MODEL rule 16, a row of buttons): h / l or tab move,
// enter / space press, s saves, d doesn't save, esc or q cancels. Save is first in line.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { openLayer, S } from '../state/store';
import { Dialog, useDialogSurface } from '../ui/Dialog';
import { FileIcon } from '../ui/FileIcon';
import { Button, Icon, Spinner } from '../ui/primitives';
import { dirtyKeys, dropBuf, keyLabel, saveKey, unsavedClosing } from '../views/tools/buffers';
import { allTabs, type Tab } from '../state/layout';
import { disposeTerm } from '../views/terminal/TerminalView';

let open = false;

/** Ask about these unsaved files, then `go` once they are saved or let go. Nothing unsaved: `go` at once. */
export function askUnsaved(keys: string[], go: () => void) {
  if (!keys.length) { go(); return; }
  if (open) return;
  open = true;
  openLayer(close => <UnsavedDialog keys={keys} close={close} go={go} />, () => { open = false; });
}

/** Close these tabs, asking first about files that would be left unsaved on no tab. */
export function guardClose(tabs: Tab[], go: () => void) {
  askUnsaved(unsavedClosing(tabs), () => {
    go();
    // A shell ends with its tab, including when a whole pane, popup or workspace closed.
    // Keep any that moved while the prompt was open. Thread terminals outlive their tabs.
    const closed = new Set(tabs.filter(t => t.kind === 'shell').map(t => t.id));
    if (!closed.size) return;
    for (const w of S.workspaces) for (const { tab } of allTabs(w)) closed.delete(tab.id);
    for (const id of closed) disposeTerm(id);
  });
}

/** The window is closing or the app quitting (main asked): every unsaved file. */
export function leave() { askUnsaved(dirtyKeys(), () => void api.app.leave()); }

const BTN = ['dont', 'cancel', 'save'] as const;

function UnsavedDialog({ keys, close, go }: { keys: string[]; close: () => void; go: () => void }) {
  const [btn, setBtn] = useState(2);
  const [busy, setBusy] = useState(false);
  const refs = [useRef<HTMLButtonElement>(null), useRef<HTMLButtonElement>(null), useRef<HTMLButtonElement>(null)];
  useEffect(() => { refs[btn].current?.focus(); }, [btn, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const one = keys.length === 1, files = keys.map(keyLabel);

  const press = async (b: typeof BTN[number]) => {
    if (busy) return;
    if (b === 'cancel') { close(); return; }
    if (b === 'dont') { keys.forEach(dropBuf); close(); go(); return; }
    setBusy(true);
    for (const k of keys) if (!(await saveKey(k, { quiet: !one }))) { setBusy(false); return; }   // the toast says why; the prompt stays
    close(); go();
  };
  useDialogSurface({
    onEsc: () => { if (!busy) close(); },
    key: k => {
      if (k === 'h' || k === 'left' || k === 'shift-tab') { setBtn(b => Math.max(0, b - 1)); return true; }
      if (k === 'l' || k === 'right' || k === 'tab') { setBtn(b => Math.min(2, b + 1)); return true; }
      if (k === 'enter' || k === 'space') { void press(BTN[btn]); return true; }
      if (k === 's') { void press('save'); return true; }
      if (k === 'd' || k === 'n') { void press('dont'); return true; }
      if (k === 'q') { if (!busy) close(); return true; }
      return k.length === 1;
    },
  }, [btn, busy]);

  const title = one ? `Save changes to ${files[0].name}?` : `Save changes to ${keys.length} files?`;
  return (
    <Dialog onClose={() => { if (!busy) close(); }} className="auth unsaved" label={title}>
      <header><Icon name="alert" /><h3>{title}</h3></header>
      {!one && <ul className="us-files">{files.map(f => <li key={f.path} title={f.path}><FileIcon path={f.path} /><b>{f.name}</b><span>{f.path.includes('/') ? f.path.replace(/\/[^/]*$/, '') : ''}</span></li>)}</ul>}
      <p className="dim">Your changes will be lost if you don’t save them.</p>
      <div className="af kbrow">
        <Button ref={refs[0]} onClick={() => void press('dont')} disabled={busy} onFocus={() => setBtn(0)} title="d">Don’t save</Button>
        <span className="sp" />
        <Button ref={refs[1]} onClick={() => void press('cancel')} disabled={busy} onFocus={() => setBtn(1)} title="esc">Cancel</Button>
        <Button ref={refs[2]} variant="primary" onClick={() => void press('save')} disabled={busy} onFocus={() => setBtn(2)} title="s">{busy ? <><Spinner />Saving</> : one ? 'Save' : 'Save all'}</Button>
      </div>
    </Dialog>
  );
}
