// Token Radar dashboard — renders window.RADAR (written by main.ts into ../data.js).
// No network, no framework: plain DOM + inline SVG charts.
(function () {
  'use strict';
  var R = window.RADAR;
  if (!R) { document.body.innerHTML = '<p style="padding:24px">data.js missing — run main.ts first.</p>'; return; }

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };

  function fmtUsd(n) {
    if (n == null || !isFinite(n)) return '—';
    var a = Math.abs(n);
    if (a >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function fmtPct(n) {
    if (n == null) return '<span class="flat">—</span>';
    var cls = n > 0.05 ? 'up' : n < -0.05 ? 'down' : 'flat';
    var sign = n > 0 ? '+' : '';
    return '<span class="' + cls + '">' + sign + n.toFixed(1) + '%</span>';
  }
  function fmtMult(n) { return n.toFixed(2) + '×'; }

  // ---------- header + stats ----------
  $('snapshot-meta').innerHTML =
    'snapshot <b>' + esc(R.as_of) + '</b> · source <b>' + esc(R.source) + '</b><br>' +
    'watchlist floor <b>' + fmtUsd(R.floor_usd) + '</b> TVL · model <b>' + esc(R.model_version) + '</b>';
  $('model-version').textContent = R.model_version;

  var S = R.summary;
  var topCat = R.categories.filter(function (c) { return c.source === 'category'; })
    .sort(function (a, b) { return b.median - a.median; })[0];
  $('stats').innerHTML = [
    ['Protocols tracked', S.protocols_total, 'in the sealed snapshot'],
    ['On the board', S.board_size, S.watchlist_size + ' watchlist + ' + S.early_size + ' early radar'],
    ['Total implied value', fmtUsd(S.total_implied_usd), 'sum across the board'],
    ['Median multiple', fmtMult(S.median_multiple), 'mcap/TVL over ' + S.comps_total + ' token-bearing peers'],
    ['Richest category', topCat ? fmtMult(topCat.median) : '—', topCat ? esc(topCat.category) + ' · n=' + topCat.n : ''],
  ].map(function (s) {
    return '<div class="stat"><div class="stat-label">' + s[0] + '</div><div class="stat-value">' + s[1] + '</div><div class="stat-sub">' + s[2] + '</div></div>';
  }).join('');

  // ---------- charts ----------
  (function multiplesChart() {
    var cats = R.categories.filter(function (c) { return c.source === 'category'; })
      .sort(function (a, b) { return b.median - a.median; }).slice(0, 10);
    var max = Math.max.apply(null, cats.map(function (c) { return c.q3; }).concat([0.1]));
    $('chart-multiples').innerHTML = cats.map(function (c) {
      var q1 = (c.q1 / max * 100).toFixed(1), q3 = (c.q3 / max * 100).toFixed(1), med = (c.median / max * 100).toFixed(1);
      return '<div class="bar-row"><span class="bar-label" title="' + esc(c.category) + '">' + esc(c.category) + '</span>' +
        '<span class="bar-track"><span class="bar-iqr" style="left:' + q1 + '%;width:' + Math.max(q3 - q1, 1) + '%"></span>' +
        '<span class="bar-med" style="left:calc(' + med + '% - 1px)"></span></span>' +
        '<span class="bar-val">' + fmtMult(c.median) + ' <span class="n">n=' + c.n + '</span></span></div>';
    }).join('') + '<p style="color:var(--faint);font-size:11px;margin:8px 0 0">Bar = interquartile range of peer multiples · tick = trimmed median used by the model</p>';
  })();

  (function scatterChart() {
    var W = 520, H = 196, P = 34;
    var rows = R.rows.filter(function (r) { return r.tvl_usd > 0 && r.implied_value_usd > 0; });
    var lx = rows.map(function (r) { return Math.log10(r.tvl_usd); });
    var ly = rows.map(function (r) { return Math.log10(r.implied_value_usd); });
    var x0 = Math.min.apply(null, lx), x1 = Math.max.apply(null, lx);
    var y0 = Math.min.apply(null, ly), y1 = Math.max.apply(null, ly);
    var X = function (v) { return P + (v - x0) / (x1 - x0) * (W - P - 10); };
    var Y = function (v) { return H - P + 8 - (v - y0) / (y1 - y0) * (H - P - 16); };
    var grid = '';
    [6, 7, 8, 9, 10].forEach(function (e) {
      if (e < x0 || e > x1) return;
      grid += '<line x1="' + X(e) + '" y1="8" x2="' + X(e) + '" y2="' + (H - P + 8) + '" stroke="#1c2a42" stroke-width="1"/>' +
        '<text x="' + X(e) + '" y="' + (H - 10) + '" fill="#54687f" font-size="10" text-anchor="middle" font-family="monospace">$' + (e >= 9 ? Math.pow(10, e - 9) + 'B' : Math.pow(10, e - 6) + 'M') + '</text>';
    });
    [6, 7, 8, 9].forEach(function (e) {
      if (e < y0 || e > y1) return;
      grid += '<line x1="' + P + '" y1="' + Y(e) + '" x2="' + (W - 10) + '" y2="' + Y(e) + '" stroke="#1c2a42" stroke-width="1"/>' +
        '<text x="' + (P - 5) + '" y="' + (Y(e) + 3) + '" fill="#54687f" font-size="10" text-anchor="end" font-family="monospace">$' + (e >= 9 ? '1B' : Math.pow(10, e - 6) + 'M') + '</text>';
    });
    var dots = rows.map(function (r) {
      var c = r.tier === 'watchlist' ? '#f5b84c' : '#2ee6a8';
      return '<circle cx="' + X(Math.log10(r.tvl_usd)).toFixed(1) + '" cy="' + Y(Math.log10(r.implied_value_usd)).toFixed(1) + '" r="2.6" fill="' + c + '" fill-opacity="0.75"><title>' + esc(r.name) + ' — TVL ' + fmtUsd(r.tvl_usd) + ', implied ' + fmtUsd(r.implied_value_usd) + '</title></circle>';
    }).join('');
    var top = R.rows[0];
    var label = top ? '<text x="' + Math.min(X(Math.log10(top.tvl_usd)) + 8, W - 130) + '" y="' + (Y(Math.log10(top.implied_value_usd)) - 6) + '" fill="#dbe6f4" font-size="11" font-family="monospace">#1 ' + esc(top.name) + '</text>' : '';
    $('chart-scatter').innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Scatter plot of implied value against TVL">' + grid + dots + label + '</svg>' +
      '<p style="color:var(--faint);font-size:11px;margin:4px 0 0"><span style="color:#f5b84c">●</span> watchlist &nbsp;<span style="color:#2ee6a8">●</span> early radar · slope &lt; 1 shows the 0.8 elasticity</p>';
  })();

  // ---------- filters + table ----------
  var state = { search: '', category: 'all', chain: 'all', tier: 'all', minTvl: 5e6, sortKey: 'rank', sortDir: 1 };
  var maxImpl = Math.max.apply(null, R.rows.map(function (r) { return r.implied_value_usd; }));

  var catSel = $('f-category');
  var cats = Array.from(new Set(R.rows.map(function (r) { return r.category || 'Other'; }))).sort();
  catSel.innerHTML = '<option value="all">All categories</option>' + cats.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join('');
  var chainSel = $('f-chain');
  var chainCount = {};
  R.rows.forEach(function (r) { r.chains.forEach(function (c) { chainCount[c] = (chainCount[c] || 0) + 1; }); });
  var chains = Object.keys(chainCount).sort(function (a, b) { return chainCount[b] - chainCount[a]; });
  chainSel.innerHTML = '<option value="all">All chains</option>' + chains.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + ' (' + chainCount[c] + ')</option>'; }).join('');

  function sortVal(r, key) {
    if (key === 'multiple') return r.model.multiple;
    if (key === 'name' || key === 'category') return (r[key] || '').toLowerCase();
    var v = r[key];
    return v == null ? -Infinity : v;
  }

  function visibleRows() {
    var q = state.search.trim().toLowerCase();
    var rows = R.rows.filter(function (r) {
      if (state.category !== 'all' && (r.category || 'Other') !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (state.tier !== 'all' && r.tier !== state.tier) return false;
      if (r.tvl_usd < state.minTvl) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    rows.sort(function (a, b) {
      var va = sortVal(a, state.sortKey), vb = sortVal(b, state.sortKey);
      if (va < vb) return -state.sortDir;
      if (va > vb) return state.sortDir;
      return a.rank - b.rank;
    });
    return rows;
  }

  function renderBoard() {
    var rows = visibleRows();
    $('result-count').textContent = rows.length + ' of ' + R.rows.length + ' protocols';
    $('board-body').innerHTML = rows.map(function (r) {
      var chips = r.chains.slice(0, 3).map(function (c) { return '<span class="chip">' + esc(c) + '</span>'; }).join('') +
        (r.chains.length > 3 ? '<span class="chip">+' + (r.chains.length - 3) + '</span>' : '');
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.rank <= 3 ? ' class="rank-top"' : '') + '>' +
        '<td class="num">' + r.rank + '</td>' +
        '<td><span class="proto-name">' + esc(r.name) + '</span><br><span class="proto-slug">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || 'Other') + '</td>' +
        '<td><div class="chain-chips">' + chips + '</div></td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="num">' + fmtPct(r.change_7d) + '</td>' +
        '<td class="num"><b>' + fmtUsd(r.implied_value_usd) + '</b><div class="impl-bar" style="width:' + Math.max(r.implied_value_usd / maxImpl * 100, 2).toFixed(1) + '%"></div></td>' +
        '<td class="num">' + r.implied_ratio.toFixed(2) + '</td>' +
        '<td class="num">' + fmtMult(r.model.multiple) + '</td>' +
        '<td><span class="tier tier-' + r.tier + '">' + (r.tier === 'watchlist' ? 'Watchlist' : 'Early radar') + '</span></td>' +
        '</tr>';
    }).join('');
    $('board-note').textContent = 'Click any row for the full valuation breakdown, comparables, and farm plan. Implied value is a ranking device built from peer multiples — not a price prediction.';
    document.querySelectorAll('#board-table th.sortable').forEach(function (th) {
      th.classList.toggle('sorted-asc', th.dataset.sort === state.sortKey && state.sortDir === 1);
      th.classList.toggle('sorted-desc', th.dataset.sort === state.sortKey && state.sortDir === -1);
    });
  }

  $('f-search').addEventListener('input', function (e) { state.search = e.target.value; renderBoard(); });
  catSel.addEventListener('change', function (e) { state.category = e.target.value; renderBoard(); });
  chainSel.addEventListener('change', function (e) { state.chain = e.target.value; renderBoard(); });
  $('f-tier').addEventListener('change', function (e) { state.tier = e.target.value; renderBoard(); });
  $('f-tvl').addEventListener('input', function (e) {
    var v = Number(e.target.value) / 100;
    state.minTvl = Math.round(5e6 * Math.pow(2000, v));
    $('f-tvl-label').textContent = fmtUsd(state.minTvl);
    renderBoard();
  });
  document.querySelectorAll('#board-table th.sortable').forEach(function (th) {
    th.addEventListener('click', function () {
      var key = th.dataset.sort;
      if (state.sortKey === key) state.sortDir = -state.sortDir;
      else { state.sortKey = key; state.sortDir = (key === 'name' || key === 'category' || key === 'rank') ? 1 : -1; }
      renderBoard();
    });
  });

  // ---------- detail modal ----------
  function factorBar(name, value, note) {
    var pct = Math.min(Math.abs(value - 1) / 0.4 * 100, 100);
    var left = value >= 1 ? 50 : 50 - pct / 2;
    var width = Math.max(pct / 2, 1.5);
    return '<div class="factor"><div class="factor-head"><span class="fname">' + name + '</span><span class="fval">×' + value.toFixed(3) + '</span></div>' +
      '<div class="factor-track"><div class="factor-fill' + (value < 1 ? ' neg' : '') + '" style="left:' + left + '%;width:' + width + '%"></div></div>' +
      '<div class="factor-note">' + note + '</div></div>';
  }

  function openDetail(slug) {
    var r = R.rows.find(function (x) { return x.slug === slug; });
    if (!r) return;
    var m = r.model;
    var ageTxt = r.age_days == null ? 'listing date not recorded' : r.age_days + ' days (' + (r.age_days / 365).toFixed(1) + ' yrs)';
    var comps = r.comps.map(function (c) {
      return '<tr><td>' + esc(c.name) + '</td><td class="num">' + fmtUsd(c.tvl_usd) + '</td><td class="num">' + fmtUsd(c.mcap_usd) + '</td><td class="num"><b>' + fmtMult(c.multiple) + '</b></td></tr>';
    }).join('');
    var steps = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    $('modal-content').innerHTML =
      '<div class="modal-head"><span class="rank-badge">#' + r.rank + '</span><h2 id="modal-title">' + esc(r.name) + '</h2>' +
      '<span class="tier tier-' + r.tier + '">' + (r.tier === 'watchlist' ? 'Watchlist' : 'Early radar') + '</span></div>' +
      '<div class="modal-sub"><span class="mono">' + esc(r.slug) + '</span> · ' + esc(r.category || 'Other') + ' · ' + esc(r.chains.join(', ') || 'chain not recorded') + '</div>' +
      '<div class="detail-grid">' +
        '<div><h3>Snapshot metrics</h3>' +
          '<div class="kv"><span class="k">TVL</span><span class="v">' + fmtUsd(r.tvl_usd) + '</span></div>' +
          '<div class="kv"><span class="k">7-day change</span><span class="v">' + fmtPct(r.change_7d) + '</span></div>' +
          '<div class="kv"><span class="k">Age</span><span class="v">' + ageTxt + '</span></div>' +
          '<div class="kv"><span class="k">Chains</span><span class="v">' + r.chains.length + '</span></div>' +
          '<div class="kv"><span class="k">Implied value</span><span class="v"><b>' + fmtUsd(r.implied_value_usd) + '</b></span></div>' +
          '<div class="kv"><span class="k">Implied range (peer IQR)</span><span class="v">' + fmtUsd(m.implied_low_usd) + ' – ' + fmtUsd(m.implied_high_usd) + '</span></div>' +
          '<div class="kv"><span class="k">Implied / TVL</span><span class="v">' + r.implied_ratio.toFixed(2) + '</span></div>' +
        '</div>' +
        '<div><h3>Valuation breakdown</h3>' +
          '<div class="kv"><span class="k">Category multiple</span><span class="v"><b>' + fmtMult(m.multiple) + '</b></span></div>' +
          '<div class="kv"><span class="k">Peer set</span><span class="v">' + (m.multiple_source === 'category' ? esc(r.category || 'category') : 'global fallback') + ' · n=' + m.comps_n + '</span></div>' +
          '<div class="kv"><span class="k">Peer IQR</span><span class="v">' + fmtMult(m.comps_q1) + ' – ' + fmtMult(m.comps_q3) + '</span></div>' +
          '<div class="kv"><span class="k">Elasticity base (TVL^0.8)</span><span class="v">' + fmtUsd(m.elasticity_base_usd) + '</span></div>' +
          factorBar('Momentum (7d, tanh-bounded)', m.momentum_factor, r.change_7d == null ? 'No 7d change recorded — neutral factor.' : '7d change ' + (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%, dampened through tanh so one week cannot dominate.') +
          factorBar('Launch optionality (age)', m.launch_factor, 'Younger protocols carry more unlaunched-token upside; the premium decays with a 540-day constant.') +
          factorBar('Chain breadth', m.chain_factor, '+2% per chain beyond the first, capped at +10% — multi-chain reach widens the future holder base.') +
        '</div>' +
      '</div>' +
      '<div class="farm"><h3>Comparables — token-bearing peers behind the multiple</h3>' +
      '<table class="comp-table"><thead><tr><th>Peer</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">mcap/TVL</th></tr></thead><tbody>' + comps + '</tbody></table></div>' +
      '<div class="farm"><h3>Farm plan</h3><ol>' + steps + '</ol></div>' +
      '<div class="token-note">This snapshot records no token for ' + esc(r.name) + ' on DefiLlama (no market cap, CoinGecko id, or symbol). That is an index record, not proof the protocol has no token anywhere — always verify on the protocol\'s own site before farming.</div>';
    $('modal-backdrop').hidden = false;
  }

  function closeDetail() { $('modal-backdrop').hidden = true; }
  $('board-body').addEventListener('click', function (e) {
    var tr = e.target.closest('tr[data-slug]');
    if (tr) openDetail(tr.dataset.slug);
  });
  $('modal-close').addEventListener('click', closeDetail);
  $('modal-backdrop').addEventListener('click', function (e) { if (e.target === e.currentTarget) closeDetail(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDetail(); });

  renderBoard();

  // Screenshot / deep-link hooks: ?cat=Lending, ?tier=watchlist, ?detail=<slug>
  var params = new URLSearchParams(location.search);
  if (params.get('cat')) { state.category = params.get('cat'); catSel.value = state.category; renderBoard(); }
  if (params.get('tier')) { state.tier = params.get('tier'); $('f-tier').value = state.tier; renderBoard(); }
  if (params.get('detail')) openDetail(params.get('detail'));
})();
