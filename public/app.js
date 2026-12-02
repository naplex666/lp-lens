/* LP Lens frontend — vanilla JS. All CoinGecko calls go through the same-origin
 * proxy (/api/coingecko/*); the API key never reaches the browser.
 * Scores, labels and decisions are computed by LP Lens, not CoinGecko fields. */

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const fmtUSD = (n) => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const fmtPct = (n) => (n * 100).toFixed(2) + '%';
const fmtNum = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

function setStatus(msg, isErr) {
  statusEl.textContent = msg || '';
  statusEl.classList.toggle('err', !!isErr);
}

async function cg(path) {
  // Primary: same-origin proxy (uses the server's Analyst key).
  // Fallback: public CoinGecko API (no key) so the GitHub Pages demo works
  // without a server — free-tier endpoints only; Analyst-only calls
  // (megafilter, top holders) degrade gracefully with a clear error.
  const cached = cgCache.get(path);
  if (cached && Date.now() - cached.at < 30000) return cached.body;
  const r = await fetch('/api/coingecko' + path);
  if (r.ok) {
    const body = await r.json();
    cgCache.set(path, { at: Date.now(), body });
    return body;
  }
  try {
    const pub = await fetch('https://api.coingecko.com/api/v3' + path);
    if (pub.ok) {
      const body = await pub.json();
      cgCache.set(path, { at: Date.now(), body });
      return body;
    }
  } catch (e) { /* fall through to the proxy error below */ }
  const t = await r.text().catch(() => '');
  let msg = 'CoinGecko API error ' + r.status;
  try { const j = JSON.parse(t); if (j.status && j.status.error_message) msg += ': ' + j.status.error_message; } catch (e) {}
  throw new Error(msg);
}
const cgCache = new Map();

// Defensive deep search: find first key matching /re/ anywhere in an object.
function deepFind(obj, re, depth) {
  if (obj == null || depth > 4) return undefined;
  if (Array.isArray(obj)) {
    for (const v of obj) { const f = deepFind(v, re, depth + 1); if (f !== undefined) return f; }
    return undefined;
  }
  if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (re.test(k)) return v;
      const f = deepFind(v, re, depth + 1);
      if (f !== undefined) return f;
    }
  }
  return undefined;
}

function mintOf(rel) {
  const id = rel && rel.data && rel.data.id;
  return id ? String(id).split('_').slice(1).join('_') : null;
}

let pools = [];
let selected = null;

async function loadPools() {
  setStatus('Loading trending Solana pools…');
  try {
    const [trend, mega] = await Promise.all([
      cg('/onchain/networks/solana/trending_pools?include=base_token,quote_token,dex&duration=24h&page=1'),
      // Megafilter needs an Analyst key; on the keyless public demo it
      // fails and trending pools alone are enough.
      cg('/onchain/pools/megafilter?networks=solana&reserve_in_usd_min=10000&checks=good_gt_score&page=1').catch(() => ({ data: [] })),
    ]);
    const seen = new Map();
    for (const p of [...(trend.data || []), ...(mega.data || [])]) {
      if (p && p.id && !seen.has(p.id)) seen.set(p.id, p);
    }
    pools = [...seen.values()].slice(0, 24);
    renderPools();
    setStatus(`Loaded ${pools.length} Solana pools. Pick one, or paste a pool address.`);
  } catch (e) {
    setStatus('Could not load pools: ' + e.message + ' — check the server has a valid COINGECKO_API_KEY in .env, then refresh.', true);
    $('poolList').innerHTML = '<p class="muted">Pool list unavailable.</p>';
  }
}

function renderPools() {
  $('poolList').innerHTML = pools.map((p, i) => {
    const a = p.attributes || {};
    const vol = a.volume_usd && a.volume_usd.h24;
    return `<div class="pool" data-i="${i}">
      <b>${esc(a.name || p.id)}</b>
      <div class="nums">Liquidity ${fmtUSD(a.reserve_in_usd || 0)}<br>
      24h volume ${fmtUSD(vol || 0)} · 24h ${a.price_change_percentage && a.price_change_percentage.h24 != null ? Number(a.price_change_percentage.h24).toFixed(2) + '%' : '—'}</div>
    </div>`;
  }).join('');
  document.querySelectorAll('.pool').forEach(el => el.addEventListener('click', () => {
    document.querySelectorAll('.pool').forEach(x => x.classList.remove('sel'));
    el.classList.add('sel');
    selected = pools[Number(el.dataset.i)];
    analyseSelected();
  }));
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// Re-analyse live when the inputs change (lookback / deposit / fee tier).
['window', 'deposit', 'feeTier'].forEach(id => $(id).addEventListener('change', () => { if (selected) analyseSelected(); }));

$('loadPoolBtn').addEventListener('click', () => {
  const addr = $('poolAddress').value.trim();
  if (!addr) { setStatus('Paste a Solana pool address first, or pick a trending pool.', true); return; }
  selected = { id: 'solana_' + addr, attributes: { name: addr.slice(0, 8) + '…' + addr.slice(-4), reserve_in_usd: null }, relationships: {} };
  analyseSelected();
});

async function analyseSelected() {
  if (!selected) return;
  const days = Number($('window').value);
  const deposit = Number($('deposit').value) || 1000;
  const feeTier = Number($('feeTier').value);
  const poolAddr = String(selected.id).split('_').slice(1).join('_');
  const a = selected.attributes || {};
  setStatus('Fetching pool history and token safety data…');
  $('result').classList.add('hidden');

  try {
    const ohlcv = await cg(`/onchain/networks/solana/pools/${poolAddr}/ohlcv/day?aggregate=1&limit=${days + 1}`);
    const candles = (ohlcv.data && ohlcv.data.attributes && ohlcv.data.attributes.ohlcv_list) || [];
    if (candles.length < 2) throw new Error('Not enough price history for this pool (needs 2+ daily candles).');

    const baseMint = mintOf(selected.relationships && selected.relationships.base_token);
    const quoteMint = mintOf(selected.relationships && selected.relationships.quote_token);
    let baseInfo = null, quoteInfo = null, holders = [];
    if (baseMint) {
      const [bi, th] = await Promise.all([
        cg(`/onchain/networks/solana/tokens/${baseMint}/info`).catch(() => null),
        cg(`/onchain/networks/solana/tokens/${baseMint}/top_holders`).catch(() => null),
      ]);
      baseInfo = bi && bi.data ? bi.data.attributes || {} : {};
      const hd = th && th.data;
      holders = Array.isArray(hd) ? hd : (hd && hd.attributes && (hd.attributes.top_holders || hd.attributes.holders)) || [];
    }
    if (quoteMint) {
      const qi = await cg(`/onchain/networks/solana/tokens/${quoteMint}/info`).catch(() => null);
      quoteInfo = qi && qi.data ? qi.data.attributes || {} : {};
    }

    renderResult({ candles, days, deposit, feeTier, poolAddr, baseMint, quoteMint, baseInfo, quoteInfo, holders, poolAttrs: a });
    setStatus('Done. ' + (baseInfo && baseInfo.name ? 'Base token: ' + baseInfo.name + '.' : ''));
  } catch (e) {
    setStatus('Analysis failed: ' + e.message, true);
  }
}

function renderResult(d) {
  const holders = d.holders || [];
  // CoinGecko returns OHLCV newest-first; sort oldest-first so the price
  // ratio runs start -> end (verified live 2 Des 2026).
  const closes = d.candles.map(c => ({ t: c[0] * 1000, close: Number(c[4]) })).filter(c => c.close > 0).sort((a, b) => a.t - b.t);
  const first = closes[0].close, last = closes[closes.length - 1].close;
  const r = last / first; // price ratio over the window
  const D = d.deposit, days = closes.length - 1 || 1;

  // 50/50 split at start. HODL = (D/2)(r+1). LP value = D*sqrt(r). IL = LP/HODL - 1.
  const hodlEnd = (D / 2) * (r + 1);
  const lpEnd = D * Math.sqrt(r);
  const il = lpEnd / hodlEnd - 1;

  const vol24 = Number((d.poolAttrs.volume_usd && d.poolAttrs.volume_usd.h24) || 0);
  const reserve = Number(d.poolAttrs.reserve_in_usd || 0);
  const share = reserve > 0 ? D / reserve : 0;
  const dailyFee = vol24 * d.feeTier * share;
  const feesWindow = dailyFee * days;
  const apr = D > 0 ? (dailyFee / D) * 365 : 0;
  const netVsHodl = (lpEnd + feesWindow) - hodlEnd;
  const netVsDeposit = (lpEnd + feesWindow) - D;

  // Volatility: std dev of daily log returns.
  const rets = [];
  for (let i = 1; i < closes.length; i++) rets.push(Math.log(closes[i].close / closes[i - 1].close));
  const mean = rets.reduce((s, x) => s + x, 0) / Math.max(rets.length, 1);
  const vol = Math.sqrt(rets.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(rets.length, 1));

  $('poolName').textContent = (d.poolAttrs.name || d.poolAddr) + ' — ' + d.days + 'd lookback';
  $('poolMeta').textContent = `Pool ${d.poolAddr} · Liquidity ${reserve ? fmtUSD(reserve) : '—'} · 24h volume ${fmtUSD(vol24)} · Price ratio ${r.toFixed(4)}× (${fmtPct(r - 1)})`;

  const kpis = [
    ['Impermanent loss', fmtPct(il), il < 0 ? 'neg' : 'pos', `LP is ${fmtUSD(lpEnd)} vs HODL ${fmtUSD(hodlEnd)}`],
    ['Est. fees (' + days + 'd)', fmtUSD(feesWindow), '', `APR ≈ ${fmtPct(apr)} at ${fmtPct(d.feeTier)} fee tier`],
    ['Net vs HODL', fmtUSD(netVsHodl), netVsHodl < 0 ? 'neg' : 'pos', 'fees minus IL'],
    ['Net vs deposit', fmtUSD(netVsDeposit), netVsDeposit < 0 ? 'neg' : 'pos', `final ≈ ${fmtUSD(lpEnd + feesWindow)}`],
  ];
  $('kpis').innerHTML = kpis.map(([k, v, cls, dd]) =>
    `<div class="kpi"><div class="k">${k}</div><div class="v ${cls}">${v}</div><div class="d">${dd}</div></div>`).join('');

  drawChart(closes, D, dailyFee);

  // ---- Risk flags ----
  // CoinGecko returns mint/freeze authority as "no" when revoked — a
  // non-empty string is NOT "active". Active = a real authority value
  // (an address, true, "yes"). Verified live 2 Des 2026.
  const authorityActive = (v) => {
    if (v === true) return true;
    if (typeof v !== 'string') return Boolean(v);
    return !['no', 'none', 'null', 'false', '', 'disabled', 'revoked'].includes(v.trim().toLowerCase());
  };
  const risks = [];
  const gt = d.baseInfo ? (d.baseInfo.gt_score ?? deepFind(d.baseInfo, /gt_score/i)) : undefined;
  const mintAuth = d.baseInfo ? authorityActive(d.baseInfo.mint_authority ?? deepFind(d.baseInfo, /mint_author/i)) : false;
  const freezeAuth = d.baseInfo ? authorityActive(d.baseInfo.freeze_authority ?? deepFind(d.baseInfo, /freeze_author/i)) : false;
  const top1 = holders.length && holders[0] ? Number(holders[0].percent ?? holders[0].percentage ?? holders[0].share ?? 0) : null;
  const top1Pct = top1 != null && top1 <= 1 && top1 > 0 ? top1 * 100 : top1; // normalise 0-1 to %
  const createdAt = d.poolAttrs.pool_created_at ? new Date(d.poolAttrs.pool_created_at) : null;
  const ageDays = createdAt ? (Date.now() - createdAt.getTime()) / 864e5 : null;

  if (reserve && reserve < 50000) risks.push(['bad', `Low liquidity — ${fmtUSD(reserve)} in the pool. A $${fmtUSD(D)} deposit is ${(share * 100).toFixed(2)}% of the pool; exits can move the price.`]);
  else if (reserve) risks.push(['ok', `Liquidity ${fmtUSD(reserve)} — deposit is ${(share * 100).toFixed(2)}% of the pool.`]);
  if (top1Pct != null && top1Pct > 20) risks.push(['bad', `Concentrated holders — top holder owns ${top1Pct.toFixed(1)}% of supply.`]);
  else if (top1Pct != null) risks.push(['ok', `Top holder owns ${top1Pct.toFixed(1)}% of supply.`]);
  if (mintAuth) risks.push(['bad', 'Mint authority still active — new tokens can be minted.']);
  else risks.push(['ok', 'Mint authority not reported as active.']);
  if (freezeAuth) risks.push(['bad', 'Freeze authority still active — tokens can be frozen.']);
  else risks.push(['ok', 'Freeze authority not reported as active.']);
  if (gt != null && Number(gt) < 50) risks.push(['warn', `Low GT score (${gt}) — CoinGecko trust score below 50.`]);
  else if (gt != null) risks.push(['ok', `GT score ${Number(gt).toFixed(1)}.`]);
  if (ageDays != null && ageDays < 7) risks.push(['warn', `Very new pool — created ${ageDays.toFixed(1)} days ago.`]);
  if (vol > 0.10) risks.push(['warn', `High volatility — daily moves average ${(vol * 100).toFixed(1)}% (std dev of log returns).`]);
  else risks.push(['ok', `Volatility moderate — daily moves average ${(vol * 100).toFixed(1)}%.`]);
  if (!risks.length) risks.push(['ok', 'No red flags found in the data checked.']);
  $('risks').innerHTML = risks.map(([c, t]) => `<li class="${c}">${esc(t)}</li>`).join('');

  $('formula').textContent =
    `Deposit ${fmtUSD(D)} split 50/50 at start price ${first.toFixed(6)} → end price ${last.toFixed(6)} (ratio ${r.toFixed(4)}×)\n` +
    `HODL value = (D/2)·(r+1) = ${fmtUSD(hodlEnd)}\n` +
    `LP value   = D·√r = ${fmtUSD(lpEnd)}   →   IL = LP/HODL − 1 = ${fmtPct(il)}\n` +
    `Daily fees = 24h volume (${fmtUSD(vol24)}) × fee tier (${fmtPct(d.feeTier)}) × your share (${(share * 100).toFixed(4)}%) = ${fmtUSD(dailyFee)}/day\n` +
    `Fees over ${days}d = ${fmtUSD(feesWindow)} → APR ≈ ${fmtPct(apr)}\n` +
    `Net vs HODL = (LP + fees) − HODL = ${fmtUSD(netVsHodl)}`;
  $('result').classList.remove('hidden');
}

function drawChart(closes, D, dailyFee) {
  const cv = $('chart');
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height, pad = 36;
  ctx.clearRect(0, 0, W, H);
  const first = closes[0].close;
  const seriesLP = closes.map((c, i) => D * Math.sqrt(c.close / first) + dailyFee * i);
  const seriesH = closes.map((c) => (D / 2) * (c.close / first + 1));
  const all = [...seriesLP, ...seriesH];
  const min = Math.min(...all), max = Math.max(...all);
  const span = (max - min) || 1;
  const X = (i) => pad + (i / (closes.length - 1)) * (W - pad * 2);
  const Y = (v) => H - pad - ((v - min) / span) * (H - pad * 2);
  ctx.strokeStyle = '#30363d'; ctx.beginPath();
  ctx.moveTo(pad, pad); ctx.lineTo(pad, H - pad); ctx.lineTo(W - pad, H - pad); ctx.stroke();
  ctx.fillStyle = '#9da7b3'; ctx.font = '12px system-ui';
  ctx.fillText(fmtUSD(max), 4, pad + 4); ctx.fillText(fmtUSD(min), 4, H - pad);
  const line = (series, color) => {
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
    series.forEach((v, i) => i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)));
    ctx.stroke();
  };
  line(seriesH, '#9da7b3');
  line(seriesLP, '#3fb950');
  ctx.fillStyle = '#9da7b3'; ctx.fillText('— HODL', pad, 16);
  ctx.fillStyle = '#3fb950'; ctx.fillText('— LP + est. fees', pad + 70, 16);
}

loadPools();
