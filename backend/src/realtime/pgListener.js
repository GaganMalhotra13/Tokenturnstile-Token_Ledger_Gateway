const { Client } = require('pg');
const { EventEmitter } = require('events');

// A single long-lived, dedicated connection (NOT from the pool — LISTEN
// is a session-level command, so it needs a connection that stays open
// for the lifetime of the process, not one that gets recycled back into
// a pool between queries).
const emitter = new EventEmitter();
emitter.setMaxListeners(0); // unbounded — one listener per connected SSE client

let listenerClient = null;

async function startListening() {
  listenerClient = new Client({
    host: process.env.PGHOST || 'localhost',
    port: process.env.PGPORT || 5432,
    database: process.env.PGDATABASE || 'ai_governor',
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || 'postgres',
  });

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
