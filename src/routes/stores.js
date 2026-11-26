const express = require('express');
const { query, pool } = require('../config/db');
const { seedStoreSheetColumns } = require('../db/initDb');
const { authenticate, requirePermission, hasPermission } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLogger');

const router = express.Router();
router.use(authenticate);

// List stores with per-store visible sheet columns for Store Sheet Picker & compatibility check
router.get('/', async (req, res) => {
  try {
    const canViewAll = hasPermission(req.user, 'view_all_stores') || hasPermission(req.user, 'stores');
    const params = [];
    let whereClause = '';

    if (!canViewAll) {
      params.push(req.user.store_id || -1);
      whereClause = 'WHERE s.id = $1';
    }

    const [{ rows }, { rows: cols }] = await Promise.all([
      query(
        `SELECT s.*,
                (SELECT COUNT(*)::int FROM users u WHERE u.store_id = s.id AND u.is_active = TRUE) AS worker_count,
                (SELECT COUNT(*)::int FROM clients c WHERE c.store_id = s.id) AS client_count,
                (SELECT COUNT(*)::int FROM stock_items si WHERE si.store_id = s.id AND si.is_active = TRUE) AS stock_count,
                (SELECT COALESCE(SUM(w.balance), 0)::numeric(14,2) FROM wallets w WHERE w.store_id = s.id AND w.is_active = TRUE) AS total_wallet_balance,
                (SELECT COUNT(*)::int FROM stock_items si WHERE si.store_id = s.id AND si.is_active = TRUE AND si.quantity <= si.min_threshold) AS low_stock_count,
                (SELECT COUNT(*)::int FROM sheet_entries se WHERE se.store_id = s.id) AS entry_count,
                (SELECT COALESCE(SUM(se.total_payable), 0)::numeric(14,2) FROM sheet_entries se WHERE se.store_id = s.id) AS total_revenue,
                (SELECT COALESCE(SUM(se.net_profit), 0)::numeric(14,2) FROM sheet_entries se WHERE se.store_id = s.id) AS total_profit
         FROM stores s
         ${whereClause}
         ORDER BY s.id ASC`,
        params
      ),
      query(
        `SELECT store_id, column_key, label FROM sheet_columns WHERE is_visible = TRUE ORDER BY sort_order ASC, id ASC`
      ),
    ]);

    const colsByStore = {};
    for (const c of cols) {
      if (!colsByStore[c.store_id]) colsByStore[c.store_id] = [];
      colsByStore[c.store_id].push({ key: c.column_key, label: c.label });
    }

    const stores = rows.map((s) => ({
      ...s,
      sheet_columns: colsByStore[s.id] || [],
    }));

    res.json({ stores });
  } catch (err) {
    console.error('List stores error:', err);
    res.status(500).json({ error: 'Failed to load stores' });
  }
});

router.post('/', requirePermission('stores'), async (req, res) => {
  try {
    const { name, code, address = '', phone = '', email = '', seed_default_wallets = true } = req.body;
    if (!name || !code) {
      return res.status(400).json({ error: 'Store name and code are required' });
    }

    const { rows } = await query(
      `INSERT INTO stores (name, code, address, phone, email)
       VALUES ($1, UPPER($2), $3, $4, $5)
       RETURNING *`,
      [name.trim(), code.trim(), address, phone, email]
    );

    const store = rows[0];

    // Give every new store its own independent Sheet Columns right away
    const dbClient = await pool.connect();
    try {
      await seedStoreSheetColumns(dbClient, store.id);
    } finally {
      dbClient.release();
    }

    // Optionally seed starter wallets for new store so it is immediately usable
    if (seed_default_wallets) {
      await query(
        `INSERT INTO wallets (store_id, name, provider, wallet_type, balance, low_balance_alert, account_details)
         VALUES
           ($1, 'Airtel Recharge', 'Airtel', 'recharge', 0, 2000, 'Airtel Mitra Wallet'),
           ($1, 'Jio Recharge', 'Jio', 'recharge', 0, 2000, 'Jio POS Wallet'),
           ($1, 'Bank Transfer Pool', 'Bank DMT', 'bank_transfer', 0, 10000, 'DMT Settlement Pool'),
           ($1, 'Cash Counter', 'Cash', 'cash', 0, 3000, 'Store Cash Drawer')`,
        [store.id]
      );
    }

    await logActivity(req, {
      module: 'stores',
      action: 'CREATE_STORE',
      entityType: 'store',
      entityId: store.id,
      storeId: store.id,
      storeName: store.name,
      details: { name: store.name, code: store.code },
    });

    res.status(201).json({ store });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ error: 'Store code already exists' });
    }
    console.error('Create store error:', err);
    res.status(500).json({ error: 'Failed to create store' });
  }
});

router.put('/:id', requirePermission('stores'), async (req, res) => {
  try {
    const { id } = req.params;
    const { name, code, address, phone, email, is_active } = req.body;

    const { rows } = await query(
      `UPDATE stores
       SET name = COALESCE($1, name),
           code = COALESCE(UPPER($2), code),
           address = COALESCE($3, address),
           phone = COALESCE($4, phone),
           email = COALESCE($5, email),
           is_active = COALESCE($6, is_active)
       WHERE id = $7
       RETURNING *`,
      [name, code, address, phone, email, is_active, id]
    );

    if (!rows.length) {
      return res.status(404).json({ error: 'Store not found' });
    }

    await logActivity(req, {
      module: 'stores',
      action: 'UPDATE_STORE',
      entityType: 'store',
      entityId: rows[0].id,
      storeId: rows[0].id,
      storeName: rows[0].name,
      details: { name: rows[0].name, is_active: rows[0].is_active },
    });

    res.json({ store: rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ error: 'Store code already exists' });
    }
    console.error('Update store error:', err);
    res.status(500).json({ error: 'Failed to update store' });
  }
});

router.delete('/:id', requirePermission('stores'), async (req, res) => {
  try {
    const { id } = req.params;
    const { rows: countRows } = await query('SELECT COUNT(*)::int AS cnt FROM stores');
    if (countRows[0].cnt <= 1) {
      return res.status(400).json({ error: 'Cannot delete the only remaining store' });
    }

    const { rows } = await query('DELETE FROM stores WHERE id = $1 RETURNING *', [id]);
    if (!rows.length) {
      return res.status(404).json({ error: 'Store not found' });
    }

    await logActivity(req, {
      module: 'stores',
      action: 'DELETE_STORE',
      entityType: 'store',
      entityId: rows[0].id,
      details: { name: rows[0].name, code: rows[0].code },
    });

    res.json({ message: 'Store deleted' });
  } catch (err) {
    console.error('Delete store error:', err);
    res.status(500).json({ error: 'Failed to delete store' });
  }
});

module.exports = router;
