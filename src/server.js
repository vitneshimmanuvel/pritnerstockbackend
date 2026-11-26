require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { initDb } = require('./db/initDb');

const authRoutes = require('./routes/auth');
const dashboardRoutes = require('./routes/dashboard');
const storesRoutes = require('./routes/stores');
const usersRoutes = require('./routes/users');
const servicesRoutes = require('./routes/services');
const walletsRoutes = require('./routes/wallets');
const clientsRoutes = require('./routes/clients');
const stockRoutes = require('./routes/stock');
const sheetRoutes = require('./routes/sheet');
const adminRechargeSheetRoutes = require('./routes/adminRechargeSheet');
const activityRoutes = require('./routes/activity');

const app = express();
const PORT = process.env.PORT || 5000;

const rawOrigin = (process.env.CLIENT_ORIGIN || '').trim();
const allowedOrigins =
  !rawOrigin || rawOrigin === '*'
    ? true
    : rawOrigin.split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  })
);
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// Ensure Neon DB schema is initialized once per cold start (works on Vercel Serverless & local Node)
let dbInitPromise = null;
function ensureDbReady() {
  if (!dbInitPromise) {
    dbInitPromise = initDb().catch((err) => {
      dbInitPromise = null;
      throw err;
    });
  }
  return dbInitPromise;
}

app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'Sterling Enterprises — Internal System API', timestamp: new Date().toISOString() });
});

app.get('/api/health', async (req, res, next) => {
  try {
    await ensureDbReady();
    res.json({ status: 'ok', service: 'Sterling Enterprises — Internal System API', db: 'ready', timestamp: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

// Make sure DB tables exist before handling any /api request
app.use('/api', async (req, res, next) => {
  try {
    await ensureDbReady();
    next();
  } catch (err) {
    next(err);
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/stores', storesRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/services', servicesRoutes);
app.use('/api/wallets', walletsRoutes);
app.use('/api/clients', clientsRoutes);
app.use('/api/stock', stockRoutes);
app.use('/api/sheet', sheetRoutes);
app.use('/api/admin-recharge-sheet', adminRechargeSheetRoutes);
app.use('/api/activity', activityRoutes);

// Global error handler (including multer file size errors)
app.use((err, req, res, next) => {
  console.error('Unhandled server error:', err);
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'File too large. Maximum allowed size is 15MB.' });
  }
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
});

// Start HTTP listener only when running locally (not on Vercel Serverless)
if (!process.env.VERCEL && require.main === module) {
  ensureDbReady()
    .then(() => {
      console.log('Database ready.');
      app.listen(PORT, () => {
        console.log(`Sterling Enterprises API running on http://localhost:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}

module.exports = app;
