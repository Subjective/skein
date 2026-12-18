import { describe, expect, it } from 'vitest';
import { Pages, typeOf } from './pages';
import { BRIDGE_JS, withBridge } from '../shared/pageBridge';

const files: Record<string, string> = { '/p/docs/a.css': 'body{}', '/p/.env': 'SECRET=1', '/p/docs/x.html': '<p>disk</p>' };
const pages = () => new Pages(async (_m, path) => { if (!(path in files)) throw new Error('ENOENT'); return new TextEncoder().encode(files[path]); });
const text = (b: unknown) => (typeof b === 'string' ? b : new TextDecoder().decode(b as Uint8Array));

describe('Pages', () => {
  it('serves the page as given and its assets from the project, typed by extension', async () => {
    const ps = pages(), url = ps.url('local', '/p', 'docs/x.html', '<p>unsaved</p>');
    expect(url).toMatch(/^skein-page:\/\/[0-9a-f-]+\/docs\/x\.html$/);
    const doc = await ps.serve(url);
    expect([doc.status, doc.type, text(doc.body)]).toEqual([200, 'text/html; charset=utf-8', '<script src="../.skein/bridge.js"></script><p>unsaved</p>']);
    const css = await ps.serve(new URL('a.css', url).href);
    expect([css.status, css.type, text(css.body)]).toEqual([200, 'text/css', 'body{}']);
  });
  it('gives every page the skein bridge as its first script, and serves the bridge', async () => {
    const ps = pages(), url = ps.url('local', '/p', 'docs/x.html');
    expect(text((await ps.serve(url)).body)).toBe('<script src="../.skein/bridge.js"></script><p>disk</p>');
    const b = await ps.serve(new URL('../.skein/bridge.js', url).href);
    expect([b.status, b.type, text(b.body)]).toEqual([200, 'text/javascript; charset=utf-8', BRIDGE_JS]);
    expect(withBridge('<!doctype html><html lang="en"><head><title>x</title>', 'g.html')).toBe('<!doctype html><html lang="en"><head><script src=".skein/bridge.js"></script><title>x</title>');
  });
  it('keeps one address per project', () => {
    const ps = pages();
    expect(new URL(ps.url('local', '/p', 'a.html', '')).host).toBe(new URL(ps.url('local', '/p', 'b.html', '')).host);
    expect(new URL(ps.url('local', '/p', 'a.html', '')).host).not.toBe(new URL(ps.url('box', '/p', 'a.html', '')).host);
  });
  it('never climbs out of the project, and answers 404 for unknown sites and files', async () => {
    const ps = pages(), url = ps.url('local', '/p', 'docs/x.html', '');
    const host = new URL(url).host;
    expect((await ps.serve(`skein-page://${host}/docs/%2e%2e/%2e%2e/etc/passwd`)).status).toBe(404);
    expect((await ps.serve(`skein-page://${host}/docs%2f..%2f..%2fetc`)).status).toBe(404);
    expect((await ps.serve(`skein-page://${host}/missing.css`)).status).toBe(404);
    expect((await ps.serve('skein-page://nope/docs/a.css')).status).toBe(404);
  });
  it('lets a page load the project as a page from disk would, never read it', () => {
    const ps = pages(), at = (p: string) => `skein-page://t/${p}`;
    expect(ps.allowed(at('a.css'), 'stylesheet')).toBe(true);
    expect(ps.allowed(at('.env'), 'xhr')).toBe(false);
    expect(ps.allowed(at('.env'), 'subFrame')).toBe(false);
    expect(ps.allowed(at('other.html'), 'subFrame')).toBe(true);
    expect(typeOf('.env')).toBe('application/octet-stream');
  });
});
