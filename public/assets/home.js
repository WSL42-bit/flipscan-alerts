// FlipScan home: winst-calculator en de tijdlijn van "de race".
(function () {
  var FS = window.FlipScan || { reduce: false, all: function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); } };

  // ---------- Winst-calculator ----------
  var calc = document.getElementById('calc');
  if (calc) {
    var budget = calc.querySelector('#budget'), margin = calc.querySelector('#margin'), segs = FS.all('.seg button', calc);
    var turns = 2, SUB = 14.99;
    var euro = function (n) { return (n < 0 ? '-' : '') + '€' + Math.abs(Math.round(n)).toLocaleString('nl-NL'); };
    var set = function (id, text) { calc.querySelector(id).textContent = text; };
    var update = function () {
      var gross = +budget.value * turns * (+margin.value / 100);
      set('#out-budget', euro(+budget.value));
      set('#out-margin', margin.value + '%');
      set('#res-month', euro(gross));
      set('#res-flips', turns + 'x per maand');
      set('#res-net', euro(gross - SUB));
      set('#res-year', euro((gross - SUB) * 12));
    };
    budget.addEventListener('input', update);
    margin.addEventListener('input', update);
    segs.forEach(function (s) {
      s.addEventListener('click', function () {
        segs.forEach(function (o) { o.setAttribute('aria-pressed', o === s ? 'true' : 'false'); });
        turns = +s.getAttribute('data-turns');
        update();
      });
    });
    update();
  }

  // ---------- De race: de tijdlijn loopt één keer door zodra hij in beeld komt ----------
  var board = document.querySelector('[data-race]');
  if (board && 'IntersectionObserver' in window && !FS.reduce) {
    var steps = FS.all('[data-step]', board);
    board.classList.add('play');
    var io = new IntersectionObserver(function (entries) {
      if (!entries[0].isIntersecting) return;
      io.disconnect();
      var n = 0;
      (function tick() {
        steps.forEach(function (s) { if (+s.getAttribute('data-step') <= n) s.classList.add('on'); });
        board.style.setProperty('--p', Math.min(1, (n + 1) / 6));
        if (n++ < 5) setTimeout(tick, n === 4 ? 1500 : 850);
      })();
    }, { threshold: 0.35 });
    io.observe(board);
  }
})();
