// Meting van de worker, in het geheugen (laatste uur). Zo weten we wat we echt halen
// in plaats van wat we hopen: hoe vaak wordt er gecheckt en hoe snel komt een melding aan.
var WINDOW_MS = 60 * 60 * 1000;
var MAX_SAMPLES = 20000;

function median(values) {
  var v = values.filter(function (x) { return x != null && !isNaN(x); }).sort(function (a, b) { return a - b; });
  if (!v.length) return null;
  return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
}
function percentile(values, p) {
  var v = values.filter(function (x) { return x != null && !isNaN(x); }).sort(function (a, b) { return a - b; });
  return v.length ? v[Math.min(v.length - 1, Math.floor(v.length * p))] : null;
}

function createMetrics(windowMs) {
  windowMs = windowMs || WINDOW_MS;
  var checks = [], sends = [], errors = [], failures = [], lastTick = null;

  function keep(list, sample) {
    list.push(sample);
    var from = Date.now() - windowMs;
    while (list.length && (list[0].at < from || list.length > MAX_SAMPLES)) list.shift();
  }
  function recent(list) {
    var from = Date.now() - windowMs;
    return list.filter(function (x) { return x.at >= from; });
  }
  function pick(list, key) { return list.map(function (x) { return x[key]; }); }

  return {
    // gapSec = tijd sinds de vorige check van dezelfde zoekopdracht, ms = duur van deze check
    check: function (s) { keep(checks, { at: Date.now(), gapSec: s.gapSec, ms: s.ms }); },
    // queueSec = van eerst gezien tot verstuurd, ageSec = van plaatsing tot verstuurd (als het platform de tijd geeft)
    sent: function (s) { keep(sends, { at: Date.now(), queueSec: s.queueSec, ageSec: s.ageSec }); },
    sendFailed: function () { keep(failures, { at: Date.now() }); },
    scrapeError: function (platform) { keep(errors, { at: Date.now(), platform: platform }); },
    tick: function (info) { lastTick = Object.assign({ at: new Date().toISOString() }, info); },
    summary: function () {
      var c = recent(checks), s = recent(sends), e = recent(errors);
      var ages = pick(s, 'ageSec').filter(function (x) { return x != null; });
      var byPlatform = {};
      e.forEach(function (x) { byPlatform[x.platform] = (byPlatform[x.platform] || 0) + 1; });
      return {
        windowMin: Math.round(windowMs / 60000),
        checks: c.length,
        medianGapSec: median(pick(c, 'gapSec')),
        p90GapSec: percentile(pick(c, 'gapSec'), 0.9),
        medianCheckMs: median(pick(c, 'ms')),
        sent: s.length,
        sendFailures: recent(failures).length,
        medianQueueSec: median(pick(s, 'queueSec')),
        medianAgeSec: median(ages),
        ageSamples: ages.length,
        scrapeErrors: byPlatform,
        lastTick: lastTick
      };
    }
  };
}

module.exports = createMetrics;
module.exports.median = median;
