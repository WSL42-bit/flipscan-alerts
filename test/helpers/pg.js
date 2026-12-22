// Hulp voor tests met een echte PostgreSQL. Elke testfile krijgt een eigen schema, zodat files
// naast elkaar kunnen draaien en er na afloop niets achterblijft. Alleen localhost, nooit productie.
const assert = require('node:assert/strict');
const { Pool } = require('pg');

const url = process.env.TEST_DATABASE_URL;

async function scopedDatabase(tag) {
  assert.ok(['localhost', '127.0.0.1'].includes(new URL(url).hostname), 'Tests must never use production');
  const admin = new Pool({ connectionString: url });
  const schema = 'flipscan_test_' + tag + '_' + process.pid;
  await admin.query('CREATE SCHEMA ' + schema);
  const scoped = new URL(url);
  scoped.searchParams.set('options', '-c search_path=' + schema);
  process.env.DATABASE_URL = scoped.toString();
  const db = require('../../src/db');
  await db.init();
  return {
    db,
    schema,
    async close() {
      await db.pool.end();
      await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
      await admin.end();
    }
  };
}

module.exports = { url, scopedDatabase };
