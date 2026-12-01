/**
 * LP Lens — server.
 * Serves the static frontend and proxies CoinGecko API calls so the API key
 * stays server-side (never in frontend code, never logged).
 *
 * Env: COINGECKO_API_KEY (required), PORT (default 3000)
 */
const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const API_BASE = 'https://pro-api.coingecko.com/api/v3';
const API_KEY = process.env.COINGECKO_API_KEY || '';

// Tiny in-memory cache: 30s per URL, to stay well under rate limits.
const cache = new Map(); // url -> { at, status, body }
const CACHE_MS = 30 * 1000;

app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/coingecko/*', async (req, res) => {
  const upstreamPath = '/' + req.params[0];
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  const url = API_BASE + upstreamPath + qs;

  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return res.status(hit.status).type('application/json').send(hit.body);
  }

  try {
    const r = await fetch(url, {
      headers: { 'x-cg-pro-api-key': API_KEY, accept: 'application/json' },
    });
    const body = await r.text();
    cache.set(url, { at: Date.now(), status: r.status, body });
    return res.status(r.status).type('application/json').send(body);
  } catch (err) {
    return res.status(502).json({ error: 'upstream_unreachable' });
  }
});

app.get('/api/health', (req, res) => res.json({ ok: true, keyConfigured: Boolean(API_KEY) }));

module.exports = app;
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`LP Lens listening on http://localhost:${PORT}`);
  });
}
