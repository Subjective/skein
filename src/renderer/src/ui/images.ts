// Images a Markdown file or a chat reply shows (`![alt](src)`): a web address loads as it is; a path is read from
// the machine the file or thread is on (over SSH too) and shown from a blob URL. A relative path is against `dir`
// (the file's folder, or the thread's folder); a leading `/` is against `root` when there is one (a file's project,
// as its links are), else the machine's root. Each image is read once and kept for the session.
import { api } from '../api';

/** Image types by extension (the file view's MediaView shows these too). */
export const IMAGE: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', svg: 'image/svg+xml' };
export type MediaKind = 'image' | 'svg' | 'pdf';
export function mediaKind(path: string): MediaKind | null {
  const ext = path.toLowerCase().split('.').pop() || '';
  return ext === 'pdf' ? 'pdf' : ext === 'svg' ? 'svg' : IMAGE[ext] ? 'image' : null;
}

export interface ImgBase { machine: string; dir: string; root?: string }

/** Larger files are not read: an image in prose is a picture, not a download. */
const CAP = 20 << 20;
const WEB = /^(https?:|data:image\/)/i;
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Where `src` is: a URL to load as it is, a file on `machine`, or null when it is neither (another scheme, or a
 *  file that is not an image). */
export function imageTarget(src: string, base: ImgBase): { url: string } | { machine: string; path: string } | null {
  src = src.trim().replace(/^<|>$/g, '');
  if (WEB.test(src)) return { url: src };
  let p: string;
  if (/^file:/i.test(src)) p = decode(src.replace(/^file:(\/\/[^/]*)?/i, '')).replace(/^\/([a-z]:)/i, '$1');
  else if (/^[a-z][a-z0-9+.-]+:/i.test(src) && !/^[a-z]:[\\/]/i.test(src)) return null;   // a scheme (not a drive letter)
  else {
    p = decode(src.replace(/[?#].*$/, ''));
    const abs = /^([a-z]:)?[\\/]/i.test(p) || p.startsWith('~');
    if (!abs) p = base.dir.replace(/[\\/]+$/, '') + '/' + p.replace(/^\.\//, '');
    else if (base.root && p.startsWith('/')) p = base.root.replace(/[\\/]+$/, '') + p;
  }
  return mediaKind(p) === 'image' || mediaKind(p) === 'svg' ? { machine: base.machine, path: p } : null;
}

/** What to copy as an image's path: the file it was read from, or its web address. None for an image inline in the text. */
export function imageSource(src: string, base: ImgBase): string | undefined {
  const to = imageTarget(src, base);
  return !to ? undefined : 'path' in to ? to.path : /^https?:/i.test(to.url) ? to.url : undefined;
}

/** A loaded image as a PNG (the one image type every app pastes), drawn at its own size times `scale`. */
export async function pngOf(img: HTMLImageElement, scale = 1, w = 512, h = 512): Promise<Blob> {
  await img.decode();
  const c = document.createElement('canvas');
  c.width = Math.round((img.naturalWidth || w) * scale); c.height = Math.round((img.naturalHeight || h) * scale);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  return new Promise<Blob>((ok, no) => c.toBlob(b => (b ? ok(b) : no(new Error('Could not draw the image'))), 'image/png'));
}

/** Put a PNG on the system clipboard. */
export const copyPng = (png: Blob) => navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);

const cache = new Map<string, Promise<string>>();

/** A URL the page can show `src` from (read once, then kept); it rejects when the file can't be read. */
export function imageUrl(src: string, base: ImgBase): Promise<string> {
  const to = imageTarget(src, base);
  if (!to) return Promise.reject(new Error(`Not an image: ${src}`));
  if ('url' in to) return Promise.resolve(to.url);
  const key = to.machine + '\0' + to.path;
  let p = cache.get(key);
  if (!p) {
    p = (async () => {
      const path = to.path.startsWith('~') ? await api.fs.resolve(to.machine, to.path) : to.path;
      const b = await api.fs.readBytes(to.machine, path, CAP);
      return URL.createObjectURL(new Blob([b as BlobPart], { type: IMAGE[path.toLowerCase().split('.').pop()!] }));
    })();
    cache.set(key, p);
    p.catch(() => cache.delete(key));   // a file that appears later is read then
  }
  return p;
}
