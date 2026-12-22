#!/usr/bin/env bash
# Draait alle tests tegen een echte, tijdelijke PostgreSQL die alleen voor deze run bestaat.
# Gebruik: npm run test:db
# Staat TEST_DATABASE_URL al (een lokale database), dan gebruiken we die en starten we niets.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -n "${TEST_DATABASE_URL:-}" ]; then
  exec npm test
fi

PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
if [ -z "$PGBIN" ] || [ ! -x "$PGBIN/initdb" ]; then
  PGBIN="$(dirname "$(command -v initdb 2>/dev/null || true)")"
fi
if [ ! -x "$PGBIN/initdb" ]; then
  echo "PostgreSQL (initdb) niet gevonden. Installeer PostgreSQL of zet PGBIN of TEST_DATABASE_URL." >&2
  exit 1
fi

PORT="${TEST_PGPORT:-54329}"
DIR="$(mktemp -d)"
# PostgreSQL wil niet als root draaien: dan nemen we de gebruiker postgres
if [ "$(id -u)" = "0" ]; then chown postgres "$DIR"; fi
pg() {
  if [ "$(id -u)" = "0" ]; then runuser -u postgres -- "$@"; else "$@"; fi
}

cleanup() {
  pg "$PGBIN/pg_ctl" -D "$DIR/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$DIR"
}
trap cleanup EXIT

pg "$PGBIN/initdb" -D "$DIR/data" -U postgres -A trust >/dev/null
pg "$PGBIN/pg_ctl" -D "$DIR/data" -l "$DIR/log" -w \
  -o "-p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=$DIR -c fsync=off" start >/dev/null
pg "$PGBIN/createdb" -h 127.0.0.1 -p "$PORT" -U postgres flipscan_test

TEST_DATABASE_URL="postgresql://postgres@127.0.0.1:$PORT/flipscan_test" npm test
