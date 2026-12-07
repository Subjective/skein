// The image viewer (the mockup's lightbox): an image full size over a dark scrim. A click anywhere, esc, q or
// enter closes it; while it is open it owns the keys, and closing gives them back to where they were.
// y or mod-c copies the image; a right-click (or shift-f10) opens its menu: Copy image, and Copy path (or address)
// when the image came from a file or the web.
import { useRef } from 'react';
import { canon } from '../input/platform';
import { yank } from '../input/register';
import { openLayer, toast } from '../state/store';
import { menuKey, openContextMenu, pointAt } from './contextmenu';
import { useDialogSurface } from './Dialog';
import { copyPng, pngOf } from './images';

function Lightbox({ src, from, close }: { src: string; from?: string; close: () => void }) {
  const img = useRef<HTMLImageElement>(null), vec = src.startsWith('data:image/svg+xml');
  const copy = () => {
    const el = img.current; if (!el) return;
    // a drawing has no pixels of its own: twice its size keeps it sharp
    pngOf(el, vec ? 2 : 1).then(copyPng).then(
      () => toast('Copied the image', { icon: 'copy' }),
      e => toast(`Couldn't copy the image: ${e instanceof Error ? e.message : String(e)}`, { icon: 'alert' }));
  };
  const web = !!from && /^https?:/i.test(from);
  const menu = (at: DOMRect) => openContextMenu(at, [
    { label: 'Copy image', kbd: 'Y', data: copy },
    ...(from ? [{ label: web ? 'Copy image address' : 'Copy path', kbd: 'P', data: () => { yank(from); toast(web ? 'Copied the image address' : <>Copied <b>{from}</b></>, { icon: 'copy' }); } }] : []),
  ]);
  useDialogSurface({
    onEsc: close,
    key: k => {
      if (k === 'q' || k === '?' || k === 'enter' || k === 'space') { close(); return true; }
      if (k === 'y' || k === canon('mod-c')) { copy(); return true; }
      if (menuKey(k)) { const r = img.current?.getBoundingClientRect(); if (r) menu(new DOMRect(r.left + r.width / 2, r.top + r.height / 2, 0, 0)); return true; }
      return k.length === 1;
    },
  });
  return (
    <div className="scrim lightbox" role="dialog" aria-label="Image" onClick={close} onContextMenu={e => { e.preventDefault(); menu(pointAt(e)); }}>
      <img ref={img} src={src} alt="" className={vec ? 'vec' : undefined} />
    </div>
  );
}

/** Show an image full size. `from` is the file path or web address it came from, for Copy path. */
export function openLightbox(src: string, from?: string) { openLayer(close => <Lightbox src={src} from={from} close={close} />); }
