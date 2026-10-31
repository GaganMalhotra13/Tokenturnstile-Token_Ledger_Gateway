const { Client } = require('pg');
const { EventEmitter } = require('events');
require('../config/loadEnv');
const { getDirectDatabaseUrl, assertProductionDatabaseUrls } = require('../config/databaseUrls');

assertProductionDatabaseUrls();

// A single long-lived, dedicated connection (NOT from the pool — LISTEN
// is a session-level command, so it needs a connection that stays open
// for the lifetime of the process, not one that gets recycled back into
// a pool between queries).
const emitter = new EventEmitter();
emitter.setMaxListeners(0); // unbounded — one listener per connected SSE client

let listenerClient = null;

async function startListening() {
  let connectionConfig;
  const directDatabaseUrl = getDirectDatabaseUrl();
  if (directDatabaseUrl) {
    if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL is required for PostgreSQL LISTEN/NOTIFY in production');
    }
    connectionConfig = { connectionString: directDatabaseUrl };
  } else {
    if (!process.env.PGHOST) {
      throw new Error('Set DATABASE_URL (direct) or configure PGHOST for local PostgreSQL LISTEN/NOTIFY');
    }
    connectionConfig = {
      host: process.env.PGHOST,
      port: process.env.PGPORT || 5432,
      database: process.env.PGDATABASE,
      user: process.env.PGUSER,
      password: process.env.PGPASSWORD,
    };
  }
  listenerClient = new Client(connectionConfig);

  await listenerClient.connect();
  await listenerClient.query('LISTEN gateway_events');

  listenerClient.on('notification', (msg) => {
    try {
      const payload = JSON.parse(msg.payload);
      emitter.emit('event', payload);
    } catch (err) {
      console.error('Failed to parse gateway_events payload:', err, msg.payload);
    }
  });

  listenerClient.on('error', (err) => {
    console.error('Postgres LISTEN connection error:', err);
  });

  console.log('Listening for gateway_events on a dedicated Postgres connection.');
}

module.exports = { startListening, emitter };
