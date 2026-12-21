// Electron shell: one window, our own menu (so no default accelerator swallows a Vim key, G3), IPC wiring.
// Everything else lives in src/core and is reached through services.ts.
import { app, BrowserWindow, ipcMain, Menu, nativeTheme, Notification, protocol, session, shell } from 'electron';
import { execFile } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { API_SHAPE, FIRE_AND_FORGET, type SkeinEvent } from '../shared/api';
import { keyOf } from '../shared/keys';
import { loadLoginEnv } from '../core/env';
import { setSink } from '../core/events';
import { log } from '../core/log';
import { Store } from '../core/store';
import { createHarnesses } from '../core/harness';
import { PAGE_SCHEME, pageHeaders } from '../core/pages';
import { buildMenu } from './menu';
import { createServices } from './services';

const loginEnv = loadLoginEnv();
const store = new Store(join(app.getPath('userData'), 'skein.db'));
let win: BrowserWindow | null = null;
const send = (e: SkeinEvent) => { if (win && !win.isDestroyed()) win.webContents.send('skein.event', e); };

// Browser tabs (<webview>): which keys Skein keeps while a page has focus, set by the renderer (browser.keys)
let keptKeys = new Set<string>();
const BROWSER_PARTITION = 'persist:skein-browser';
const webUrl = (u: string) => /^https?:\/\//i.test(u);
// HTML previews (core/pages.ts): their own scheme, served from the file's machine, in a session of their own
const PAGE_PARTITION = 'skein-page';
const pageUrl = (u: string) => u.startsWith(PAGE_SCHEME + '://');
const pageHost = (u: string) => { try { return new URL(u).host; } catch { return ''; } };
protocol.registerSchemesAsPrivileged([{ scheme: PAGE_SCHEME, privileges: { standard: true, secure: true } }]);

const run = (cmd: string, args: string[], env?: NodeJS.ProcessEnv) => new Promise<void>((ok, no) =>
  execFile(cmd, args, { env, timeout: 15000, windowsHide: true }, (e, _o, err) => (e ? no(new Error(String(err).trim() || e.message)) : ok())));

// Unsaved files (the renderer's count): closing the window or quitting is held back and the renderer asks what to do
// with them (shell/unsaved.tsx); its answer calls leave(), which goes on with whichever was asked.
let unsaved = 0, leaving = false, quitting = false;
const askFirst = (quit: boolean) => {
  if (!unsaved || leaving || !win || win.isDestroyed()) return false;
  quitting = quit;
  win.show(); win.focus();
  send({ type: 'menu', command: 'leave' });
  return true;
};

const harnesses = createHarnesses();
const { api, pages, dispose } = createServices(store, {
  version: app.getVersion(),
  home: homedir(),
  openExternal: url => shell.openExternal(url),
  reveal: p => shell.showItemInFolder(p),
  openPath: p => shell.openPath(p),
  copyFile: async p => {
    // as the system's own file managers put a file there: a file URL on a Mac (Finder's «furl»), a file drop list on
    // Windows (CF_HDROP, via PowerShell). The path goes as an argument / variable, never quoted.
    if (process.platform === 'darwin') await run('osascript', ['-e', 'on run argv', '-e', 'set the clipboard to (POSIX file (item 1 of argv))', '-e', 'end run', p]);
    else if (process.platform === 'win32') await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -LiteralPath $env:SKEIN_CLIP'], { ...process.env, SKEIN_CLIP: p });
    else throw new Error('copying a file is not supported on Linux');
  },
  browserKeys: keys => { keptKeys = new Set(keys); },
  unsaved: n => { unsaved = n; },
  leave: () => { leaving = true; if (quitting) app.quit(); else win?.close(); },
  notify: (title, body, thread) => {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, silent: false });
    n.on('click', () => { win?.show(); win?.focus(); if (thread) send({ type: 'menu', command: 'open:' + thread }); });
    n.show();
  },
}, harnesses);

// IPC: `ns.method` handlers from API_SHAPE.
// Restoring a workspace reads local metadata only. Don't hold it (or a subsequent edit to those
// settings) behind an interactive login shell. Everything that might run a command still waits.
const localMetadata = new Set(['app.info', 'app.load', 'app.save', 'app.settings', 'app.setSettings', 'app.unsaved', 'app.leave', 'machines.list', 'threads.list', 'groups.list']);
let disposed = false;
for (const [ns, methods] of Object.entries(API_SHAPE)) {
  for (const m of methods as string[]) {
    const ch = `${ns}.${m}`;
    const fn = (api as unknown as Record<string, Record<string, (...a: unknown[]) => unknown>>)[ns][m];
    const ready = localMetadata.has(ch) ? Promise.resolve() : loginEnv;
    const invoke = async (...args: unknown[]) => { await ready; if (!disposed) return fn(...args); };
    if (FIRE_AND_FORGET.has(ch)) ipcMain.on(ch, (_e, ...a) => { void invoke(...a).catch(err => log('ipc', ch, err)); });
    else ipcMain.handle(ch, (_e, ...a) => invoke(...a));
  }
}
setSink(send);

function createWindow() {
  const mac = process.platform === 'darwin';
  const dark = nativeTheme.shouldUseDarkColors;
  win = new BrowserWindow({
    width: 1400, height: 880, minWidth: 560, minHeight: 400, show: false,
    backgroundColor: dark ? '#212121' : '#fdfdfd',
    titleBarStyle: 'hidden',
    // macOS takes the icon from the app bundle; Windows and Linux use this for the window and taskbar, also when run from source
    ...(mac ? { trafficLightPosition: { x: 14, y: 14 } } : { icon: join(app.getAppPath(), 'resources/icon.png'), titleBarOverlay: { color: '#00000000', symbolColor: dark ? '#b6b6b6' : '#4a4a4a', height: 40 } }),
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false, contextIsolation: true, spellcheck: false, webviewTag: true },
  });
  win.once('ready-to-show', () => win?.show());
  leaving = false; unsaved = 0;
  win.on('close', e => { if (askFirst(false)) e.preventDefault(); });
  // launch check (CI): report when the renderer has drawn, or any error it hits
  if (process.env.SKEIN_LAUNCH_CHECK) {
    // stdout from a GUI app is unreliable on Windows, so the result also goes to a file when one is named
    const say = (s: string) => { console.log(s); const f = process.env.SKEIN_LAUNCH_CHECK_FILE; if (f) appendFileSync(f, s + '\n'); };
    win.webContents.on('console-message', (e) => { const m = (e as unknown as { message: string; level: string }); if (m.level === 'error') say('skein: renderer error ' + m.message); });
    win.webContents.on('did-finish-load', () => setTimeout(async () => {
      const n = await win?.webContents.executeJavaScript('document.querySelectorAll("#side .s-top").length');
      say(n ? 'skein: ready' : 'skein: renderer error (no sidebar)');
    }, 1500));
  }
  win.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: 'deny' }; });
  // A Browser tab's page is an ordinary web page: no preload, no Node, sandboxed, in its own session, http(s) only.
  // An HTML preview is the same, in the previews' session, on its own scheme.
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload;
    Object.assign(prefs, { nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false });
    const page = pageUrl(params.src || '');
    const want = page ? PAGE_PARTITION : BROWSER_PARTITION;
    delete params.preload;
    // the session is the renderer's partition attribute: a page outside the one its address belongs to is refused
    if (params.partition !== want || (!page && !webUrl(params.src || ''))) e.preventDefault();
  });
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
  win.on('closed', () => { win = null; });
}

/** The renderer tells us its theme so the Windows caption buttons match. */
ipcMain.on('shell.theme', (_e, dark: boolean) => {
  if (win && process.platform !== 'darwin') win.setTitleBarOverlay?.({ color: '#00000000', symbolColor: dark ? '#b6b6b6' : '#4a4a4a', height: 40 });
});

/** A webview's page: links that open windows go to the system browser; navigation stays on http(s); Skein's own
 *  keys (esc, the leader, alt-hjkl, its modifier shortcuts) come back to the app instead of reaching the page. */
app.on('web-contents-created', (_e, wc) => {
  if (wc.getType() !== 'webview') return;
  wc.setWindowOpenHandler(({ url }) => { if (webUrl(url)) void shell.openExternal(url); return { action: 'deny' }; });
  // a preview stays on its project's pages (its first address names the project); a web link from it opens in the
  // system browser
  const preview = wc.session === session.fromPartition(PAGE_PARTITION);
  const stay = (url: string) => (preview ? pageUrl(url) && (!wc.getURL() || pageHost(url) === pageHost(wc.getURL())) : webUrl(url));
  wc.on('will-navigate', (e, url) => { if (stay(url)) return; e.preventDefault(); if (preview && webUrl(url)) void shell.openExternal(url); });
  wc.on('will-redirect', (e, url) => { if (!stay(url)) e.preventDefault(); });
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    const key = { key: input.key, code: input.code, ctrlKey: input.control, altKey: input.alt, shiftKey: input.shift, metaKey: input.meta, isComposing: input.isComposing };
    const k = keyOf(key);
    if (!k || !keptKeys.has(k)) return;
    e.preventDefault();
    send({ type: 'browser.key', contents: wc.id, key });
  });
});

// Windows at 150% and up: Chromium gives every scrolling list its own layer and draws that text without ClearType
// (thin, blurry). This keeps the 100% / 125% behaviour, ClearType everywhere. macOS has no subpixel text to lose.
if (process.platform === 'win32') app.commandLine.appendSwitch('disable-prefer-compositing-to-lcd-text');

app.whenReady().then(() => {
  // pages in Browser tabs ask for nothing: no camera, notifications, geolocation...
  session.fromPartition(BROWSER_PARTITION).setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'clipboard-sanitized-write' || perm === 'fullscreen'));
  // HTML previews: the project's files by their own type, loads the page may make (core/pages.ts), no permissions
  const ps = session.fromPartition(PAGE_PARTITION);
  ps.protocol.handle(PAGE_SCHEME, async req => { const r = await pages.serve(req.url); return new Response(r.body as ConstructorParameters<typeof Response>[0], { status: r.status, headers: pageHeaders(r) }); });
  ps.webRequest.onBeforeRequest({ urls: [`${PAGE_SCHEME}://*/*`] }, (d, cb) => cb({ cancel: !pages.allowed(d.url, d.resourceType) }));
  ps.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ps.setPermissionCheckHandler(() => false);
  Menu.setApplicationMenu(buildMenu(cmd => send({ type: 'menu', command: cmd })));
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', e => {
  if (askFirst(true)) { e.preventDefault(); return; }
  disposed = true;
  dispose(); harnesses.dispose?.(); store.close();
});
