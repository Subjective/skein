// Excalidraw draws text in its own fonts (Excalifont, Virgil, Nunito, Xiaolai for CJK ...), which it fetches from a
// CDN unless they are beside the page. This serves them at ./excalidraw/fonts/ under dev and copies them into the
// renderer build, so drawings render offline and inside the app's content policy (views/tools/drawing.tsx).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';

const fonts = join(dirname(createRequire(import.meta.url).resolve('@excalidraw/excalidraw')), 'fonts');   // beside dist/prod/index.js
const walk = d => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

export function excalidrawAssets() {
  return {
    name: 'skein-excalidraw-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/excalidraw\/fonts\/([\w-]+)\/([\w.-]+)$/.exec((req.url || '').split('?')[0]);
        if (!m) return next();
        try { res.setHeader('Content-Type', 'font/woff2'); res.end(readFileSync(join(fonts, m[1], m[2]))); } catch { res.statusCode = 404; res.end(); }
      });
    },
    generateBundle() {
      for (const f of walk(fonts)) this.emitFile({ type: 'asset', fileName: `excalidraw/fonts/${relative(fonts, f).split(sep).join('/')}`, source: readFileSync(f) });
    },
  };
}
