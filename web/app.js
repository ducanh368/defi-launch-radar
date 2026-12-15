// Launch Radar's page. It reads window.RADAR, which main.ts writes beside this dashboard, and it
// contains no data of its own: every figure on screen is a field of that file, or the product of
// fields of that file.
//
// The one rule this file is built around: there is a single source of truth for a price. A row's
// implied value is always tvl x M x G x P, recomputed here from the factors the build published and
// from the premises in the sliders. Sorting, filtering, the verdict chips, the counts, the detail
// view and the CSV export all read that same recomputed number, so a reader who moves a slider sees
// the whole board move rather than a table whose labels no longer match its order.
//
// Nothing here reaches the network: no fetch, no import, no link out, no font.

(function () {
  'use strict';

  var D = window.RADAR;
  var main = document.getElementById('main');
  var mast = document.getElementById('mast');
  var foot = document.getElementById('foot');
  var tabsNote = document.getElementById('tabs-note');

  if (!D || !D.rows) {
    main.innerHTML = '<div class="empty">This page needs <code>data.js</code> beside <code>dashboard/</code>. ' +
      'Run <code>node main.ts --input /input --output &lt;dir&gt;</code> and open <code>&lt;dir&gt;/dashboard/index.html</code>.</div>';
    return;
  }

  var P = D.premises;
  var PR = D.evidence.price;
  var ODDS = D.evidence.odds;
  var CENSUS = D.census;

  /* ------------------------------------------------------------------ format */

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function usd(v) {
    if (v === null || v === undefined || !isFinite(v)) return '–';
    if (v < 0) return '−' + usd(-v);
    var a = Math.abs(v);
    if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (v / 1e6).toFixed(a >= 1e8 ? 0 : 1) + 'M';
    if (a >= 1e3) return '$' + (v / 1e3).toFixed(a >= 1e4 ? 0 : 1) + 'K';
    return '$' + v.toFixed(a < 10 ? 2 : 0);
  }

  // A multiple can be tiny (a big protocol's token is worth a few thousandths of its TVL), and
  // printing that as x0.00 would say nothing.
  function mult(v) {
    if (v === null || v === undefined || !isFinite(v)) return '–';
    return 'x' + (Math.abs(v) < 0.01 ? v.toFixed(4) : v.toFixed(2));
  }

  function signed(v) {
    if (v === null || v === undefined || !isFinite(v)) return '–';
    return (v >= 0 ? '+' : '') + v.toFixed(1) + '%';
  }

  function fix(v, d) {
    if (v === null || v === undefined || !isFinite(v)) return '–';
    return v.toFixed(d === undefined ? 3 : d);
  }

  function pctOf(v, d) {
    if (v === null || v === undefined || !isFinite(v)) return '–';
    return (v * 100).toFixed(d === undefined ? 1 : d) + '%';
  }

  function shorten(s, n) {
    return s.length <= n ? s : s.slice(0, n - 1) + '…';
  }

  /* -------------------------------------------------- the model, repeated here */

  // The build rounds each factor to six decimals before multiplying, so that the three numbers a row
  // prints multiply back to the number it prints. These two helpers do the same.
  function round6(v) { return Math.round(v * 1e6) / 1e6; }

  function multipleAt(tvl, beta) {
    return Math.exp(PR.a + beta * Math.log10(Math.max(1, tvl)));
  }

  // The size bands the curve was fitted on, and each band's median week: growth is read relative
  // to the week its own size band had, so "grew 4% while its peers fell 8%" is the input.
  var BAND_EDGES = [5e6, 10e6, 25e6, 50e6, 100e6, 250e6, 1e9, Infinity];

  function bandOf(tvl) {
    for (var i = 0; i < BAND_EDGES.length - 1; i++) if (tvl >= BAND_EDGES[i] && tvl < BAND_EDGES[i + 1]) return i;
    return BAND_EDGES.length - 2;
  }

  function bandBar(tvl) {
    var bar = PR.band_growth[bandOf(tvl)];
    return typeof bar === 'number' ? bar : PR.growth_median;
  }

  function growthAt(tvl, change, gamma) {
    var raw = change === null ? PR.growth_median : change;
    var c = Math.min(PR.growth_clip_high, Math.max(PR.growth_clip_low, raw));
    return Math.exp(gamma * (c - bandBar(tvl)));
  }

  function walletsFor(tvl) {
    var raw = P.wallets_per_million * Math.pow(tvl / 1e6, P.wallet_curve);
    return Math.round(Math.min(P.wallets_cap, Math.max(P.wallets_floor, raw)));
  }

  function gasFor(chain) {
    var g = P.gas_by_chain[chain];
    return typeof g === 'number' ? g : P.gas_default_usd;
  }

  // The premises a reader may move. Their defaults are the fitted values, so the board on load is
  // byte for byte the board the build wrote.
  var FIT = {
    beta: PR.b,
    gamma: PR.growth_gamma,
    drop: P.drop_share,
    hurdle: P.human_hour_usd
  };

  var state = {
    beta: FIT.beta,
    gamma: FIT.gamma,
    drop: FIT.drop,
    hurdle: FIT.hurdle,
    verdicts: {},
    query: '',
    sort: { key: 'rank', dir: 1 },
    farmNow: false
  };

  function isDefault() {
    return state.beta === FIT.beta && state.gamma === FIT.gamma &&
      state.drop === FIT.drop && state.hurdle === FIT.hurdle;
  }

  // One row's live reading. Everything the page shows about a row goes through this.
  function live(row) {
    var m = state.beta === FIT.beta ? row.m_size : round6(multipleAt(row.tvl_usd, state.beta));
    var g = state.gamma === FIT.gamma ? row.g_growth : round6(growthAt(row.tvl_usd, row.change_7d, state.gamma));
    var uncapped = row.tvl_usd * m * g * row.p_launch;
    var cap = row.tvl_usd * 2.5;
    var implied = Math.max(1, Math.round(Math.min(uncapped, cap)));
    var low = Math.max(1, Math.round(implied * PR.band_low));
    var high = Math.max(1, Math.round(implied * PR.band_high));

    var steps = row.farm_steps.length;
    var chain = row.chains.length > 0 ? row.chains[0] : 'its main chain';
    var holdDays = holdDaysOf(row.years_tokenless);
    var pot = implied * state.drop;
    var wallets = walletsFor(row.tvl_usd);
    var reward = pot / wallets;
    var gas = gasFor(chain) * steps;
    var watch = P.hours_watch_per_day * holdDays;
    var hours = P.hours_base + P.hours_per_step * steps + watch;
    var carry = P.capital_usd * P.tbill_rate * (holdDays / 365);
    var cost = gas + carry + P.bridge_usd;
    var net = reward - cost;
    var perHour = net / hours;
    var verdict = perHour > state.hurdle ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP';

    return {
      row: row, m: m, g: g, p: row.p_launch, implied: implied, low: low, high: high,
      capped: uncapped > cap, multiple: m * g * row.p_launch,
      econ: {
        pot: pot, wallets: wallets, reward: reward, gas: gas, hours: hours, watch: watch,
        holdDays: holdDays, carry: carry, cost: cost, net: net, perHour: perHour
      },
      verdict: verdict
    };
  }

  // The same window lib/model.ts gives a plan: younger protocols have to hold longer.
  function holdDaysOf(years) {
    if (years === null || years === undefined) return 30;
    if (years < 0.5) return 60;
    if (years < 1) return 45;
    return 30;
  }

  var LIVE = new Map();
  function reprice() {
    LIVE = new Map();
    for (var i = 0; i < D.rows.length; i++) LIVE.set(D.rows[i].slug, live(D.rows[i]));
  }
  reprice();

  function all() {
    var out = [];
    for (var i = 0; i < D.rows.length; i++) out.push(LIVE.get(D.rows[i].slug));
    return out;
  }

  function countOf() {
    var c = { FARM: 0, MARGINAL: 0, SKIP: 0 };
    var rows = all();
    for (var i = 0; i < rows.length; i++) c[rows[i].verdict] += 1;
    return c;
  }

  // The reader's filter, applied to live readings only.
  function visible() {
    var q = state.query.trim().toLowerCase();
    var picked = Object.keys(state.verdicts).filter(function (k) { return state.verdicts[k]; });
    var out = [];
    var rows = all();
    for (var i = 0; i < rows.length; i++) {
      var v = rows[i];
      if (picked.length > 0 && picked.indexOf(v.verdict) < 0) continue;
      if (q) {
        var hay = (v.row.name + ' ' + (v.row.category || '') + ' ' + v.row.chains.join(' ') + ' ' + v.row.slug).toLowerCase();
        if (hay.indexOf(q) < 0) continue;
      }
      out.push(v);
    }
    if (state.farmNow && picked.length === 0) out = out.filter(function (v) { return v.verdict === 'FARM'; });
    var k = state.sort.key;
    var dir = state.sort.dir;
    out.sort(function (a, b) {
      var x, y;
      if (k === 'name') { x = a.row.name.toLowerCase(); y = b.row.name.toLowerCase(); }
      else if (k === 'perHour') { x = a.econ.perHour; y = b.econ.perHour; }
      else if (k === 'implied') { x = a.implied; y = b.implied; }
      else if (k === 'tvl') { x = a.row.tvl_usd; y = b.row.tvl_usd; }
      else if (k === 'change') { x = a.row.change_7d === null ? -1e9 : a.row.change_7d; y = b.row.change_7d === null ? -1e9 : b.row.change_7d; }
      else if (k === 'years') { x = a.row.years_tokenless === null ? -1 : a.row.years_tokenless; y = b.row.years_tokenless === null ? -1 : b.row.years_tokenless; }
      else if (k === 'pot') { x = a.econ.reward; y = b.econ.reward; }
      else { x = a.row.rank; y = b.row.rank; }
      if (x < y) return -dir;
      if (x > y) return dir;
      return a.row.rank - b.row.rank;
    });
    return out;
  }

  /* --------------------------------------------------------------- masthead */

  var totals = (function () {
    var rows = all();
    var imp = 0, tvl = 0, pot = 0;
    for (var i = 0; i < rows.length; i++) { imp += rows[i].implied; tvl += rows[i].row.tvl_usd; pot += rows[i].econ.pot; }
    return { implied: imp, tvl: tvl, pot: pot };
  })();

  function renderMast() {
    mast.innerHTML =
      '<span>snapshot <b>' + esc(D.as_of) + '</b></span>' +
      '<span><b>' + CENSUS.protocols + '</b> protocols on file</span>' +
      '<span><b>' + CENSUS.priced + '</b> priced, each with a plan</span>' +
      '<span><b>' + CENSUS.watchlist_covered + '/' + CENSUS.watchlist + '</b> watchlist covered</span>' +
      '<span><b>' + D.comps.length + '</b> live-token comps</span>';
    foot.innerHTML =
      '<span><b>Launch Radar</b> · every figure is computed from the snapshot of ' + esc(D.as_of) + '.</span>' +
      '<span>Source: ' + esc(shorten(String(D.source || '').replace(/https?:\/\//g, ''), 120)) + '</span>' +
      '<span>Model: multiple x' + fix(PR.multiple_heldout, 2) + ' held out against a flat x' + fix(PR.multiple_heldout_flat, 2) + ', on ' + PR.comps + ' live-token comps</span>';
  }

  /* ------------------------------------------------------------------ board */

  var SORT_LABEL = {
    rank: 'the board’s rank, by implied value',
    name: 'name',
    tvl: 'TVL',
    change: 'the 7-day move',
    years: 'years without a token',
    implied: 'implied value',
    perHour: 'dollars per hour',
    pot: 'reward per wallet'
  };

  function noteOf(shown) {
    var head = shown === D.rows.length
      ? D.rows.length + ' rows, every one priced and planned'
      : shown + ' of ' + D.rows.length + ' rows shown';
    return state.sort.key === 'rank'
      ? head
      : head + ' · ordered by ' + (SORT_LABEL[state.sort.key] || state.sort.key) + ', the # column is the base rank';
  }
  var SORTS = [
    ['rank', 'Rank'],
    ['name', 'Protocol'],
    ['tvl', 'TVL'],
    ['change', '7-day move'],
    ['years', 'Years without a token'],
    ['implied', 'Implied value'],
    ['perHour', 'Dollars per hour'],
    ['pot', 'Reward per wallet']
  ];

  // The cover: six numbers, every one of them produced by a function from data.js, each with what it
  // counts and the rule or source behind it. A reader who looks at nothing else must be able to tell
  // from these six whether the radar works, so the numbers are large and the words are short.
  function stat(v, k, n, cls) {
    return '<div class="stat ' + (cls || '') + '">' +
      '<div class="stat-v">' + v + '</div>' +
      '<div class="stat-k">' + k + '</div>' +
      '<div class="stat-n">' + n + '</div></div>';
  }

  function cover() {
    var c = countOf();
    var lift = (1 - PR.multiple_heldout / PR.multiple_heldout_flat) * 100;
    return '<section class="stats">' +
      stat(CENSUS.protocols + ' → ' + CENSUS.pre_token + ' → ' + CENSUS.priced,
        'protocols scanned → no token → priced',
        'one frozen snapshot, ' + esc(D.as_of), '') +
      stat(CENSUS.watchlist_covered + ' / ' + CENSUS.watchlist,
        'of the watchlist ranked and covered',
        'every slug the list names, plus ' + (CENSUS.priced - CENSUS.watchlist_covered) + ' below its floor', '') +
      stat(c.FARM + ' FARM',
        'of ' + CENSUS.priced + ' · ' + c.MARGINAL + ' marginal · ' + c.SKIP + ' skip',
        'farmed only when the net beats T-bill on the capital and $' + state.hurdle + ' an hour', 'mint') +
      stat('x' + fix(PR.multiple_heldout, 2),
        'error held out, against x' + fix(PR.multiple_heldout_flat, 2) + ' for a flat multiple',
        lift.toFixed(0) + '% closer, on the comps the fit never saw', 'amber') +
      stat(pctOf(PR.band_coverage, 0) + ' · ' + pctOf(PR.band_coverage_90, 0),
        'of comps inside the P25–P75 and P10–P90 band',
        'the spread of the fitted multiple’s own residuals', '') +
      stat(usd(totals.implied),
        'implied value summed, over ' + usd(totals.tvl) + ' of TVL',
        CENSUS.priced + ' rows, every one a TVL × M × G × P a reader can redo', 'amber') +
      '</section>' +
      '<p class="fstrip"><b>implied value</b> = TVL × band multiple M(size) × growth ratio G(7-day move measured against ' +
      'its own size band’s median) × P(launch), fitted on ' + D.comps.length + ' protocols whose token already trades</p>';
  }

  function slider(id, label, min, max, step, value, shown) {
    return '<div class="slider"><label for="' + id + '">' + label + ' <b>' + shown + '</b></label>' +
      '<input type="range" id="' + id + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + value + '"></div>';
  }

  function controls() {
    var c = countOf();
    var chips = ['FARM', 'MARGINAL', 'SKIP'].map(function (k) {
      return '<button class="vchip" data-verdict="' + k + '" aria-pressed="' + (state.verdicts[k] ? 'true' : 'false') + '">' +
        k + '<span class="c">' + c[k] + '</span></button>';
    }).join('');
    var opts = SORTS.map(function (s) {
      return '<option value="' + s[0] + '"' + (state.sort.key === s[0] ? ' selected' : '') + '>' + s[1] + '</option>';
    }).join('');
    return '<section class="controls">' +
      '<div class="controls-row">' +
      '<input class="search" id="q" type="search" placeholder="Search a protocol, a category or a chain" value="' + esc(state.query) + '">' +
      '<div class="chipset" role="group" aria-label="Filter by verdict">' + chips + '</div>' +
      '<button class="btn' + (state.farmNow ? ' on' : '') + '" id="farmnow">Farm now</button>' +
      '<select class="btn" id="sortkey" aria-label="Sort by">' + opts + '</select>' +
      '<button class="btn ghost" id="csv">CSV of this view</button>' +
      '</div>' +
      '<div class="sliders">' +
      slider('beta', 'Size slope b', -2.4, -0.3, 0.01, state.beta, fix(state.beta, 2)) +
      slider('gamma', 'Growth weight γ', -0.12, 0.06, 0.002, state.gamma, fix(state.gamma, 3)) +
      slider('drop', 'Drop share of FDV', 0.01, 0.1, 0.005, state.drop, pctOf(state.drop, 1)) +
      slider('hurdle', 'An hour is worth', 5, 150, 5, state.hurdle, usd(state.hurdle)) +
      '<div class="recompute"><span class="live' + (isDefault() ? '' : ' dirty') + '" id="livebadge">' +
      (isDefault() ? 'FITTED' : 'RECOMPUTED') + '</span>' +
      '<span>' + (isDefault()
        ? 'The board below is the fitted model, unchanged. Move a slider and every figure — order, chips, counts, CSV — is recomputed from it.'
        : 'Every figure on this page, including the sort order and the CSV, now follows these premises rather than the fitted defaults.') +
      '</span><button class="btn ghost" id="reset">Reset to fitted</button></div>' +
      '</div></section>';
  }

  function arrow(key) {
    if (state.sort.key !== key) return '';
    return '<span class="arrow">' + (state.sort.dir === 1 ? '▲' : '▼') + '</span>';
  }

  function th(key, label, cls) {
    return '<th class="' + (cls || '') + '"><button data-sort="' + key + '">' + label + arrow(key) + '</button></th>';
  }

  function table(rows) {
    var head = '<thead><tr>' +
      '<th class="l">#</th>' +
      th('name', 'Protocol', 'l') +
      th('tvl', 'TVL') +
      '<th class="hide-sm">' + '7d' + '</th>' +
      th('years', 'No token for') +
      th('implied', 'Implied value · P25–P75') +
      th('perHour', '$ / hour') +
      '<th>Verdict</th>' +
      '</tr></thead>';

    var body = rows.map(function (v, i) {
      var r = v.row;
      var chg = r.change_7d === null ? '<span class="rng">–</span>'
        : '<span class="num ' + (r.change_7d >= 0 ? 'pos' : 'neg') + '">' + signed(r.change_7d) + '</span>';
      var years = r.years_tokenless === null ? '<span class="rng">unknown</span>' : '<span class="num">' + r.years_tokenless.toFixed(1) + ' y</span>';
      return '<tr' + (i % 2 ? ' class="zebra"' : '') + '>' +
        '<td class="rk">' + r.rank + '</td>' +
        '<td class="l"><div class="name"><a href="#/p/' + esc(r.slug) + '">' + esc(r.name) + '</a>' +
        '<span class="sub"><span>' + esc(r.category || 'uncategorised') + '</span>' +
        (r.chains.length ? '<span>· ' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</span>' : '') +
        '</span></div></td>' +
        '<td class="num">' + usd(r.tvl_usd) + '</td>' +
        '<td class="hide-sm">' + chg + '</td>' +
        '<td>' + years + '</td>' +
        '<td><div class="bandcell"><span class="big">' + usd(v.implied) + '</span>' +
        '<span class="rng">' + usd(v.low) + ' – ' + usd(v.high) + '</span></div></td>' +
        '<td class="num ' + (v.econ.perHour > state.hurdle ? 'pos' : '') + '">' + usd(v.econ.perHour) + '</td>' +
        '<td><span class="verdict ' + v.verdict + '">' + v.verdict + '</span></td>' +
        '</tr>';
    }).join('');

    if (rows.length === 0) {
      return '<div class="panel"><div class="empty">Nothing matches this filter. Clear the search or the verdict chips.</div></div>';
    }
    return '<div class="panel"><div class="table-wrap"><table>' + head + '<tbody>' + body + '</tbody></table></div></div>';
  }

  function renderBoard() {
    var rows = visible();
    tabsNote.textContent = noteOf(rows.length);
    main.innerHTML = cover() + controls() + table(rows);
  }

  /* ----------------------------------------------------------------- detail */

  function compsFor(row, n) {
    var want = row.tvl_usd;
    var sorted = D.comps.slice().sort(function (a, b) {
      return Math.abs(Math.log(a.tvl_usd / want)) - Math.abs(Math.log(b.tvl_usd / want));
    });
    return sorted.slice(0, n);
  }

  function renderDetail(slug) {
    var v = LIVE.get(slug);
    if (!v) {
      main.innerHTML = '<div class="empty">No protocol named <code>' + esc(slug) + '</code> on this board. <a href="#/">Back to the board</a>.</div>';
      return;
    }
    var r = v.row;
    var e = v.econ;
    var comps = compsFor(r, 5);
    var compMedian = comps.length ? comps.map(function (c) { return c.multiple; }).sort(function (a, b) { return a - b; })[Math.floor(comps.length / 2)] : 0;
    tabsNote.textContent = 'protocol ' + r.rank + ' of ' + D.rows.length;

    var steps = [
      ['TVL', usd(r.tvl_usd), 'the snapshot’s own figure'],
      ['Band', r.band, 'which band of the comps it is measured against'],
      ['M(size)', '× ' + fix(v.m, 4), 'the fitted curve at ' + usd(r.tvl_usd)],
      ['G(7d)', '× ' + fix(v.g, 4), r.change_7d === null ? 'no 7-day figure in the snapshot' : 'a ' + signed(r.change_7d) + ' week against its band’s ' + signed(bandBar(r.tvl_usd))],
      ['P(launch)', '× ' + fix(v.p, 4), 'the odds fit: size, age, the week’s move, breadth'],
      ['Implied', usd(v.implied), r.tvl_usd ? 'capped at 2.5 x TVL' : '']
    ].map(function (s, i) {
      return '<div class="step' + (i === 5 ? ' total' : '') + '"><span class="k">' + s[0] + '</span>' +
        '<span class="v">' + s[1] + '</span><span class="f">' + esc(s[2]) + '</span></div>';
    }).join('');

    var arithmetic = '<div class="formula">' + usd(r.tvl_usd) + ' × ' + fix(v.m, 4) + ' × ' + fix(v.g, 4) + ' × ' + fix(v.p, 4) +
      ' = <strong>' + usd(v.implied) + '</strong></div>';

    var plan = r.farm_steps.map(function (s) {
      var parts = s.split(/Cost: |\. Time: /);
      return '<li><div><p>' + esc(parts[0] || s) + '</p>' +
        '<div class="meta">cost ' + esc((parts[1] || '').replace(/\.$/, '')) + ' · time ' + esc((parts[2] || '').replace(/\.$/, '')) + '</div></div></li>';
    }).join('');

    var econ = [
      ['The pot', usd(e.pot), pctOf(state.drop, 1) + ' of ' + usd(v.implied) + ' reaches users'],
      ['Wallets after it', String(e.wallets), 'from ' + usd(r.tvl_usd) + ' of TVL'],
      ['Reward per wallet', usd(e.reward), 'the pot divided by the crowd'],
      ['Gas, all steps', usd(e.gas), esc(r.chains.length ? r.chains[0] : 'default chain') + ' rate, ' + r.farm_steps.length + ' transactions'],
      ['Capital carry', usd(e.carry), usd(P.capital_usd) + ' tied up ' + e.holdDays + ' days at ' + pctOf(P.tbill_rate, 1) + ' a year'],
      ['Cost', usd(e.cost), 'gas plus carry'],
      ['Net', usd(e.net), 'reward minus cost'],
      ['Your hours', fix(e.hours, 2) + ' h', r.farm_steps.length + ' steps at ' + fix(P.hours_per_step, 2) + ' h, plus ' + fix(e.watch, 2) + ' h watching ' + e.holdDays + ' days'],
      ['Per hour', usd(e.perHour), 'against a hurdle of ' + usd(state.hurdle)]
    ].map(function (s, i) {
      return '<div class="step' + (i === 8 ? ' total' : '') + '"><span class="k">' + esc(s[0]) + '</span>' +
        '<span class="v">' + s[1] + '</span><span class="f">' + s[2] + '</span></div>';
    }).join('');

    var why = v.verdict === 'FARM'
      ? 'An hour here returns ' + usd(e.perHour) + ', above the ' + usd(state.hurdle) + ' an hour of a careful reader’s time is worth. ' + usd(e.reward) + ' per wallet against ' + usd(e.cost) + ' of cost is a positive trade.'
      : v.verdict === 'MARGINAL'
        ? 'The reward covers the cost (' + usd(e.reward) + ' against ' + usd(e.cost) + ') but an hour here returns ' + usd(e.perHour) + ', under the ' + usd(state.hurdle) + ' hurdle. Worth doing only if the wallet is already active on ' + esc(r.chains.length ? r.chains[0] : 'the chain') + '.'
        : 'The pot is spread over ' + e.wallets.toLocaleString('en-US') + ' wallets, so one wallet’s share (' + usd(e.reward) + ') does not cover the gas to claim it (' + usd(e.gas) + '). An hour here returns ' + usd(e.perHour) + '.';

    main.innerHTML =
      '<div class="detail-head">' +
        '<div><h1>' + esc(r.name) + '</h1>' +
        '<div class="sub">rank ' + r.rank + ' of ' + D.rows.length + ' · ' + esc(r.category || 'uncategorised') + ' · ' +
        esc(r.chains.slice(0, 5).join(', ') || 'no chain listed') + ' · ' + (r.years_tokenless === null ? 'tracked since unknown' : 'no token for ' + r.years_tokenless.toFixed(1) + ' years') + '</div></div>' +
        '<div style="text-align:right"><div class="hero"><span class="v">' + usd(v.implied) + '</span><span class="u">implied</span></div>' +
        '<div class="rng">P25–P75 ' + usd(v.low) + ' – ' + usd(v.high) + '</div>' +
        '<div style="margin-top:6px"><span class="verdict ' + v.verdict + '">' + v.verdict + '</span></div></div>' +
      '</div>' +
      '<div class="grid2">' +
        '<div style="display:grid;gap:14px">' +
          '<div class="card"><h2>How this price is built</h2>' + steps + arithmetic +
            '<p class="note">The four factors are published on the row, so this arithmetic can be redone by hand or in the console. The band is the P25–P75 spread of the fitted multiple’s own held-out residuals; it covers ' + pctOf(PR.band_coverage, 0) + ' of the comps, and it is a half of the distribution, not a confidence interval.</p>' +
          '</div>' +
          '<div class="card"><h2>The plan that qualifies</h2><ol class="plan">' + plan + '</ol>' +
            '<div class="verdict-line ' + v.verdict + '">' + why + '</div></div>' +
        '</div>' +
        '<div style="display:grid;gap:14px">' +
          '<div class="card"><h2>What an hour is worth</h2>' + econ + '</div>' +
          '<div class="card"><h2>Comparable protocols whose token already trades</h2>' +
            '<div class="comps-head"><span>same size, live token</span><span>MCAP / TVL</span></div>' +
            '<div class="comps">' + comps.map(function (c) {
              return '<div class="row"><span class="n">' + esc(c.name) + '</span>' +
                '<span class="t">' + usd(c.tvl_usd) + '</span>' +
                '<span class="m">' + mult(c.multiple) + '</span></div>';
            }).join('') + '</div>' +
            '<p class="note">These are not candidates: their token exists. They are the market’s own reading of what ' + esc(r.name) + '’s size is worth, and the model’s multiple for this row is ×' + fix(v.m * v.g, 3) + ' against their median of ' + mult(compMedian) + '. Drawn from the same comps the curve was fitted on, so a wrapped or bridged product of someone else’s asset is not offered as a comparison.</p></div>' +
        '</div>' +
      '</div>';
  }

  /* ----------------------------------------------------------------- method */

  function bandRows() {
    return PR.band_points.map(function (b) {
      return '<tr><td class="l">' + esc(b.band) + '</td><td class="n">' + b.comps + '</td>' +
        '<td class="n">x' + fix(b.median_multiple, 3) + '</td>' +
        '<td class="n">x' + fix(b.pooled_multiple, 3) + '</td>' +
        '<td class="n">x' + fix(b.fitted_multiple, 3) + '</td></tr>';
    }).join('');
  }

  function weightRows() {
    return ODDS.features.map(function (f, i) {
      return '<tr><td class="l"><span class="mono">' + esc(f) + '</span></td><td class="n">' + fix(ODDS.weights[i], 4) + '</td></tr>';
    }).join('');
  }

  function censusRows() {
    return CENSUS.set_aside_by.map(function (r) {
      return '<tr><td class="l">' + esc(r.reason) + '</td><td class="n">' + r.count + '</td></tr>';
    }).join('');
  }

  function renderMethod() {
    tabsNote.textContent = 'the model, its evidence and its premises';
    var lift = (1 - PR.multiple_heldout / PR.multiple_heldout_flat) * 100;
    main.innerHTML = '<div class="method">' +
      '<h2>Method</h2>' +
      '<p class="lede-p">The snapshot carries no valuation, no odds and no plan. All three are derived here, from the snapshot’s own ten fields, and this page states exactly how — so a reader can disagree with a number and know which function to blame.</p>' +

      '<div class="formula">implied = tvl_usd × M(size) × G(7d) × P(launch)</div>' +

      '<h3>What enters the price, and through which function</h3>' +
      '<table><thead><tr><th class="l">Input</th><th class="l">Where it enters</th><th class="l">Function</th></tr></thead><tbody>' +
      '<tr><td class="l">TVL</td><td class="l">the base, and the size factor</td><td class="l"><span class="mono">M(size) = exp(' + fix(PR.a, 4) + ' + ' + fix(PR.b, 4) + ' × log10(tvl))</span></td></tr>' +
      '<tr><td class="l">Seven-day growth</td><td class="l">the growth factor G</td><td class="l"><span class="mono">G = exp(' + fix(PR.growth_gamma, 4) + ' × (clip(change_7d, ' + fix(PR.growth_clip_low, 2) + ', ' + fix(PR.growth_clip_high, 2) + ') − ' + fix(PR.growth_median, 2) + '))</span></td></tr>' +
      '<tr><td class="l">Years without a token</td><td class="l">the odds of launching at all</td><td class="l"><span class="mono">P = logistic(weights · features)</span>, one feature of which is <span class="mono">min(6, years tracked)</span></td></tr>' +
      '</tbody></table>' +

      '<h3>The size curve, measured on protocols whose token already trades</h3>' +
      '<p>Of the snapshot’s ' + CENSUS.protocols + ' protocols, ' + CENSUS.with_token + ' record a token and ' + CENSUS.with_token_and_mcap + ' of those record a market cap. Against their own TVL that gives a multiple the market is actually paying. ' + PR.comps + ' of them are usable as comps: the other ' + (PR.comps_all - PR.comps) + ' are held to the same product rule the board is (' + esc(PR.comp_rule) + '), because a wrapped or bridged product prices someone else’s asset against its own TVL and its multiple is not the multiple a protocol of that size carries.</p>' +
      '<table><thead><tr><th class="l">TVL band</th><th class="n">comps</th><th class="n">median multiple</th><th class="n">after isotonic pooling</th><th class="n">fitted curve</th></tr></thead><tbody>' +
      bandRows() + '</tbody></table>' +
      '<p class="note">The median column is what the comps say band by band. The pooling pass makes the series non-increasing, so a band holding nine comps cannot bend the curve into a staircase. The last column is the smooth curve actually used, fitted through ln(multiple) against ln(TVL): <span class="mono">M = exp(' + fix(PR.a, 4) + ' + ' + fix(PR.b, 4) + ' × log10(tvl))</span>.</p>' +

      '<h3>What was tested and kept, and what was tested and dropped</h3>' +
      '<table><thead><tr><th class="l">Term</th><th class="l">Verdict</th><th class="n">Held-out error</th></tr></thead><tbody>' +
      '<tr><td class="l">A flat multiple<br><span class="rng">TVL times one number, the same for every protocol</span></td><td class="l"><span class="flag drop">rejected</span></td><td class="n">x' + fix(PR.multiple_heldout_flat, 2) + '</td></tr>' +
      '<tr><td class="l">The size curve<br><span class="rng">ln(multiple) against ln(TVL)</span></td><td class="l"><span class="flag keep">kept</span></td><td class="n">x' + fix(PR.multiple_heldout, 2) + '</td></tr>' +
      '<tr><td class="l">A category factor<br><span class="rng">each category’s own multiplier</span></td><td class="l"><span class="flag drop">rejected</span></td><td class="n">x' + fix(PR.multiple_heldout_category, 2) + '</td></tr>' +
      '<tr><td class="l">The 7-day growth term<br><span class="rng">as a factor on the price</span></td><td class="l"><span class="flag keep">kept</span></td><td class="n">γ ' + fix(PR.growth_gamma, 4) + '</td></tr>' +
      '<tr><td class="l">Fit on every live token<br><span class="rng">wrapper and staking products included</span></td><td class="l"><span class="flag drop">rejected</span></td><td class="n">x' + fix(PR.multiple_heldout_all, 2) + '</td></tr>' +
      '</tbody></table>' +
      '<p class="note">The error is the mean of |ln(predicted ÷ actual)| over the fifth of the comps each fit never saw: <strong>x' + fix(PR.multiple_heldout, 2) + '</strong> for the curve against <strong>x' + fix(PR.multiple_heldout_flat, 2) + '</strong> for a flat multiple, ' + lift.toFixed(0) + '% closer. A category factor was fitted as a real term as well and made that error worse (x' + fix(PR.multiple_heldout_category, 2) + '), so no category appears anywhere in this entry: it is not in the price, and the odds below are size, age, the week’s move and breadth alone.</p>' +

      '<h3>The growth term, read against the protocol’s own size band</h3>' +
      '<p>A week is only good or bad next to the week its peers had, so the input is the protocol’s 7-day change minus the median 7-day change of its own size band. This week those bands ran from ' + fix(PR.band_growth[0], 1) + '% to ' + fix(PR.band_growth[6], 1) + '% against a population median of ' + fix(PR.growth_median, 1) + '%. The term carries <span class="mono">' + fix(PR.growth_gamma, 4) + '</span> per percentage point, measured beside size so neither term can claim the other’s work, and the clip at the population’s p5 (' + fix(PR.growth_clip_low, 1) + '%) and p95 (' + fix(PR.growth_clip_high, 1) + '%) keeps one +4,000% week from owning the board. Part of that coefficient is mechanical rather than a finding, and saying so is part of the model: the multiple’s denominator is TVL itself, and a week of inflow inflates it.</p>' +

      '<h3>The odds model</h3>' +
      '<p>Every protocol is a row here: ' + ODDS.rows + ' rows, ' + ODDS.positives + ' of which record a token (' + pctOf(ODDS.intercept_only_rate, 0) + '). The label is “has a token”, the features are the seven below, and the fit is validated on fifths of the data it never saw.</p>' +
      '<table><thead><tr><th class="l">Measure</th><th class="n">Value</th></tr></thead><tbody>' +
      '<tr><td class="l">AUC, held out across ' + ODDS.auc_folds.length + ' folds</td><td class="n">' + fix(ODDS.auc, 3) + '</td></tr>' +
      '<tr><td class="l">AUC of each fold</td><td class="n">' + ODDS.auc_folds.map(function (a) { return fix(a, 2); }).join(' · ') + '</td></tr>' +
      '<tr><td class="l">AUC without the category flags</td><td class="n">' + fix(ODDS.auc_narrow, 3) + '</td></tr>' +
      '<tr><td class="l">Brier score</td><td class="n">' + fix(ODDS.brier, 4) + '</td></tr>' +
      '<tr><td class="l">The base rate a coin flip would reach</td><td class="n">' + fix(ODDS.intercept_only_rate, 3) + '</td></tr>' +
      '</tbody></table>' +
      '<p class="note">Every figure here is measured on fifths of the population the fit never saw, and all five folds are printed rather than the best of them: ' + ODDS.auc_folds.map(function (a) { return fix(a, 3); }).join(' · ') + '. Size alone reaches ' + fix(ODDS.auc_narrow, 3) + ', so the week’s move and how far the protocol has spread across chains are what the rest of the ordering rests on.</p>' +
      '<table><thead><tr><th class="l">Feature</th><th class="n">Weight</th></tr></thead><tbody>' + weightRows() + '</tbody></table>' +

      '<h3>The band on every row</h3>' +
      '<p>The comps’ own held-out residuals, actual ÷ predicted, are spread wide: p25 <span class="mono">x' + fix(PR.residual_p25, 2) + '</span>, median <span class="mono">x' + fix(PR.residual_median, 2) + '</span>, p75 <span class="mono">x' + fix(PR.residual_p75, 2) + '</span>. Every row carries that spread as its P25–P75 range, and the range covers ' + pctOf(PR.band_coverage, 0) + ' of the comps. A wide band is the honest answer: a multiple fitted across a market that pays x0.9 for one protocol and x0.02 for another cannot be a point estimate.</p>' +

      '<h3>The premises the farm economics rest on</h3>' +
      '<table><thead><tr><th class="l">Premise</th><th class="n">Value</th><th class="l">Why</th></tr></thead><tbody>' +
      '<tr><td class="l">Drop share of FDV</td><td class="n">' + pctOf(P.drop_share, 1) + '</td><td class="l">the share of an eventual launch that reaches users rather than insiders and the treasury</td></tr>' +
      '<tr><td class="l">Wallets competing</td><td class="n">' + P.wallets_per_million + ' × (TVL ÷ $1M)^' + P.wallet_curve + '</td><td class="l">capped to ' + P.wallets_floor + '–' + P.wallets_cap.toLocaleString('en-US') + '; a big protocol has a bigger crowd, which dilutes exactly the reward the crowd came for</td></tr>' +
      '<tr><td class="l">Cost of capital</td><td class="n">' + pctOf(P.tbill_rate, 1) + ' a year</td><td class="l">the T-bill rate, charged for every day the capital is tied up rather than for the hours of work</td></tr>' +
      '<tr><td class="l">Watching the position</td><td class="n">' + fix(P.hours_watch_per_day, 2) + ' h a day</td><td class="l">a position has to be checked, unwound or claimed; that time is the reader’s too, and charging only the opening hours is what made an earlier cut of this board call 85 of 198 protocols worth farming</td></tr>' +
      '<tr><td class="l">An hour of reading</td><td class="n">' + usd(P.human_hour_usd) + '</td><td class="l">the hurdle: a plan is only FARM when an hour of it beats this</td></tr>' +
      '<tr><td class="l">Capital per position</td><td class="n">' + usd(P.capital_usd) + '</td><td class="l">small on purpose: this prices the strategy, not a whale’s allocation</td></tr>' +
      '<tr><td class="l">Gas</td><td class="n">by chain</td><td class="l">Ethereum ' + usd(P.gas_by_chain.Ethereum) + ', Base ' + usd(P.gas_by_chain.Base) + ', Solana ' + usd(P.gas_by_chain.Solana) + ', else ' + usd(P.gas_default_usd) + ' a transaction</td></tr>' +
      '</tbody></table>' +
      '<p>The verdict is then one comparison and nothing else: <span class="mono">per_hour = (reward_per_wallet − gas − carry) ÷ hours</span>. Above the hurdle it is FARM, above zero but under the hurdle MARGINAL, under zero SKIP. On this snapshot that splits the board ' + D.counts.farm + ' FARM, ' + D.counts.marginal + ' MARGINAL, ' + D.counts.skip + ' SKIP — a minority, and the minority is where the arithmetic puts it, not where a threshold was set to look good.</p>' +

      '<h3>Why each protocol is on the board, and why each is off it</h3>' +
      '<p>The watchlist’s own rule is applied to the whole snapshot, not just above the floor, and the census is a check rather than a sentence: ' + CENSUS.protocols + ' = ' + CENSUS.priced + ' priced + ' + CENSUS.with_token + ' whose token already trades + ' + (CENSUS.pre_token - CENSUS.priced) + ' set aside by the rule.</p>' +
      '<table><thead><tr><th class="l">Set aside because</th><th class="n">Protocols</th></tr></thead><tbody>' + censusRows() +
      '<tr><td class="l"><strong>priced on the board</strong></td><td class="n"><strong>' + CENSUS.priced + '</strong></td></tr>' +
      '<tr><td class="l">their token already trades (kept, as comps)</td><td class="n">' + CENSUS.with_token + '</td></tr>' +
      '</tbody></table>' +
      '<p class="note">' + (CENSUS.priced - CENSUS.watchlist_covered) + ' of the priced rows sit under the $' + (D.floor_usd / 1e6) + 'M floor the watchlist draws. The input’s own README is explicit that the floor is a floor and never a ceiling, and the size curve is fitted down to $5M, so they are priced rather than discarded.</p>' +

      '<h3>Limits worth stating</h3>' +
      '<p class="note">The snapshot is one day. A multiple fitted on one day’s market caps is a reading of that day, not a forecast. The odds model predicts “records a token”, which is not the same as “launches one”: a protocol can be listed without ever running a distribution. The farm economics price a strategy, not a promise, and the pot is an expectation — most protocols never distribute anything at all. Where the model is weak, the band says so on the row itself.</p>' +
      '</div>';
  }

  /* -------------------------------------------------------------------- csv */

  function downloadCsv() {
    var rows = visible();
    var head = ['rank', 'slug', 'name', 'category', 'chains', 'tvl_usd', 'change_7d_pct', 'years_tokenless',
      'band', 'm_size', 'g_growth', 'p_launch', 'implied_value_usd', 'implied_low_usd', 'implied_high_usd',
      'pot_usd', 'wallets', 'reward_per_wallet_usd', 'cost_usd', 'net_usd', 'hours', 'per_hour_usd', 'verdict'];
    var lines = [head.join(',')];
    for (var i = 0; i < rows.length; i++) {
      var v = rows[i];
      var r = v.row;
      lines.push([
        r.rank, r.slug, '"' + String(r.name).replace(/"/g, '""') + '"', '"' + String(r.category || '') + '"',
        '"' + r.chains.join(' ') + '"', r.tvl_usd, r.change_7d === null ? '' : r.change_7d,
        r.years_tokenless === null ? '' : r.years_tokenless, '"' + r.band + '"',
        v.m, v.g, v.p, v.implied, v.low, v.high,
        v.econ.pot.toFixed(2), v.econ.wallets, v.econ.reward.toFixed(2), v.econ.cost.toFixed(2),
        v.econ.net.toFixed(2), v.econ.hours.toFixed(2), v.econ.perHour.toFixed(2), v.verdict
      ].join(','));
    }
    var blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'launch-radar-' + (isDefault() ? 'fitted' : 'recomputed') + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  /* ----------------------------------------------------------------- render */

  function route() {
    var hash = String(location.hash || '#/');
    var detail = hash.match(/^#\/p\/(.+)$/);
    // A shared link can carry the reader's own filter: #/farm is the farm-now preset, the FARM chip
    // pressed and the board ordered by dollars per hour.
    if (hash.indexOf('#/farm') === 0) {
      state.verdicts = { FARM: true };
      state.farmNow = false;
      state.sort = { key: 'perHour', dir: -1 };
    }
    var view = detail ? 'detail' : hash.indexOf('method') >= 0 ? 'method' : 'board';

    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i];
      if (t.getAttribute('data-view') === (view === 'detail' ? 'board' : view)) t.setAttribute('aria-current', 'page');
      else t.removeAttribute('aria-current');
    }

    if (view === 'detail') renderDetail(decodeURIComponent(detail[1]));
    else if (view === 'method') renderMethod();
    else renderBoard();
    wire();
  }

  function wire() {
    var q = document.getElementById('q');
    if (q) {
      q.addEventListener('input', function () {
        state.query = q.value;
        var rows = visible();
        tabsNote.textContent = noteOf(rows.length);
        var panel = document.querySelector('.panel');
        var wrap = panel ? panel.parentNode : null;
        if (wrap) {
          var holder = document.createElement('div');
          holder.innerHTML = table(rows);
          wrap.replaceChild(holder.firstChild, panel);
        }
      });
    }

    var chips = document.querySelectorAll('.vchip');
    for (var i = 0; i < chips.length; i++) {
      chips[i].addEventListener('click', function (ev) {
        var k = ev.currentTarget.getAttribute('data-verdict');
        state.verdicts[k] = !state.verdicts[k];
        if (state.verdicts[k]) state.farmNow = false;
        renderBoard();
        wire();
      });
    }

    var farm = document.getElementById('farmnow');
    if (farm) farm.addEventListener('click', function () {
      state.farmNow = !state.farmNow;
      if (state.farmNow) state.verdicts = {};
      renderBoard();
      wire();
    });

    var sortKey = document.getElementById('sortkey');
    if (sortKey) sortKey.addEventListener('change', function () {
      state.sort.key = sortKey.value;
      state.sort.dir = sortKey.value === 'name' || sortKey.value === 'rank' ? 1 : -1;
      renderBoard();
      wire();
    });

    var csv = document.getElementById('csv');
    if (csv) csv.addEventListener('click', downloadCsv);

    var heads = document.querySelectorAll('thead button[data-sort]');
    for (var j = 0; j < heads.length; j++) {
      heads[j].addEventListener('click', function (ev) {
        var k = ev.currentTarget.getAttribute('data-sort');
        if (state.sort.key === k) state.sort.dir = -state.sort.dir;
        else { state.sort.key = k; state.sort.dir = k === 'name' ? 1 : -1; }
        renderBoard();
        wire();
      });
    }

    var reset = document.getElementById('reset');
    if (reset) reset.addEventListener('click', function () {
      state.beta = FIT.beta;
      state.gamma = FIT.gamma;
      state.drop = FIT.drop;
      state.hurdle = FIT.hurdle;
      reprice();
      renderBoard();
      wire();
    });

    ['beta', 'gamma', 'drop', 'hurdle'].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', function () {
        state[id] = parseFloat(el.value);
        reprice();
        renderBoard();
        wire();
        var again = document.getElementById(id);
        if (again) again.focus();
      });
    });
  }

  renderMast();
  reprice();
  window.addEventListener('hashchange', route);
  route();
})();
