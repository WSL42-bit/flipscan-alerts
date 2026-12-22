// Databaseverbinding en schema. init() is alleen additief: het maakt tabellen en kolommen aan
// als ze er nog niet zijn en gooit nooit iets weg. Eenmalige datacorrecties staan in MIGRATIONS.
var Pool = require('pg').Pool;

function isLocal(url) {
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname); } catch (e) { return false; }
}

function createPool(url) {
  var p = new Pool({
    connectionString: url,
    ssl: url && !isLocal(url) ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 10000
  });
  // Een weggevallen verbinding mag de server niet laten crashen, de pool maakt zelf een nieuwe
  p.on('error', function (e) { console.error('[db] verbinding:', e.message); });
  return p;
}

var pool = createPool(process.env.DATABASE_URL);

var SCHEMA = [
  'CREATE TABLE IF NOT EXISTS alert_users (' +
  ' chat_id BIGINT PRIMARY KEY,' +
  ' username TEXT,' +
  ' first_name TEXT,' +
  ' tier TEXT NOT NULL DEFAULT \'free\',' +
  ' stripe_customer_id TEXT,' +
  ' stripe_subscription_id TEXT,' +
  ' paused BOOLEAN NOT NULL DEFAULT FALSE,' +
  ' created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())',
  'CREATE TABLE IF NOT EXISTS alert_searches (' +
  ' id SERIAL PRIMARY KEY,' +
  ' chat_id BIGINT NOT NULL REFERENCES alert_users(chat_id) ON DELETE CASCADE,' +
  ' query TEXT NOT NULL,' +
  ' platforms TEXT[] NOT NULL,' +
  ' min_price INTEGER,' +
  ' max_price INTEGER,' +
  ' active BOOLEAN NOT NULL DEFAULT TRUE,' +
  ' seeded BOOLEAN NOT NULL DEFAULT FALSE,' +
  ' last_checked_at TIMESTAMPTZ,' +
  ' created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())',
  // alert_seen: elke advertentie die we voor een zoekopdracht al kennen. pending = melding staat nog in de wachtrij.
  'CREATE TABLE IF NOT EXISTS alert_seen (' +
  ' search_id INTEGER NOT NULL REFERENCES alert_searches(id) ON DELETE CASCADE,' +
  ' platform TEXT NOT NULL,' +
  ' item_id TEXT NOT NULL,' +
  ' created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),' +
  ' PRIMARY KEY (search_id, platform, item_id))',
  'ALTER TABLE alert_users ADD COLUMN IF NOT EXISTS plan_interval TEXT',
  'ALTER TABLE alert_seen ADD COLUMN IF NOT EXISTS payload JSONB',
  'ALTER TABLE alert_seen ADD COLUMN IF NOT EXISTS pending BOOLEAN NOT NULL DEFAULT FALSE',
  'ALTER TABLE alert_seen ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE alert_seen ADD COLUMN IF NOT EXISTS retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
  'CREATE INDEX IF NOT EXISTS alert_seen_pending ON alert_seen(search_id, retry_at) WHERE pending',
  'ALTER TABLE alert_searches ADD COLUMN IF NOT EXISTS name TEXT',
  'ALTER TABLE alert_searches ADD COLUMN IF NOT EXISTS terms TEXT[]',
  'ALTER TABLE alert_searches ADD COLUMN IF NOT EXISTS exclude TEXT[]',
  'ALTER TABLE alert_searches ADD COLUMN IF NOT EXISTS postcode TEXT',
  'ALTER TABLE alert_searches ADD COLUMN IF NOT EXISTS distance_km INTEGER',
  'ALTER TABLE alert_searches ADD COLUMN IF NOT EXISTS conditions TEXT[]',
  'ALTER TABLE alert_searches ADD COLUMN IF NOT EXISTS delivery TEXT',
  'ALTER TABLE alert_searches ADD COLUMN IF NOT EXISTS fixed_only BOOLEAN NOT NULL DEFAULT FALSE',
  'ALTER TABLE alert_searches ADD COLUMN IF NOT EXISTS quiet_from SMALLINT',
  'ALTER TABLE alert_searches ADD COLUMN IF NOT EXISTS quiet_to SMALLINT',
  'CREATE INDEX IF NOT EXISTS alert_searches_chat ON alert_searches(chat_id)',
  // Per zoekopdracht en platform: is de eerste stille check (de baseline) al gedaan?
  'CREATE TABLE IF NOT EXISTS alert_platform_state (' +
  ' search_id INTEGER NOT NULL REFERENCES alert_searches(id) ON DELETE CASCADE,' +
  ' platform TEXT NOT NULL, PRIMARY KEY(search_id, platform))',
  // Groei: bron, referral, founder en abonnementsstatus (gebruikt door de bot, de Stripe webhook en /stats)
  'ALTER TABLE alert_users ADD COLUMN IF NOT EXISTS ref_code TEXT',
  'ALTER TABLE alert_users ADD COLUMN IF NOT EXISTS referred_by BIGINT',
  'ALTER TABLE alert_users ADD COLUMN IF NOT EXISTS source TEXT',
  'ALTER TABLE alert_users ADD COLUMN IF NOT EXISTS founder BOOLEAN NOT NULL DEFAULT FALSE',
  'ALTER TABLE alert_users ADD COLUMN IF NOT EXISTS ref_rewarded BOOLEAN NOT NULL DEFAULT FALSE',
  'ALTER TABLE alert_users ADD COLUMN IF NOT EXISTS pending_credit_cents INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE alert_users ADD COLUMN IF NOT EXISTS sub_status TEXT',
  'ALTER TABLE alert_users ADD COLUMN IF NOT EXISTS paid_since TIMESTAMPTZ',
  'CREATE UNIQUE INDEX IF NOT EXISTS alert_users_ref_code ON alert_users(ref_code)',
  'CREATE INDEX IF NOT EXISTS alert_users_stripe_customer ON alert_users(stripe_customer_id)',
  'CREATE TABLE IF NOT EXISTS growth_kv (k TEXT PRIMARY KEY, v TEXT)',
  'CREATE TABLE IF NOT EXISTS channel_posts (item_id TEXT PRIMARY KEY, posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW())',
  // Verwerkte Stripe events, zodat een dubbel afgeleverd event niet twee keer wordt uitgevoerd
  'CREATE TABLE IF NOT EXISTS stripe_events (id TEXT PRIMARY KEY, type TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())',
  'CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())'
];

// Eenmalige correcties. Elke migratie draait precies één keer (vastgelegd in schema_migrations),
// samen met zijn markering in één transactie. Nooit een bestaande migratie aanpassen, altijd een nieuwe toevoegen.
var MIGRATIONS = [
  {
    // Oude versies vulden alert_platform_state bij elke start voor álle platforms van een zoekopdracht,
    // ook als een platform nog nooit gelukt was. De nieuwe worker zou alles van zo'n platform dan in één keer
    // als nieuw melden. Daarom: alleen een baseline waar we bewijs voor hebben (er staan advertenties van dat
    // platform in alert_seen). De rest krijgt vanzelf opnieuw een stille eerste check, zonder meldingen.
    id: '2026-12-platform-state-uit-historie',
    sql: [
      'DELETE FROM alert_platform_state p WHERE NOT EXISTS ' +
      '(SELECT 1 FROM alert_seen a WHERE a.search_id = p.search_id AND a.platform = p.platform)',
      'INSERT INTO alert_platform_state (search_id, platform) ' +
      'SELECT DISTINCT a.search_id, a.platform FROM alert_seen a JOIN alert_searches s ON s.id = a.search_id ' +
      'WHERE s.seeded = TRUE AND a.platform = ANY(s.platforms) ON CONFLICT DO NOTHING'
    ]
  },
  {
    // Een maximumprijs van 0 werd tot nu toe genegeerd, vanaf nu betekent het 'alleen gratis'.
    // Bestaande zoekopdrachten houden hun oude gedrag: geen maximum.
    id: '2026-12-max-prijs-nul',
    sql: ['UPDATE alert_searches SET max_price = NULL WHERE max_price = 0']
  }
];

async function migrate(p) {
  p = p || pool;
  for (var i = 0; i < MIGRATIONS.length; i++) {
    var m = MIGRATIONS[i];
    var client = await p.connect();
    try {
      await client.query('BEGIN');
      var first = await client.query('INSERT INTO schema_migrations (id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id', [m.id]);
      if (first.rowCount) {
        for (var j = 0; j < m.sql.length; j++) await client.query(m.sql[j]);
        console.log('[db] migratie uitgevoerd: ' + m.id);
      }
      await client.query('COMMIT');
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch (x) { /* verbinding al weg */ }
      throw e;
    } finally {
      client.release();
    }
  }
}

async function init(p) {
  p = p || pool;
  await p.query(SCHEMA.join(';\n'));
  await migrate(p);
}

// Opruimen van wat we niet meer nodig hebben. Meldingen in de wachtrij blijven altijd staan.
async function cleanup(p) {
  p = p || pool;
  await p.query("DELETE FROM alert_seen WHERE created_at < NOW() - INTERVAL '14 days' AND NOT pending");
  await p.query("DELETE FROM stripe_events WHERE created_at < NOW() - INTERVAL '90 days'");
}

module.exports = { pool: pool, init: init, migrate: migrate, cleanup: cleanup, createPool: createPool, MIGRATIONS: MIGRATIONS };
