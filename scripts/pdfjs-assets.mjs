// pdf.js loads some data on demand: CMaps (CJK text), the standard fonts (PDFs that do not embed theirs), the image
// decoders (scanned pages: JPEG 2000, JBIG2) and ICC profiles. This serves them at ./pdfjs/<folder>/ under dev and
// copies them into the renderer build, so the viewer finds them offline (views/tools/MediaView.tsx).
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];

export function pdfjsAssets() {
  return {
    name: 'skein-pdfjs-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/pdfjs\/([a-z_]+)\/([\w.-]+)$/.exec((req.url || '').split('?')[0]);
        if (!m || !DIRS.includes(m[1])) return next();
        try { res.end(readFileSync(join(root, m[1], m[2]))); } catch { res.statusCode = 404; res.end(); }
      });
    },
    generateBundle() {
      for (const d of DIRS) for (const f of readdirSync(join(root, d))) {
        if (f.startsWith('LICENSE')) continue;
        this.emitFile({ type: 'asset', fileName: `pdfjs/${d}/${f}`, source: readFileSync(join(root, d, f)) });
      }
    },
  };
}
