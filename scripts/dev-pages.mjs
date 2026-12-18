// dev:web's stand-in for main's skein-page:// (src/core/pages.ts): the fake API posts the fake project's files here
// (src/renderer/src/dev/fakeRepo.ts) and an HTML preview's iframe loads them back, each with the type its extension
// names and nosniff, so the page's stylesheets, scripts and images resolve as they do in the app.
const TYPES = { html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', txt: 'text/plain' };

/** `bridge`: shared/pageBridge's script and withBridge, so dev pages get the skein bridge as the app's do. */
export function devPages(bridge) {
  const sites = new Map();
  return {
    name: 'skein-dev-pages',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/__page\/([\w-]+)(?:\/(.*))?$/.exec((req.url || '').split('?')[0]);
        if (!m) return next();
        if (req.method === 'POST') {
          let body = '';
          req.on('data', c => { body += c; });
          req.on('end', () => { sites.set(m[1], new Map(Object.entries(JSON.parse(body)).map(([k, v]) => [k, Buffer.from(v, 'base64')]))); res.end(); });
          return;
        }
        const rel = decodeURIComponent(m[2] || ''), own = bridge && rel === bridge.path;
        const f = own ? Buffer.from(bridge.js) : sites.get(m[1])?.get(rel);
        if (!f) { res.statusCode = 404; res.end(); return; }
        const type = TYPES[rel.toLowerCase().split('.').pop()] ?? 'application/octet-stream';
        res.setHeader('Content-Type', type);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        res.end(bridge && type === 'text/html' ? bridge.wrap(f.toString('utf8'), rel) : f);
      });
    },
  };
}
