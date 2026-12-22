// Telegram bot: ontvangt berichten via /tg/webhook en voert de commando's uit
var express = require('express');
var util = require('./util');

var COND_LABEL = { nieuw: 'nieuw', zgan: 'zo goed als nieuw', gebruikt: 'gebruikt' };

// Extra filters van een zoekopdracht als één regel tekst voor /zoekopdrachten
function extraText(s) {
  var f = [];
  if (s.conditions && s.conditions.length) f.push(s.conditions.map(function (c) { return COND_LABEL[c] || c; }).join(' of '));
  if (s.postcode && s.distance_km) f.push('< ' + s.distance_km + ' km van ' + s.postcode);
  if (s.delivery) f.push('alleen ' + s.delivery);
  if (s.fixed_only) f.push('vaste prijs');
  if (s.quiet_from != null && s.quiet_to != null) f.push('stil ' + s.quiet_from + ':00 tot ' + s.quiet_to + ':00');
  return f.length ? '\n    ' + f.join(' · ') : '';
}

module.exports = function (ctx) {
  var router = express.Router();
  var pool = ctx.pool, tg = ctx.telegram, growth = ctx.growth, config = ctx.config;
  function button(chatId) { return util.loginButton(ctx.auth, chatId); }

  // Geeft true terug als dit een nieuwe gebruiker is (xmax = 0: de rij is net aangemaakt)
  async function upsertUser(from, chatId) {
    var r = await pool.query(
      'INSERT INTO alert_users (chat_id, username, first_name) VALUES ($1,$2,$3) ' +
      'ON CONFLICT (chat_id) DO UPDATE SET username=$2, first_name=$3 RETURNING (xmax = 0) AS is_new',
      [chatId, from.username || null, from.first_name || null]);
    return !!(r.rows[0] && r.rows[0].is_new);
  }

  async function handle(update) {
    var m = update && update.message;
    if (!m || typeof m.text !== 'string' || !m.chat || m.chat.type !== 'private' || !m.from) return;
    var chatId = m.chat.id;
    var cmd = m.text.split(' ')[0].split('@')[0].toLowerCase();
    var arg = m.text.split(' ').slice(1).join(' ').trim();
    var isNew = await upsertUser(m.from, chatId);

    if (cmd === '/start' || cmd === '/login') {
      // Bron of referral vastleggen: t.me/<bot>?start=src_tiktok of ?start=ref_CODE (alleen voor nieuwe gebruikers)
      if (cmd === '/start') {
        try { await growth.onStart(chatId, arg, isNew); } catch (e) { console.error('[growth] start:', e.message); }
      }
      return tg.sendMessage(chatId,
        (cmd === '/start' ? '👋 Welkom bij <b>FlipScan Alerts</b>!\n\nJe krijgt hier binnen een minuut een melding zodra er een nieuwe advertentie op Marktplaats, Vinted of eBay verschijnt die past bij jouw zoekopdracht.\n\nDe eerste ' + config.TRIAL_DAYS + ' dagen zijn gratis, daarna ' + config.PLANS.week.price + ' per week of ' + config.PLANS.month.price + ' per maand.\n\n' : '') +
        'Tik op de knop om je zoekopdrachten in te stellen (link is 15 min geldig).', button(chatId));
    }
    if (cmd === '/admin') {
      var ok = await growth.claimAdmin(chatId, arg);
      return tg.sendMessage(chatId, ok ? '✅ Je bent nu beheerder. Stuur /stats, en je krijgt elke ochtend om 09:00 het rapport.' : 'Code klopt niet.');
    }
    if (cmd === '/video') {
      if (!(await growth.isAdminChat(m.from, chatId))) return tg.sendMessage(chatId, 'Dit commando is alleen voor de beheerder.');
      await tg.sendMessage(chatId, '🎬 Video wordt gemaakt, duurt ongeveer een minuut...');
      ctx.video.sendTo(chatId).catch(function (e) {
        console.error('[video]', e.message);
        tg.sendMessage(chatId, 'Video maken mislukt: ' + tg.esc(String(e.message).slice(0, 200)));
      });
      return;
    }
    if (cmd === '/stats') {
      if (!(await growth.isAdminChat(m.from, chatId))) return tg.sendMessage(chatId, 'Dit commando is alleen voor de beheerder.');
      await growth.registerAdmin(chatId);
      return tg.sendMessage(chatId, await growth.statsText() + '\n\n<i>Je krijgt dit rapport elke ochtend om 09:00.</i>');
    }
    if (cmd === '/zoekopdrachten') {
      var r = await pool.query('SELECT name, query, terms, exclude, platforms, min_price, max_price, postcode, distance_km, conditions, delivery, fixed_only, quiet_from, quiet_to, active FROM alert_searches WHERE chat_id=$1 ORDER BY created_at, id', [chatId]);
      if (!r.rows.length) return tg.sendMessage(chatId, 'Je hebt nog geen zoekopdrachten.', button(chatId));
      var lines = r.rows.map(function (s) {
        var price = s.min_price > 0 || s.max_price != null ? ' (€' + (s.min_price || 0) + ' tot €' + (s.max_price != null ? s.max_price : '∞') + ')' : '';
        var terms = (s.terms && s.terms.length ? s.terms : [s.query]).join(', ');
        return (s.active ? '✅ ' : '⏸ ') + '<b>' + tg.esc(s.name || s.query) + '</b>' + price + '\n    ' + tg.esc(terms) +
          (s.exclude && s.exclude.length ? '\n    zonder: ' + tg.esc(s.exclude.join(', ')) : '') + '\n    ' + s.platforms.join(', ') + extraText(s);
      });
      return tg.sendMessage(chatId, lines.join('\n'), button(chatId));
    }
    if (cmd === '/pauze') {
      await pool.query('UPDATE alert_users SET paused=TRUE WHERE chat_id=$1', [chatId]);
      return tg.sendMessage(chatId, '⏸ Meldingen staan op pauze. Stuur /hervat om weer te starten.');
    }
    if (cmd === '/hervat') {
      await pool.query('UPDATE alert_users SET paused=FALSE WHERE chat_id=$1', [chatId]);
      return tg.sendMessage(chatId, '▶️ Meldingen staan weer aan.');
    }
    return tg.sendMessage(chatId, 'Commando\'s:\n/login  dashboard openen\n/zoekopdrachten  overzicht\n/pauze  meldingen pauzeren\n/hervat  meldingen hervatten');
  }

  // Telegram krijgt direct 200 (anders stuurt het hetzelfde bericht opnieuw), daarna pas verwerken.
  // Alleen verzoeken met ons geheime token tellen. Zonder bot token staat de webhook dicht.
  router.post('/tg/webhook', function (req, res) {
    res.sendStatus(200);
    var secret = tg.webhookSecret(ctx.env.TELEGRAM_BOT_TOKEN);
    if (!secret || req.headers['x-telegram-bot-api-secret-token'] !== secret) return;
    handle(req.body).catch(function (e) { console.error('bot fout:', e.message); });
  });

  return router;
};
