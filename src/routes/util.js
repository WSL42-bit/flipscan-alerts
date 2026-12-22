// Kleine helpers voor de routes

// Express 4 vangt fouten in async functies niet zelf op. Zonder dit crasht de server bij één mislukte query.
function wrap(fn) {
  return function (req, res, next) { Promise.resolve(fn(req, res, next)).catch(next); };
}

// Knop onder een botbericht die het dashboard opent (ondertekende link, 15 minuten geldig)
function loginButton(auth, chatId) {
  return { reply_markup: { inline_keyboard: [[{ text: '⚙️ Open dashboard', url: auth.loginLink(chatId) }]] } };
}

module.exports = { wrap: wrap, loginButton: loginButton };
