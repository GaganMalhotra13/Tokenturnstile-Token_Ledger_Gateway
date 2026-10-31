require('dotenv').config();
const express = require('express');
const path = require('path');
const cors = require('cors');
const { loadTierLimiters } = require('./src/middleware/rateLimiter');
const { startListening } = require('./src/realtime/pgListener');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.get('/healthz', (req, res) => res.json({ ok: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'src/views'));

app.use('/api/v1', require('./src/routes/gateway'));
app.use('/api/v1', require('./src/routes/api'));
app.use('/api/v1', require('./src/routes/rlsDemo'));
app.use('/api/v1', require('./src/routes/stream'));
app.use('/api/v1/auth', require('./src/routes/auth'));
app.use('/', require('./src/routes/reports'));

app.use((req, res) => {
  res.status(404).render('not-found', { title: 'Not found' });
});

async function start() {
  await loadTierLimiters();
  await startListening();
  app.listen(PORT, () => {
    console.log(`TokenTurnstile listening on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
