// A .excalidraw file's Preview: the drawing in Excalidraw's own editor (drawing.tsx), loaded the first time a
// drawing opens, not with the app. Edits are the file view's unsaved text (buffers.ts): saving, the unsaved prompt and
// SSH work as for any file, and Source shows the same JSON.
import { lazy, Suspense } from 'react';
import { Spinner } from '../../ui/primitives';
import type { DrawProps } from './drawing';

const Drawing = lazy(() => import('./drawing'));

/** The drawing's pending edit, written to the file's text now (before a save). */
const flushers = new Map<string, () => void>();
export const flushDrawing = (tabId: string) => flushers.get(tabId)?.();
export const drawingFlusher = (tabId: string, fn: () => void) => { flushers.set(tabId, fn); return () => { if (flushers.get(tabId) === fn) flushers.delete(tabId); }; };

export const isDrawing = (path: string) => /\.excalidraw$/i.test(path);

export function DrawView(p: DrawProps) {
  return <Suspense fallback={<div className="r-empty"><Spinner label="Opening" /></div>}><Drawing {...p} /></Suspense>;
}
