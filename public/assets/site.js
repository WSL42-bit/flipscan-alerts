// FlipScan: gedeeld gedrag voor elke pagina (menu, bron bijhouden, in beeld komen, vaste knop).
(function () {
  var doc = document;
  var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  function all(sel, root) { return Array.prototype.slice.call((root || doc).querySelectorAll(sel)); }
  function el(tag, cls, text) { var e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  window.FlipScan = { reduce: reduce, all: all, el: el };

  // ---------- Mobiel menu ----------
  var btn = doc.querySelector('.menu-btn'), nav = doc.getElementById('nav');
  if (btn && nav) {
    var setMenu = function (open) {
      nav.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      doc.body.classList.toggle('menu-open', open);
    };
    btn.addEventListener('click', function () { setMenu(!nav.classList.contains('open')); });
    nav.addEventListener('click', function (e) { if (e.target.closest('a')) setMenu(false); });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape' && nav.classList.contains('open')) { setMenu(false); btn.focus(); } });
    window.addEventListener('resize', function () { if (window.innerWidth > 900) setMenu(false); });
  }

  // ---------- Bron bijhouden: ?ref=CODE of ?utm_source=tiktok gaat mee naar de Telegram bot ----------
  try {
    var qs = new URLSearchParams(location.search);
    var tag = qs.get('ref') ? 'ref_' + qs.get('ref') : (qs.get('utm_source') ? 'src_' + qs.get('utm_source') : null);
    if (tag) localStorage.setItem('fs_start', tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60));
    var start = localStorage.getItem('fs_start');
    if (start) all('a[href*="t.me/"][href*="start="]').forEach(function (a) { a.href = a.href.replace(/start=[^&]*/, 'start=' + start); });
  } catch (e) {}

  // ---------- Founder deal: alleen als de server hem heeft aangezet (FOUNDER_ENABLED=1) ----------
  if (doc.documentElement.hasAttribute('data-founder') && window.fetch) {
    fetch('/api/founder').then(function (r) { return r.ok ? r.json() : null; }).then(function (f) {
      if (!f || !(f.left > 0)) return;
      all('[data-founder-left]').forEach(function (e) { e.textContent = f.left; });
      all('[data-founder-box]').forEach(function (e) { e.hidden = false; });
      all('[data-sticky-text]').forEach(function (e) { e.textContent = 'Founder deal: €9,99 p/m, nog ' + f.left + ' plekken'; });
      doc.documentElement.classList.add('founder-on');
    }).catch(function () {});
  }

  // ---------- Rustig in beeld komen ----------
  // Alleen wat nog onder de vouw staat wordt eerst verborgen. Zonder JavaScript is dus alles gewoon zichtbaar.
  var reveals = all('.reveal');
  if (reveals.length && 'IntersectionObserver' in window && !reduce) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        io.unobserve(e.target);
        e.target.classList.remove('pre');
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    reveals.forEach(function (n, i) {
      if (n.getBoundingClientRect().top < window.innerHeight) return;
      n.style.transitionDelay = (i % 3) * 70 + 'ms';
      n.classList.add('pre');
      io.observe(n);
    });
  }

  // ---------- Vaste knop op mobiel zodra je voorbij de eerste schermhoogte bent ----------
  var sticky = doc.querySelector('.sticky-cta');
  if (sticky) {
    var onScroll = function () {
      var y = window.scrollY, h = window.innerHeight;
      sticky.classList.toggle('show', y > h * 0.9 && y + h < doc.documentElement.scrollHeight - 420);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }
})();
