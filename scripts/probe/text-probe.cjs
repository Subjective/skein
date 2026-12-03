// TEMP probe (not for merge): render text in Electron at a forced scale and report fonts + LCD antialiasing.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const out = process.env.PROBE_OUT, dpr = process.env.PROBE_DPR || '1', extra = process.env.PROBE_CSS || '';
app.commandLine.appendSwitch('force-device-scale-factor', dpr);
if (process.env.PROBE_SWITCH) app.commandLine.appendSwitch(process.env.PROBE_SWITCH);
const SAMPLE = `<p>From <code>docs/feature-list.md</code>, the <strong>MVP is largely done</strong>:</p>
<ul><li>Menu bar app with settings and debug console</li><li>Focus detection and text extraction for supported fields</li><li>Ghost text + popover rendering</li></ul>
<p><strong>Not yet built or partial:</strong></p><ul><li>OCR / Vision scene understanding and context retrieval store</li><li>Broad app compatibility (Gmail, Slack, Notion, rich text editors)</li></ul>`;
const VARIANTS = [
  ['A-now', ''],
  ['B-segoe-static', '--sans: "Segoe UI", system-ui, sans-serif;'],
  ['C-strong600', '', 'strong{font-weight:600}'],
  ['D-static-600', '--sans: "Segoe UI", system-ui, sans-serif;', 'strong{font-weight:600}'],
];
const wait = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1400, height: 880, show: true, backgroundColor: '#fdfdfd', titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'win32' ? { color: '#00000000', symbolColor: '#4a4a4a', height: 40 } : undefined });
  await win.loadURL('http://localhost:5199/');
  const js = s => win.webContents.executeJavaScript(s);
  for (let i = 0; i < 60 && !(await js('!!document.querySelector("#side")')); i++) await wait(250);
  await js(`(()=>{const e=[...document.querySelectorAll('#side *')].find(e=>e.textContent==='Profile slow orders query'); e&&e.click();})()`);
  await wait(800);
  await js(`(()=>{const b=document.querySelector('.pane.focus .tb .seg button[aria-label^="Chat"]'); if(b&&b.getAttribute('aria-pressed')!=='true') b.click();})()`);
  await wait(1500);
  const report = { dpr, ua: await js('navigator.userAgent') };
  const dbg = win.webContents.debugger; dbg.attach('1.3');
  await dbg.sendCommand('DOM.enable'); await dbg.sendCommand('CSS.enable');
  const fontsOf = async sel => {
    const { root } = await dbg.sendCommand('DOM.getDocument', { depth: -1 });
    const { nodeIds } = await dbg.sendCommand('DOM.querySelectorAll', { nodeId: root.nodeId, selector: sel });
    if (!nodeIds.length) return null;
    const { fonts } = await dbg.sendCommand('CSS.getPlatformFontsForNode', { nodeId: nodeIds[0] });
    const { computedStyle } = await dbg.sendCommand('CSS.getComputedStyleForNode', { nodeId: nodeIds[0] });
    const g = n => computedStyle.find(c => c.name === n)?.value;
    return { fonts, weight: g('font-weight'), size: g('font-size'), family: g('font-family'), synth: g('font-synthesis') };
  };
  report.chatP = await fontsOf('.pane.focus .keep.on .prose p');
  report.chatStrong = await fontsOf('.pane.focus .keep.on .prose strong');
  report.sidebar = await fontsOf('#side .s-top');
  // chroma of text pixels in a region: ClearType (LCD) text has colour fringes, greyscale text has none
  const chroma = async sel => {
    const r = await js(`(()=>{const c=document.querySelector(${JSON.stringify(sel)}); if(!c) return null; const r=c.getBoundingClientRect(); return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(Math.min(r.width,700)),height:Math.round(Math.min(r.height,400))};})()`);
    if (!r || !r.width || !r.height) return null;
    const img = await win.webContents.capturePage(); const { width: W, height: H } = img.getSize(); const b = img.toBitmap();
    const k = W / (await js('innerWidth'));
    const x0 = Math.round(r.x * k), y0 = Math.round(r.y * k), x1 = Math.min(W, Math.round((r.x + r.width) * k)), y1 = Math.min(H, Math.round((r.y + r.height) * k));
    const at = (x, y) => (y * W + x) * 4;
    const bg = [b[at(x0 + 2, y1 - 2)], b[at(x0 + 2, y1 - 2) + 1], b[at(x0 + 2, y1 - 2) + 2]];
    let n = 0, c = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = at(x, y), X = b[i], Y = b[i + 1], Z = b[i + 2]; if (Math.abs(X - bg[0]) + Math.abs(Y - bg[1]) + Math.abs(Z - bg[2]) > 40) { n++; c += Math.max(X, Y, Z) - Math.min(X, Y, Z); } }
    return +(c / Math.max(n, 1)).toFixed(1);
  };
  const BG = '.thread { background: var(--bg) !important; } ';
  const NOTICKS = '.ticks { overflow: visible !important; } ';
  const NOMASK = '.chat > .thread { -webkit-mask-image: none !important; mask-image: none !important; } ';
  const B = '.chat > .thread { background-color: var(--bg) !important; } ';
  const TWEAKS = [['none', ''], ['bg', B], ['bg+side', B + '.s-list { background-color: var(--side) !important; }'], ['bg+noticks', B + '.ticks { display: none !important; }'],
    ['bg+noafter', B + '.chat > .thread::after { position: static !important; }'], ['bg+noticks+noafter', B + '.ticks { display: none !important; } .chat > .thread::after { display: none !important; }']];
  report.tweaks = {};
  for (const [n, css] of TWEAKS) {
    await js(`(()=>{let s=document.getElementById('tw'); if(!s){s=document.createElement('style'); s.id='tw'; document.head.append(s);} s.textContent=${JSON.stringify(css)};})()`);
    await wait(500);
    fs.writeFileSync(path.join(out, `tw-${n}-${dpr}.png`), (await win.webContents.capturePage()).toPNG());
    report.tweaks[n] = { chat: await chroma('.pane.focus .keep.on .chat .col'), reply: await chroma('.pane.focus .keep.on .chat .col .reply .prose'), user: await chroma('.pane.focus .keep.on .chat .col .m-user'), side: await chroma('#side'), status: await chroma('#status'), tabs: await chroma('.pane.focus .tb') };
  }
  await js(`document.getElementById('tw').textContent=''`); await wait(300);
  // layers and why they are composited
  await dbg.sendCommand('LayerTree.enable');
  const layers = await new Promise(res => { const h = (_e, m, p) => { if (m === 'LayerTree.layerTreeDidChange' && p.layers) { dbg.removeListener('message', h); res(p.layers); } }; dbg.on('message', h); js('document.body.offsetHeight'); setTimeout(() => res([]), 3000); });
  report.layers = [];
  for (const l of layers.filter(l => l.drawsContent)) {
    let why = []; try { why = (await dbg.sendCommand('LayerTree.compositingReasons', { layerId: l.layerId })).compositingReasons; } catch {}
    let node = null; if (l.backendNodeId) { try { const d = await dbg.sendCommand('DOM.describeNode', { backendNodeId: l.backendNodeId }); node = d.node.localName + '.' + (d.node.attributes || []).join(' '); } catch {} }
    report.layers.push({ w: l.width, h: l.height, x: l.offsetX, y: l.offsetY, why, node });
  }
  // the real chat column, then the sample variants on an opaque overlay
  const rect = await js(`(()=>{const c=document.querySelector('.pane.focus .keep.on .chat .col'); if(!c) return null; const r=c.getBoundingClientRect(); return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(Math.min(r.width,800)),height:Math.round(Math.min(r.height,500))};})()`);
  report.chatRect = rect;
  fs.writeFileSync(path.join(out, `page-${dpr}.png`), (await win.webContents.capturePage()).toPNG());
  await js(`(()=>{const o=document.createElement('div'); o.id='probe'; o.style.cssText='position:fixed;inset:0;z-index:99999;background:var(--bg);color:var(--fg);display:grid;grid-template-columns:1fr 1fr;gap:16px;padding:16px;overflow:hidden';
    for (const [n,vars,css] of ${JSON.stringify(VARIANTS)}) { const d=document.createElement('div'); d.className='prose'; d.dataset.v=n; d.setAttribute('style', vars + ';font:14px/1.65 var(--sans);' + ${JSON.stringify(extra)}); d.innerHTML='<div style="font:600 11px var(--mono);color:var(--fg-3)">'+n+'</div>'+${JSON.stringify(SAMPLE)}; if(css){const s=document.createElement('style'); s.textContent=css.replace(/^/, '[data-v="'+n+'"] '); d.prepend(s);} o.append(d);} document.body.append(o);})()`);
  await wait(600);
  for (const [n] of VARIANTS) report[n] = { p: await fontsOf(`[data-v="${n}"] p`), strong: await fontsOf(`[data-v="${n}"] strong`) };
  fs.writeFileSync(path.join(out, `variants-${dpr}.png`), (await win.webContents.capturePage()).toPNG());
  fs.writeFileSync(path.join(out, `report-${dpr}.json`), JSON.stringify(report, null, 1));
  app.exit(0);
}).catch(e => { console.error(e); app.exit(1); });
