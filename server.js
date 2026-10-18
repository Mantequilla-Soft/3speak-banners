/**
 * 3speak-banners: auto-updating creator banners.
 *
 *   GET /<account>.png   the banner (404 if the account has none yet)
 *   GET /health          worker status
 *
 * Binds to 127.0.0.1; nginx fronts it at /banners/ on 3speak.tv and preview.3speak.tv.
 */
require('dotenv').config({ path: require('path').join(__dirname, '.env'), quiet: true });

const http = require('http');
const fs = require('fs');
const { runCycle, renderOnDemand, HIVE_ACCOUNT_RE } = require('./lib/worker');
const store = require('./lib/store');

const PORT = Number(process.env.PORT) || 4046;
const HOST = process.env.HOST || '127.0.0.1';
const POLL_MS = Math.max(60000, Number(process.env.BANNER_POLL_MS) || 5 * 60 * 1000);

let lastCycle = null;
let lastError = null;

async function tick() {
  try {
    lastCycle = { at: new Date().toISOString(), ...(await runCycle()) };
    lastError = null;
  } catch (err) {
    lastError = { at: new Date().toISOString(), message: err.message };
    console.error('[worker] cycle failed:', err.message);
  }
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed', { allow: 'GET, HEAD' });
  const url = new URL(req.url, 'http://x');

  if (url.pathname === '/health') {
    return send(res, lastError ? 503 : 200, JSON.stringify({ ok: !lastError, lastCycle, lastError }), { 'content-type': 'application/json' });
  }

  // /tibfox.png, /@tibfox.png and /u/tibfox.png all work; forum pasters type all three.
  const m = url.pathname.match(/^\/(?:u\/)?@?([a-z0-9.-]+)\.png$/i);
  if (!m) return send(res, 404, 'not found');
  const account = m[1].toLowerCase();
  if (!HIVE_ACCOUNT_RE.test(account)) return send(res, 404, 'not found');

  const file = store.pngPath(account);
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    // Not drawn yet: a fresh uploader is drawn now (see renderOnDemand).
    if (await renderOnDemand(account)) {
      try { st = fs.statSync(file); } catch { /* fall through to 404 */ }
    }
  }
  if (!st) {
    // Short: an account that starts uploading should not stay a cached 404.
    return send(res, 404, 'no banner for this account', { 'cache-control': 'public, max-age=60' });
  }

  const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
  const headers = {
    'content-type': 'image/png',
    // Short: the image is supposed to change. Proxies revalidate cheaply via the ETag.
    'cache-control': 'public, max-age=600, stale-while-revalidate=3600',
    etag,
    'last-modified': st.mtime.toUTCString(),
    'access-control-allow-origin': '*',
    'x-content-type-options': 'nosniff',
  };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(200, { ...headers, 'content-length': st.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`[banners] listening on ${HOST}:${PORT}, refresh every ${POLL_MS / 1000}s, data in ${store.DATA_DIR}`);
  tick();
  setInterval(tick, POLL_MS);
});
