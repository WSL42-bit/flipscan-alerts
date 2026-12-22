// FlipScan dashboard: zoekopdrachten beheren en het abonnement regelen.
// Toestanden: loading (skelet), login (niet ingelogd), error (server stuk), app.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var all = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var dash = $('dash');
  if (!dash) return;

  var PLATFORMS = [['marktplaats', 'Marktplaats', 'mp'], ['vinted', 'Vinted', 'vi'], ['ebay', 'eBay', 'eb']];
  var CONDS = [['nieuw', 'Nieuw'], ['zgan', 'Zo goed als nieuw'], ['gebruikt', 'Gebruikt']];
  var DELIVS = [['', 'Maakt niet uit'], ['ophalen', 'Ophalen'], ['verzenden', 'Verzenden']];
  var EX_SUGS = ['defect', 'kapot', 'onderdelen', 'hoesje', 'icloud', 'replica', 'fake', 'gezocht', 'ruilen', 'kids'];
  // Voorbeelden per product: termen, uitsluitwoorden en een realistische prijsrange
  var TPL = [
    { n: 'iPhone', name: 'iPhones', terms: ['iphone 13', 'iphone 13 pro', 'iphone 14'], excl: ['defect', 'kapot', 'icloud', 'hoesje', 'onderdelen', 'scherm'], min: 150, max: 450, p: ['marktplaats', 'vinted'] },
    { n: 'Sneakers', name: 'Sneakers', terms: ['nike dunk', 'jordan 1', 'new balance 550'], excl: ['fake', 'replica', 'kids', 'kinder', 'veters'], min: 30, max: 120, p: ['vinted', 'marktplaats'] },
    { n: 'PlayStation', name: 'PS5', terms: ['playstation 5', 'ps5'], excl: ['game', 'spel', 'controller', 'defect', 'ps4'], min: 200, max: 380, p: ['marktplaats', 'ebay'] },
    { n: 'Nintendo', name: 'Switch', terms: ['nintendo switch oled', 'nintendo switch'], excl: ['game', 'spel', 'joycon', 'defect', 'hoes'], min: 120, max: 260, p: ['marktplaats', 'vinted'] },
    { n: 'MacBook', name: 'MacBooks', terms: ['macbook air m1', 'macbook air m2', 'macbook pro m1'], excl: ['defect', 'icloud', 'sleeve', 'oplader', 'onderdelen'], min: 350, max: 800, p: ['marktplaats', 'ebay'] },
    { n: 'Lego', name: 'Lego', terms: ['lego star wars', 'lego technic'], excl: ['minifig', 'poppetje', 'incompleet', 'zonder doos'], min: 20, max: 200, p: ['marktplaats', 'vinted', 'ebay'] },
    { n: 'Dyson', name: 'Dyson', terms: ['dyson v11', 'dyson v15', 'dyson airwrap'], excl: ['defect', 'accu', 'onderdelen', 'opzetstuk'], min: 80, max: 300, p: ['marktplaats'] },
    { n: 'Fiets', name: 'Fietsen', terms: ['gazelle', 'vanmoof', 'cortina'], excl: ['kinderfiets', 'onderdelen', 'gezocht', 'slot'], min: 100, max: 600, p: ['marktplaats'] }
  ];
  var limits = { searches: 25, terms: 15, exclude: 20 };
  var state = { me: null, searches: [], editId: null, sel: ['marktplaats', 'vinted'], terms: [], excl: [], conds: [], deliv: '', live: [] };

  function esc(s) { var d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML.replace(/"/g, '&quot;'); }
  function hh(h) { return (h < 10 ? '0' : '') + h + ':00'; }
  // Check-interval schaalt mee met het aantal termen (zelfde regel als de server)
  function every(n) { return n > 10 ? 90 : n > 5 ? 60 : 30; }
  function isPro() { return state.me.user.tier === 'pro'; }
  function isMobile() { return window.matchMedia('(max-width:900px)').matches; }
  function show(name) {
    dash.setAttribute('data-state', name);
    all('[data-show]', dash).forEach(function (n) { n.hidden = n.getAttribute('data-show') !== name; });
  }
  var toastTimer;
  function toast(text) { var t = $('toast'); t.textContent = text; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2800); }
  async function api(method, url, body) {
    var res = await fetch(url, { method: method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
    var data = {};
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) { var err = new Error(data.error || 'Er ging iets mis'); err.status = res.status; throw err; }
    return data;
  }

  // ---------- Zoektermen en uitsluitwoorden als losse blokjes ----------
  function chipList(id, list) {
    $(id).innerHTML = list.map(function (t, i) { return '<span class="chip-x">' + esc(t) + '<button type="button" aria-label="Verwijder ' + esc(t) + '" data-i="' + i + '"></button></span>'; }).join('');
  }
  function renderChips() {
    chipList('terms', state.terms); chipList('excl', state.excl);
    var n = state.terms.length, full = n >= limits.terms;
    $('term-in').placeholder = n ? (full ? 'maximaal ' + limits.terms + ' termen' : 'nog een term') : 'bijv. iphone 13';
    $('term-in').disabled = full;
    $('tcount').textContent = n + '/' + limits.terms;
    $('tcount').classList.toggle('full', full);
    $('thint').textContent = n > 5
      ? 'Met ' + n + ' termen checken we elke ' + every(n) + ' seconden. Met 1 tot 5 termen is dat elke 30.'
      : 'Typ een term en druk op Enter. Tot ' + limits.terms + ' termen, elke term wordt apart gezocht.';
    $('excount').textContent = state.excl.length ? state.excl.length + (state.excl.length > 1 ? ' woorden' : ' woord') : 'optioneel';
    $('ex-sugs').innerHTML = EX_SUGS.filter(function (w) { return state.excl.indexOf(w) === -1; }).slice(0, 7).map(function (w) { return '<button type="button" class="sug" data-w="' + w + '">+ ' + w + '</button>'; }).join('');
    renderPreview();
  }
  function addTo(list, val, max) {
    String(val).split(',').forEach(function (v) {
      v = v.replace(/\s+/g, ' ').trim();
      if (v.length >= 2 && list.length < max && list.map(function (x) { return x.toLowerCase(); }).indexOf(v.toLowerCase()) === -1) list.push(list === state.excl ? v.toLowerCase() : v);
    });
    renderChips();
  }
  function bindChipInput(inputId, listId, getList, max) {
    var inp = $(inputId);
    inp.addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ',') && inp.value.trim()) { e.preventDefault(); addTo(getList(), inp.value, max); inp.value = ''; }
      else if (e.key === 'Backspace' && !inp.value && getList().length) { getList().pop(); renderChips(); }
    });
    inp.addEventListener('blur', function () { if (inp.value.trim()) { addTo(getList(), inp.value, max); inp.value = ''; } });
    $(listId).addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      getList().splice(+b.getAttribute('data-i'), 1); renderChips();
    });
    inp.parentNode.addEventListener('click', function (e) { if (e.target === inp.parentNode) inp.focus(); });
  }

  // ---------- Samenvatting onder het formulier ----------
  // Korte beschrijving van de extra filters, voor de samenvatting (zonder s) en de lijst (met s)
  function filterSummary(s) {
    var c = s ? (s.conditions || []) : state.conds, d = s ? s.delivery : state.deliv;
    var pc = s ? s.postcode : ($('postcode').value || '').toUpperCase().replace(/\s+/g, ''), km = s ? s.distance_km : +$('dist').value;
    var fx = s ? s.fixed_only : $('fixed').checked;
    var qf = s ? s.quiet_from : ($('quiet').checked ? +$('qfrom').value : null), qt = s ? s.quiet_to : +$('qto').value;
    var out = [];
    if (c.length) out.push(c.map(function (k) { var m = CONDS.filter(function (x) { return x[0] === k; })[0]; return (m ? m[1] : k).toLowerCase(); }).join(' of '));
    if (pc && km) out.push('binnen ' + km + ' km van ' + pc);
    if (d) out.push('alleen ' + d);
    if (fx) out.push('vaste prijs');
    if (qf != null && qt != null && qf !== qt) out.push('stil van ' + hh(qf) + ' tot ' + hh(qt));
    return out;
  }
  function renderPreview() {
    var el = $('preview');
    if (!state.terms.length) { el.textContent = 'Voeg een zoekterm toe om te beginnen.'; return; }
    var min = +$('min').value || 0, hasMax = $('max').value !== '', max = +$('max').value || 0, f = filterSummary();
    // Hoeveel advertenties uit onze laatste check van populaire zoektermen passen bij deze instellingen
    var hits = state.live.filter(function (it) {
      var t = ' ' + String(it.title).toLowerCase() + ' ';
      var termOk = state.terms.some(function (term) { return term.toLowerCase().split(/\s+/).every(function (w) { return t.indexOf(w) !== -1; }); });
      var exOk = !state.excl.some(function (w) { return t.indexOf(' ' + w) !== -1; });
      return termOk && exOk && (!min || it.price >= min) && (!hasMax || it.price <= max) && state.sel.indexOf(it.platform) !== -1;
    });
    var first = state.terms.slice(0, 3);
    el.innerHTML = 'Je krijgt meldingen voor <b>' + first.map(esc).join('</b>, <b>') + '</b>' + (state.terms.length > 3 ? ' en ' + (state.terms.length - 3) + ' meer' : '') +
      (state.excl.length ? ', zonder <b>' + state.excl.map(esc).join('</b>, <b>') + '</b>' : '') +
      ((min || hasMax) ? ', van €' + min + (hasMax ? ' tot €' + max : '') : '') +
      (f.length ? ', ' + f.map(esc).join(', ') : '') + '. We checken elke ' + every(state.terms.length) + ' seconden.' +
      (hits.length && !f.length ? ' In onze laatste check: <b>' + hits.length + '</b> passend.' : '');
    $('fcount').textContent = f.length ? f.length + ' actief' : 'optioneel';
  }

  // ---------- Formulieronderdelen ----------
  function pills(id, options, isOn) {
    $(id).innerHTML = options.map(function (o) { return '<button type="button" data-v="' + o[0] + '" aria-pressed="' + (isOn(o[0]) ? 'true' : 'false') + '">' + o[1] + '</button>'; }).join('');
  }
  function renderOpts() {
    pills('conds', CONDS, function (v) { return state.conds.indexOf(v) !== -1; });
    pills('deliv', DELIVS, function (v) { return state.deliv === v; });
    $('dist').disabled = !/^[1-9][0-9]{3}\s?[A-Za-z]{2}$/.test($('postcode').value.trim());
    $('quietbox').hidden = !$('quiet').checked;
    renderPreview();
  }
  function renderPlats() {
    var allowed = state.me ? state.me.tier.platforms : PLATFORMS.map(function (p) { return p[0]; });
    $('plats').innerHTML = PLATFORMS.map(function (p) {
      var locked = allowed.indexOf(p[0]) === -1, on = state.sel.indexOf(p[0]) !== -1 && !locked;
      return '<button type="button" data-p="' + p[0] + '" aria-pressed="' + (on ? 'true' : 'false') + '"' + (locked ? ' disabled' : '') + '><i class="dot ' + p[2] + '"></i>' + p[1] + '</button>';
    }).join('');
    renderPreview();
  }

  // ---------- Lijst en abonnement ----------
  function renderList() {
    var active = state.searches.filter(function (s) { return s.active; }).length;
    $('count').textContent = isPro() ? active + ' van ' + limits.searches + ' actief' : 'meldingen staan uit';
    if (!state.searches.length) { $('list').innerHTML = '<p class="empty">Nog geen zoekopdrachten. Je eerste staat in een halve minuut aan.</p>'; return; }
    $('list').innerHTML = state.searches.map(function (s) {
      var terms = s.terms && s.terms.length ? s.terms : [s.query], name = s.name || terms[0], fl = filterSummary(s);
      var price = (s.min_price || s.max_price != null) ? '€' + (s.min_price || 0) + (s.max_price != null ? ' tot €' + s.max_price : ' of meer') : 'elke prijs';
      var sum = (terms.length > 3 ? terms.slice(0, 3).join(', ') + ' +' + (terms.length - 3) : terms.join(', ')) + ' · ' + price +
        (s.exclude && s.exclude.length ? ' · ' + s.exclude.length + ' uitgesloten' : '') + (fl.length ? ' · ' + fl.length + (fl.length > 1 ? ' filters' : ' filter') : '');
      var dots = (s.platforms || []).map(function (p) { var m = PLATFORMS.filter(function (x) { return x[0] === p; })[0]; return m ? '<i class="dot ' + m[2] + '" title="' + m[1] + '"></i>' : ''; }).join('');
      return '<div class="sitem' + (s.active ? '' : ' paused') + (state.editId === s.id ? ' sel' : '') + '" data-id="' + s.id + '">' +
        '<button type="button" class="sitem-main"><b>' + esc(name) + '<span class="pl">' + dots + '</span></b><span class="sum">' + esc(sum) + '</span></button>' +
        '<label class="sw" title="' + (s.active ? 'Staat aan' : 'Staat uit') + '"><input type="checkbox"' + (s.active ? ' checked' : '') + ' aria-label="Meldingen voor ' + esc(name) + '"><i></i></label></div>';
    }).join('');
  }
  function renderBilling() {
    var u = state.me.user, P = state.me.plans, days = state.me.trialDays, html = '';
    var label = function (k) { return esc(P[k].price + ' ' + P[k].label.toLowerCase()); };
    if (isPro()) {
      var cur = u.plan_interval === 'month' ? 'month' : 'week';
      html += '<p class="bill-now"><b>' + label(cur) + '</b><span>' + limits.searches + ' zoekopdrachten, tot ' + limits.terms + ' termen per zoekopdracht</span></p>';
      if (cur === 'week') html += '<div class="upsell"><b>Bespaar €6,63 per maand</b><p>Per week betaal je omgerekend €21,62 per maand. Per maand is dat €14,99, met precies dezelfde functies. Stripe verrekent wat je al betaald hebt.</p><button type="button" class="btn sky sm" data-int="month">Wissel naar maand</button></div>';
      html += '<div class="bill-acts">' + (cur === 'month' ? '<button type="button" class="link-btn" data-int="week">Wissel naar ' + label('week') + '</button>' : '') +
        (state.me.hasBilling ? '<button type="button" class="link-btn" id="portal">Betaling en opzeggen</button>' : '') + '</div>';
    } else {
      var trial = state.me.trialAvailable, cta = trial ? 'Start ' + days + ' dagen gratis' : null;
      html += '<p class="bill-intro">' + (trial ? 'Probeer ' + days + ' dagen gratis. Zeg je binnen die ' + days + ' dagen op, dan betaal je niks.' : 'Je hebt geen actief abonnement. Je meldingen staan uit.') + '</p>';
      html += '<div class="choices">' +
        '<div class="choice best"><p><b>Per maand</b><em>ruim 30% goedkoper</em></p><p class="amt num">€14,99<small>/maand</small></p><p class="sub">€0,49 per dag</p><button type="button" class="btn sky" data-int="month">' + (cta || 'Kies maand') + '</button></div>' +
        '<div class="choice"><p><b>Per week</b></p><p class="amt num">€4,99<small>/week</small></p><p class="sub">omgerekend €21,62 per maand</p><button type="button" class="btn line" data-int="week">' + (cta || 'Kies week') + '</button></div></div>';
      if (state.me.hasBilling) html += '<div class="bill-acts"><button type="button" class="link-btn" id="portal">Facturen bekijken</button></div>';
    }
    $('billingbody').innerHTML = html;
  }
  function render() {
    var u = state.me.user, pro = isPro(), on = pro && !u.paused;
    dash.classList.toggle('need-sub', !pro);
    $('hello').textContent = 'Hoi ' + (u.first_name || u.username || 'daar');
    $('planinfo').textContent = !pro ? 'Geen abonnement' : (u.paused ? 'Op pauze' : 'Meldingen aan');
    $('planinfo').className = 'status' + (on ? ' on' : '');
    $('pause').textContent = u.paused ? 'Hervat alles' : 'Pauzeer alles';
    $('pause').hidden = !pro;
    renderPlats(); renderList(); renderBilling();
  }

  // ---------- Formulier openen, vullen en opslaan ----------
  function openEditor() { $('editor').classList.add('open'); if (isMobile()) document.body.classList.add('noscroll'); }
  function closeEditor() { $('editor').classList.remove('open'); document.body.classList.remove('noscroll'); }
  function setForm(s) {
    state.editId = s ? s.id : null;
    state.sel = s ? s.platforms.slice() : ['marktplaats', 'vinted'];
    state.terms = s ? (s.terms && s.terms.length ? s.terms : [s.query]).slice() : [];
    state.excl = s ? (s.exclude || []).slice() : [];
    state.conds = s ? (s.conditions || []).slice() : [];
    state.deliv = s ? (s.delivery || '') : '';
    $('sname').value = s ? (s.name || '') : '';
    $('term-in').value = ''; $('ex-in').value = ''; $('err').textContent = '';
    $('min').value = s && s.min_price ? s.min_price : ''; $('max').value = s && s.max_price != null ? s.max_price : '';
    $('postcode').value = s ? (s.postcode || '') : ''; $('dist').value = s && s.distance_km ? String(s.distance_km) : '';
    $('fixed').checked = !!(s && s.fixed_only);
    $('quiet').checked = !!(s && s.quiet_from != null && s.quiet_to != null);
    $('qfrom').value = String(s && s.quiet_from != null ? s.quiet_from : 23); $('qto').value = String(s && s.quiet_to != null ? s.quiet_to : 7);
    $('formtitle').textContent = s ? (s.name || 'Zoekopdracht wijzigen') : 'Nieuwe zoekopdracht';
    $('delbtn').hidden = !s; $('dupbtn').hidden = !s; resetDelete();
    $('exdetails').open = state.excl.length > 0;
    $('fdetails').open = !!s && filterSummary(s).length > 0;
    all('.tpl').forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
    renderChips(); renderOpts(); renderPlats();
    if (state.me) renderList();
  }
  function formBody() {
    return {
      name: $('sname').value, terms: state.terms, exclude: state.excl, platforms: state.sel, min_price: $('min').value, max_price: $('max').value,
      conditions: state.conds, delivery: state.deliv || null, postcode: $('postcode').value.trim(), distance_km: $('dist').value ? +$('dist').value : null,
      fixed_only: $('fixed').checked, quiet_from: $('quiet').checked ? +$('qfrom').value : null, quiet_to: $('quiet').checked ? +$('qto').value : null
    };
  }
  function findSearch(id) { return state.searches.filter(function (x) { return x.id === id; })[0]; }
  async function loadSearches() { state.searches = await api('GET', '/api/searches'); renderList(); }
  async function save() {
    $('err').textContent = '';
    if ($('term-in').value.trim()) { addTo(state.terms, $('term-in').value, limits.terms); $('term-in').value = ''; }
    if ($('ex-in').value.trim()) { addTo(state.excl, $('ex-in').value, limits.exclude); $('ex-in').value = ''; }
    if (!state.terms.length) { $('err').textContent = 'Voeg minimaal één zoekterm toe'; $('term-in').focus(); return; }
    if (!state.sel.length) { $('err').textContent = 'Kies minimaal één platform'; return; }
    var pc = $('postcode').value.trim();
    if (pc && !/^[1-9][0-9]{3}\s?[A-Za-z]{2}$/.test(pc)) { $('fdetails').open = true; $('err').textContent = 'Vul een geldige postcode in, bijvoorbeeld 3511AB'; return; }
    var editing = state.editId;
    $('save').disabled = true;
    try {
      if (editing) await api('PATCH', '/api/searches/' + editing, formBody());
      else await api('POST', '/api/searches', formBody());
      toast(editing ? 'Opgeslagen' : 'Zoekopdracht staat aan. Meldingen komen in Telegram.');
      setForm(null); closeEditor(); await loadSearches();
    } catch (e) { $('err').textContent = e.message; }
    $('save').disabled = false;
  }
  // Verwijderen vraagt om een tweede tik op dezelfde knop
  var delTimer;
  function resetDelete() { clearTimeout(delTimer); $('delbtn').textContent = 'Verwijder'; $('delbtn').removeAttribute('data-sure'); }
  async function remove() {
    var b = $('delbtn');
    if (!b.hasAttribute('data-sure')) { b.setAttribute('data-sure', ''); b.textContent = 'Zeker weten?'; delTimer = setTimeout(resetDelete, 4000); return; }
    try { await api('DELETE', '/api/searches/' + state.editId); setForm(null); closeEditor(); toast('Verwijderd'); await loadSearches(); }
    catch (e) { toast(e.message); }
  }

  // ---------- Knoppen en velden ----------
  function bind() {
    $('tpls').innerHTML = TPL.map(function (t, i) { return '<button type="button" class="tpl" data-t="' + i + '" aria-pressed="false">' + t.n + '</button>'; }).join('');
    $('tpls').addEventListener('click', function (e) {
      var b = e.target.closest('.tpl'); if (!b) return;
      var t = TPL[+b.getAttribute('data-t')];
      $('sname').value = t.name; state.terms = t.terms.slice(); state.excl = t.excl.slice();
      $('min').value = t.min; $('max').value = t.max;
      state.sel = t.p.filter(function (p) { return !state.me || state.me.tier.platforms.indexOf(p) !== -1; });
      all('.tpl').forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
      $('exdetails').open = true;
      renderPlats(); renderChips();
    });
    bindChipInput('term-in', 'terms', function () { return state.terms; }, limits.terms);
    bindChipInput('ex-in', 'excl', function () { return state.excl; }, limits.exclude);
    $('ex-sugs').addEventListener('click', function (e) { var b = e.target.closest('.sug'); if (b) addTo(state.excl, b.getAttribute('data-w'), limits.exclude); });
    $('plats').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || b.disabled) return;
      var p = b.getAttribute('data-p'), i = state.sel.indexOf(p);
      if (i === -1) state.sel.push(p); else state.sel.splice(i, 1);
      renderPlats();
    });
    $('conds').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      var k = b.getAttribute('data-v'), i = state.conds.indexOf(k);
      if (i === -1) state.conds.push(k); else state.conds.splice(i, 1);
      if (state.conds.length === CONDS.length) state.conds = [];
      renderOpts();
    });
    $('deliv').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) { state.deliv = b.getAttribute('data-v'); renderOpts(); } });
    ['min', 'max'].forEach(function (id) { $(id).addEventListener('input', function () { $(id).value = $(id).value.replace(/\D/g, ''); renderPreview(); }); });
    ['dist', 'fixed', 'quiet', 'qfrom', 'qto'].forEach(function (id) { $(id).addEventListener('change', renderOpts); });
    $('postcode').addEventListener('input', renderOpts);
    $('postcode').addEventListener('blur', function () {
      var v = $('postcode').value.toUpperCase().replace(/\s+/g, ''); $('postcode').value = v;
      if (v && !$('dist').value && !$('dist').disabled) { $('dist').value = '25'; renderOpts(); }
    });
    $('qfrom').innerHTML = $('qto').innerHTML = Array.from({ length: 24 }, function (_, h) { return '<option value="' + h + '">' + hh(h) + '</option>'; }).join('');

    $('list').addEventListener('click', function (e) {
      var row = e.target.closest('.sitem'); if (!row || e.target.closest('.sw')) return;
      setForm(findSearch(+row.getAttribute('data-id'))); openEditor();
    });
    $('list').addEventListener('change', async function (e) {
      var row = e.target.closest('.sitem'); if (!row) return;
      var s = findSearch(+row.getAttribute('data-id'));
      try { await api('PATCH', '/api/searches/' + s.id, { active: !s.active }); } catch (err) { toast(err.message); }
      await loadSearches().catch(function () {});
    });
    $('addbtn').addEventListener('click', function () { setForm(null); openEditor(); if (!isMobile()) $('term-in').focus(); });
    $('cancel').addEventListener('click', function () { setForm(null); closeEditor(); });
    $('edclose').addEventListener('click', closeEditor);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && isMobile() && $('editor').classList.contains('open')) closeEditor(); });
    $('save').addEventListener('click', save);
    $('delbtn').addEventListener('click', remove);
    // Kopie: zelfde instellingen als nieuwe zoekopdracht, handig om een variant te testen
    $('dupbtn').addEventListener('click', async function () {
      var body = formBody(); body.name = (body.name || state.terms[0] || 'Zoekopdracht').slice(0, 33) + ' kopie';
      $('dupbtn').disabled = true;
      try { var r = await api('POST', '/api/searches', body); await loadSearches(); toast('Kopie gemaakt'); setForm(findSearch(r.id)); openEditor(); }
      catch (e) { toast(e.message); }
      $('dupbtn').disabled = false;
    });
    $('billingbody').addEventListener('click', async function (e) {
      var b = e.target.closest('button'); if (!b) return;
      b.disabled = true;
      try {
        var r = b.id === 'portal' ? await api('POST', '/api/portal') : await api('POST', '/api/checkout', { interval: b.getAttribute('data-int') });
        location.href = r.url;
      } catch (err) { toast(err.message); b.disabled = false; }
    });
    $('pause').addEventListener('click', async function () {
      var next = !state.me.user.paused;
      try { await api('POST', '/api/pause', { paused: next }); state.me.user.paused = next; render(); toast(next ? 'Alle meldingen staan op pauze' : 'Meldingen staan weer aan'); }
      catch (e) { toast(e.message); }
    });
    $('logout').addEventListener('click', async function () { try { await api('POST', '/logout'); } catch (e) {} location.href = '/'; });
    $('retry').addEventListener('click', init);
  }

  async function init() {
    show('loading');
    try {
      state.me = await api('GET', '/api/me');
      if (state.me.limits) Object.keys(limits).forEach(function (k) { if (state.me.limits[k] > 0) limits[k] = state.me.limits[k]; });
      state.searches = await api('GET', '/api/searches');
    } catch (e) {
      show(e.status === 401 || e.status === 403 || e.status === 404 ? 'login' : 'error');
      return;
    }
    show('app');
    setForm(null); render();
    if (location.search.indexOf('upgraded=1') !== -1) {
      toast('Je abonnement is actief. Maak je eerste zoekopdracht.');
      try { history.replaceState(null, '', location.pathname); } catch (e) {}
    }
  }

  // Ligt een platform eruit, dan zeggen we dat eerlijk in plaats van stil niks te sturen
  function platformNote(platforms) {
    var names = { marktplaats: 'Marktplaats', vinted: 'Vinted', ebay: 'eBay' };
    var down = Object.keys(names).filter(function (p) {
      var s = platforms && platforms[p];
      return s && s.ok === false && s.downSince && Date.now() - Date.parse(s.downSince) > 5 * 60 * 1000;
    }).map(function (p) { return names[p]; });
    var el = $('platnote');
    if (!down.length) { el.hidden = true; return; }
    var list = down.length === 1 ? down[0] : down.slice(0, -1).join(', ') + ' en ' + down[down.length - 1];
    el.textContent = list + (down.length === 1 ? ' geeft' : ' geven') + ' op dit moment geen resultaten. ' +
      (down.length === 3 ? 'We proberen het steeds opnieuw.' : 'De rest loopt gewoon door, en we pakken ' + (down.length === 1 ? 'het' : 'ze') + ' vanzelf weer op.');
    el.hidden = false;
  }

  bind();
  init();
  fetch('/api/status').then(function (r) { return r.json(); }).then(function (d) { platformNote(d.platforms); }).catch(function () {});
  fetch('/api/live-feed').then(function (r) { return r.json(); }).then(function (d) { state.live = d.items || []; if (state.me) renderPreview(); }).catch(function () {});
})();
