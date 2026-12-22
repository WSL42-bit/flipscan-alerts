// FlipScan home: alles wat op echte advertenties uit /api/live-feed draait
// (zoekconsole, dealmuur, melding, grid met platformfilter, telefoon).
(function () {
  var FS = window.FlipScan;
  if (!FS || !window.fetch || !document.getElementById('wall')) return;
  var el = FS.el, reduce = FS.reduce;
  var $ = function (id) { return document.getElementById(id); };
  var LABEL = { marktplaats: 'Marktplaats', vinted: 'Vinted', ebay: 'eBay' };
  var DOT = { marktplaats: 'mp', vinted: 'vi', ebay: 'eb' };
  var EMOJI = { marktplaats: '🟠', vinted: '🟢', ebay: '🔵' };
  var items = [], tab = '';

  function euro(n) { return '€' + (Math.round(n * 100) / 100).toLocaleString('nl-NL', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }); }
  function ago(iso) {
    if (!iso) return '';
    var m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    return m < 1 ? 'zojuist' : m + ' min geleden';
  }
  function pic(it) {
    var i = el('img'); i.src = it.image; i.alt = ''; i.decoding = 'async'; i.loading = 'lazy'; i.referrerPolicy = 'no-referrer';
    i.addEventListener('error', function () { var c = i.closest('.dcard,.deal,.hit,.msg'); if (c) c.hidden = true; });
    return i;
  }
  function link(cls, it) { var a = el('a', cls); a.href = it.url; a.target = '_blank'; a.rel = 'noopener nofollow'; return a; }
  function where(it) { var w = el('span'); w.appendChild(el('i', 'dot ' + DOT[it.platform])); w.appendChild(document.createTextNode(LABEL[it.platform] + (it.location ? ' · ' + it.location : ''))); return w; }
  // Verschil met de mediaan van de vraagprijzen in dezelfde check (alleen tonen als het echt scheelt)
  function offText(it) {
    if (!it.median || !it.price) return '';
    var pct = Math.round((1 - it.price / it.median) * 100);
    return pct >= 10 && pct <= 60 ? pct + '% onder gem.' : '';
  }
  // Afwisselen per zoekopdracht, zodat je niet 8x hetzelfde product ziet
  function mix(data) {
    var raw = (data.items || []).filter(function (it) { return it.image && it.price && LABEL[it.platform]; });
    var groups = {}, order = [], out = [];
    raw.forEach(function (it) { if (!groups[it.query]) { groups[it.query] = []; order.push(it.query); } groups[it.query].push(it); });
    for (var r = 0; out.length < raw.length; r++) order.forEach(function (q) { if (groups[q][r]) out.push(groups[q][r]); });
    return out;
  }

  // ---------- Dealmuur ----------
  var wallSig = '', band = null, bandPos = 0, bandPause = 0;
  function wallCard(it) {
    var a = link('dcard', it), p = el('div', 'pic'), m = el('div', 'meta'), off = offText(it);
    p.appendChild(pic(it)); p.appendChild(el('span', 'price', euro(it.price)));
    if (off) p.appendChild(el('span', 'off', off));
    m.appendChild(el('b', null, it.title)); m.appendChild(where(it));
    a.appendChild(p); a.appendChild(m);
    return a;
  }
  function buildWall() {
    var sig = items.map(function (it) { return it.id; }).join('|');
    if (sig === wallSig) return;
    wallSig = sig;
    var cols = FS.all('.wall-col', $('wall')), per = Math.max(4, Math.ceil(items.length / cols.length));
    cols.forEach(function (col, ci) {
      var list = [];
      for (var k = 0; k < per; k++) list.push(items[(ci * per + k) % items.length]);
      col.textContent = '';
      list.concat(list).forEach(function (it) { col.appendChild(wallCard(it)); });
    });
    if (window.matchMedia('(max-width:900px)').matches) startBand(cols[0]);
  }
  // Mobiel: één band die rustig doorloopt. Zelf vegen kan altijd, daarna loopt hij na 3 seconden weer verder.
  function startBand(col) {
    if (band) return;
    band = col;
    var pause = function () { bandPause = Date.now() + 3000; };
    ['touchstart', 'touchmove', 'pointerdown', 'wheel'].forEach(function (ev) { col.addEventListener(ev, pause, { passive: true }); });
    col.addEventListener('scroll', function () { if (Date.now() < bandPause) bandPos = col.scrollLeft; }, { passive: true });
    if (reduce) return;
    var last = performance.now();
    (function loop(t) {
      var dt = Math.min(64, t - last); last = t;
      if (!document.hidden && Date.now() >= bandPause) {
        var half = band.scrollWidth / 2;
        bandPos += dt * 0.03;
        if (half > 0 && bandPos >= half) bandPos -= half;
        band.scrollLeft = bandPos;
      }
      requestAnimationFrame(loop);
    })(last);
  }

  // ---------- Grid met platformfilter ----------
  function dealCard(it) {
    var a = link('deal', it), p = el('div', 'pic'), b = el('div', 'body'), off = offText(it), m = where(it);
    p.appendChild(pic(it)); if (off) p.appendChild(el('span', 'off', off));
    m.className = 'm';
    b.appendChild(el('span', 'p', euro(it.price))); b.appendChild(el('span', 't', it.title)); b.appendChild(m);
    a.appendChild(p); a.appendChild(b);
    return a;
  }
  function buildGrid() {
    var grid = $('live-grid'); if (!grid) return;
    var list = items.filter(function (it) { return !tab || it.platform === tab; }).slice(0, 8);
    grid.textContent = '';
    list.forEach(function (it) { grid.appendChild(dealCard(it)); });
    if (!list.length) grid.appendChild(el('p', 'none', 'Van dit platform zat er niks in de laatste check.'));
  }
  FS.all('#live-tabs button').forEach(function (b) {
    b.addEventListener('click', function () {
      tab = b.getAttribute('data-p');
      FS.all('#live-tabs button').forEach(function (o) { o.setAttribute('aria-pressed', o === b ? 'true' : 'false'); });
      buildGrid();
    });
  });

  // ---------- Zoekconsole in de hero ----------
  var hq = $('hunt-q'), hm = $('hunt-max'), hits = $('hunt-hits'), out = $('hunt-out');
  var baseText = out ? out.innerHTML : '', demo = null, typing = false;
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function find(q, max) {
    var words = q.toLowerCase().split(/\s+/).filter(function (w) { return w.length > 1; });
    if (!words.length) return [];
    return items.filter(function (it) {
      var t = it.title.toLowerCase();
      return words.every(function (w) { return t.indexOf(w) !== -1; }) && (!max || it.price <= max);
    }).sort(function (a, b) { return a.price - b.price; });
  }
  function showHits(list, emptyText) {
    hits.textContent = '';
    list.slice(0, 3).forEach(function (it) {
      var a = link('hit in', it), d = el('div'), sm = el('small'), w = where(it);
      while (w.firstChild) sm.appendChild(w.firstChild);
      d.appendChild(el('b', null, it.title)); d.appendChild(sm);
      a.appendChild(pic(it)); a.appendChild(d); a.appendChild(el('span', 'num', euro(it.price)));
      hits.appendChild(a);
    });
    if (!list.length) { var e = el('div', 'hunt-empty'); e.appendChild(el('i')); e.appendChild(el('span', null, emptyText)); hits.appendChild(e); }
  }
  function huntUpdate() {
    var q = hq.value.trim(), max = parseInt(hm.value || '', 10) || 0;
    if (q.length < 2) { out.innerHTML = baseText; if (demo) showHits(find(demo[0], demo[1]), ''); return; }
    var list = find(q, max), label = '<b>' + esc(q) + '</b>' + (max ? ' tot €' + max : '');
    showHits(list, 'Staat niet in onze laatste check van populaire zoektermen. Met je eigen zoekopdracht hoor je het zodra er een online komt.');
    out.innerHTML = list.length
      ? 'In onze laatste check ' + (list.length === 1 ? 'stond <b>1</b> advertentie' : 'stonden <b>' + list.length + '</b> advertenties') + ' voor ' + label + ', de goedkoopste voor <b>' + euro(list[0].price) + '</b>. Met een melding zie je de volgende als eerste.'
      : 'Je krijgt een melding zodra er een nieuwe advertentie voor ' + label + ' online komt op Marktplaats, Vinted of eBay.';
  }
  // Voorbeelden komen uit de check zelf: de zoekterm typt zich in en de echte treffers verschijnen eronder
  function startDemo() {
    var seen = {}, ex = [];
    items.forEach(function (it) {
      if (seen[it.query]) return; seen[it.query] = 1;
      var all = find(it.query, 0);
      if (all.length < 2) return;
      ex.push([it.query, Math.ceil(all[Math.min(all.length - 1, 2)].price / 10) * 10]);
    });
    if (!ex.length) return;
    demo = ex[0]; hq.placeholder = demo[0]; hm.placeholder = demo[1]; huntUpdate();
    if (reduce || typing || ex.length < 2) return;
    typing = true;
    var ei = 0, ci = demo[0].length, hold = 30, del = true;
    setInterval(function () {
      if (hq.value || hm.value || document.activeElement === hq || document.activeElement === hm || document.hidden) return;
      if (hold > 0) { hold--; return; }
      ci += del ? -2 : 1;
      var w = ex[ei][0];
      hq.placeholder = w.slice(0, Math.max(0, ci)) || ' ';
      if (del && ci <= 0) { del = false; ei = (ei + 1) % ex.length; hm.placeholder = ex[ei][1]; }
      else if (!del && ci >= w.length) { del = true; hold = 34; demo = ex[ei]; showHits(find(demo[0], demo[1]), ''); }
    }, 95);
  }
  if (hq && hm && hits && out) {
    hq.addEventListener('input', huntUpdate);
    hm.addEventListener('input', function () { hm.value = hm.value.replace(/\D/g, ''); huntUpdate(); });
  }

  // ---------- Telefoon: echte advertenties in de vorm van de Telegram melding ----------
  function msgCard(it, isNew) {
    var m = el('div', 'msg' + (isNew ? ' in' : '')), p = el('div', 'msg-pic'), a = link('', it);
    p.appendChild(pic(it)); m.appendChild(p);
    m.appendChild(el('b', null, it.title));
    m.appendChild(el('span', null, '💶 €' + it.price.toFixed(2).replace('.', ',')));
    m.appendChild(el('span', null, EMOJI[it.platform] + ' ' + LABEL[it.platform] + (it.location ? ' · ' + it.location : '')));
    m.appendChild(el('span', null, '🔎 ' + it.query));
    a.textContent = 'Bekijk advertentie'; m.appendChild(a);
    return m;
  }
  function startPhone() {
    var feed = $('feed'); if (!feed) return;
    var list = items.slice().reverse(), i = 2, visible = true;
    feed.textContent = '';
    feed.appendChild(msgCard(list[0])); if (list[1]) feed.appendChild(msgCard(list[1]));
    $('feed-status').textContent = 'echte advertenties';
    if (reduce || list.length < 3) return;
    if ('IntersectionObserver' in window) new IntersectionObserver(function (e) { visible = e[0].isIntersecting; }).observe(feed);
    setInterval(function () {
      if (document.hidden || !visible) return;
      feed.appendChild(msgCard(list[i++ % list.length], true));
      while (feed.children.length > 4) feed.removeChild(feed.firstChild);
    }, 4200);
  }
  function phoneFallback() {
    var feed = $('feed'); if (!feed) return;
    feed.textContent = '';
    var m = el('div', 'msg');
    ['iPhone 13 128GB zwart', '💶 €220,00', '🟠 Marktplaats · Utrecht', '🔎 iphone 13'].forEach(function (t, i) { m.appendChild(el(i ? 'span' : 'b', null, t)); });
    m.appendChild(el('a', null, 'Bekijk advertentie'));
    feed.appendChild(m);
    $('feed-status').textContent = 'voorbeeld';
  }

  // ---------- Melding in de hoek van de hero (alleen op grote schermen) ----------
  function startPing() {
    var ping = $('ping');
    if (!ping || reduce || window.matchMedia('(max-width:900px)').matches) return;
    var n = 0;
    var show = function () {
      if (document.hidden || window.scrollY > window.innerHeight * 0.6) return;
      var it = items[(n++ * 5 + 3) % items.length], d = el('div'), sm = el('small');
      ping.href = it.url; ping.target = '_blank'; ping.rel = 'noopener nofollow';
      ping.textContent = '';
      sm.appendChild(el('span', 'bell')).innerHTML = '<svg viewBox="0 0 16 16" fill="none"><path d="M3 11.5V6.5a5 5 0 0 1 10 0v5l1.5 1.5h-13L3 11.5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';
      sm.appendChild(document.createTextNode('FlipScan · nu'));
      d.appendChild(sm); d.appendChild(el('b', null, it.title)); d.appendChild(el('em', null, euro(it.price) + ' · ' + LABEL[it.platform]));
      ping.appendChild(pic(it)); ping.appendChild(d);
      ping.classList.add('show');
      setTimeout(function () { ping.classList.remove('show'); }, 3800);
    };
    setTimeout(show, 2400);
    setInterval(show, 7600);
  }

  // ---------- Statusregels ----------
  function status(data) {
    var when = ago(data.updatedAt);
    if ($('hero-live')) $('hero-live').textContent = 'Live' + (data.checked ? ' · ' + data.checked + ' advertenties net gecheckt' : '');
    if ($('live-meta')) $('live-meta').textContent = 'Laatste check ' + when + (data.checked ? ' · ' + data.checked + ' bekeken' : '');
    FS.all('[data-live-status]').forEach(function (e) { e.textContent = 'Laatste check ' + when; });
    FS.all('#live-tabs button[data-p]').forEach(function (b) {
      var p = b.getAttribute('data-p');
      if (p) b.disabled = !items.some(function (it) { return it.platform === p; });
    });
  }

  var started = false;
  function load() {
    if (document.hidden && started) return;
    fetch('/api/live-feed').then(function (r) { return r.json(); }).then(function (data) {
      var next = mix(data);
      if (!next.length) throw new Error('leeg');
      items = next;
      buildWall(); buildGrid(); status(data);
      if (!started) { started = true; startDemo(); startPhone(); startPing(); }
      else if (hq) huntUpdate();
    }).catch(function () {
      if (started) return;
      // Geen advertenties beschikbaar: de blokken die erop leunen verbergen, de rest van de pagina blijft staan
      $('wall').hidden = true;
      var hero = $('wall').closest('.hero'); if (hero) hero.classList.add('no-feed');
      if ($('live')) $('live').hidden = true;
      if (hits) hits.hidden = true;
      phoneFallback();
    });
  }
  load();
  setInterval(load, 90 * 1000);
})();
