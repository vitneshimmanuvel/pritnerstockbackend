const express = require('express');
const { query } = require('../config/db');
const { authenticate, requireAdmin } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLogger');
const { evaluateFormula } = require('../utils/formulaEval');

const router = express.Router();
router.use(authenticate, requireAdmin);

// Get columns + rows + live calculated totals
router.get('/', async (req, res) => {
  try {
    const { store_id, date_from, date_to } = req.query;
    const params = [];
    const conditions = [];

    if (store_id && store_id !== 'all') {
      params.push(parseInt(store_id, 10));
      conditions.push(`r.store_id = $${params.length}`);
    }
    if (date_from) {
      params.push(date_from);
      conditions.push(`r.row_date >= $${params.length}::date`);
    }
    if (date_to) {
      params.push(date_to);
      conditions.push(`r.row_date <= $${params.length}::date`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const [{ rows: allColumns }, { rows: rawRows }] = await Promise.all([
      query('SELECT * FROM admin_recharge_columns ORDER BY sort_order ASC, id ASC'),
      query(
        `SELECT r.*, s.name AS store_name
         FROM admin_recharge_rows r
         LEFT JOIN stores s ON s.id = r.store_id
         ${where}
         ORDER BY r.row_date DESC, r.id ASC
         LIMIT 300`,
        params
      ),
    ]);

    const columns = allColumns.filter((c) => c.is_visible !== false);
    const hiddenCustomKeys = new Set(
      allColumns.filter((c) => c.is_visible === false && !c.is_system).map((c) => c.column_key)
    );
    const formulaCols = columns.filter((c) => c.column_type === 'formula' && c.formula);
    const totals = {};
    for (const col of columns) {
      if (col.show_total) totals[col.column_key] = 0;
    }

    const rows = rawRows.map((row) => {
      const flat = { ...row, ...(row.custom_data || {}) };
      const computed = {};
      for (const fcol of formulaCols) {
        computed[fcol.column_key] = evaluateFormula(fcol.formula, { ...flat, ...computed });
      }
      for (const col of columns) {
        if (!col.show_total) continue;
        let rawVal;
        if (col.column_type === 'formula') rawVal = computed[col.column_key];
        else if (col.is_system) rawVal = row[col.column_key];
        else rawVal = row.custom_data?.[col.column_key];
        const num = parseFloat(rawVal);
        if (Number.isFinite(num)) {
          totals[col.column_key] = Math.round((totals[col.column_key] + num) * 100) / 100;
        }
      }
      let cleanCustom = row.custom_data || {};
      if (hiddenCustomKeys.size > 0 && cleanCustom && typeof cleanCustom === 'object') {
        cleanCustom = Object.fromEntries(
          Object.entries(cleanCustom).filter(([k]) => !hiddenCustomKeys.has(k))
        );
      }
      return { ...row, custom_data: cleanCustom, computed };
    });

    res.json({ columns, rows, totals });
  } catch (err) {
    console.error('Admin recharge sheet get error:', err);
    res.status(500).json({ error: 'Failed to load admin recharge balance sheet' });
  }
});

// Add custom column
router.post('/columns', async (req, res) => {
  try {
    const { label, column_type = 'currency', formula = '', color = 'cyan', show_total } = req.body;
    if (!label || !label.trim()) {
      return res.status(400).json({ error: 'Column name is required' });
    }

    const baseKey =
      label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || `col_${Date.now()}`;
    const safeKey = `ar_${baseKey}_${String(Date.now()).slice(-4)}`;

    const { rows: maxOrd } = await query('SELECT COALESCE(MAX(sort_order), 0)::int AS m FROM admin_recharge_columns');
    const shouldTotal =
      show_total !== undefined ? Boolean(show_total) : ['currency', 'number', 'formula'].includes(column_type);

    const { rows } = await query(
      `INSERT INTO admin_recharge_columns (column_key, label, column_type, formula, color, show_total, is_system, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,FALSE,$7)
       RETURNING *`,
      [safeKey, label.trim(), column_type, formula || '', color || 'cyan', shouldTotal, maxOrd[0].m + 1]
    );

    await logActivity(req, {
      module: 'sheet',
      action: 'ADMIN_RECHARGE_ADD_COLUMN',
      entityType: 'admin_recharge_column',
      entityId: rows[0].id,
      details: { label: rows[0].label, column_type: rows[0].column_type },
    });

    res.status(201).json({ column: rows[0] });
  } catch (err) {
    console.error('Admin recharge add column error:', err);
    res.status(500).json({ error: 'Failed to add column' });
  }
});

// Reorder columns via drag & drop
router.put('/columns/reorder', async (req, res) => {
  try {
    const { orderedIds } = req.body;
    if (!Array.isArray(orderedIds) || !orderedIds.length) {
      return res.status(400).json({ error: 'orderedIds array is required' });
    }
    for (let i = 0; i < orderedIds.length; i++) {
      await query('UPDATE admin_recharge_columns SET sort_order = $1 WHERE id = $2', [i + 1, orderedIds[i]]);
    }
    res.json({ message: 'Reordered' });
  } catch (err) {
    console.error('Admin recharge reorder error:', err);
    res.status(500).json({ error: 'Failed to reorder columns' });
  }
});

// Rename / update column
router.put('/columns/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { label, formula, color, show_total } = req.body;
    const { rows } = await query(
      `UPDATE admin_recharge_columns
       SET label = COALESCE($1, label),
           formula = COALESCE($2, formula),
           color = COALESCE($3, color),
           show_total = COALESCE($4, show_total)
       WHERE id = $5
       RETURNING *`,
      [label ? label.trim() : null, formula ?? null, color ?? null, show_total ?? null, id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Column not found' });
    res.json({ column: rows[0] });
  } catch (err) {
    console.error('Admin recharge update column error:', err);
    res.status(500).json({ error: 'Failed to update column' });
  }
});

// Remove column: if system or has data -> hide completely from frontend/reports (keep in DB only); else delete
const ADMIN_SYS_CHECKS = {
  row_date: `row_date IS NOT NULL`,
  app_name: `COALESCE(TRIM(app_name), '') <> ''`,
  opening_balance: `COALESCE(opening_balance, 0) <> 0`,
  added_amount: `COALESCE(added_amount, 0) <> 0`,
  used_amount: `COALESCE(used_amount, 0) <> 0`,
  commission: `COALESCE(commission, 0) <> 0`,
  closing_balance: `COALESCE(opening_balance, 0) <> 0 OR COALESCE(added_amount, 0) <> 0 OR COALESCE(used_amount, 0) <> 0`,
  notes: `COALESCE(TRIM(notes), '') <> ''`,
};

router.delete('/columns/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { rows: existing } = await query('SELECT * FROM admin_recharge_columns WHERE id = $1', [id]);
    if (!existing.length) return res.status(404).json({ error: 'Column not found' });
    const col = existing[0];

    let hasData = false;
    if (col.is_system) {
      const expr = ADMIN_SYS_CHECKS[col.column_key];
      if (expr) {
        const { rows: cnt } = await query(`SELECT COUNT(*)::int AS c FROM admin_recharge_rows WHERE ${expr}`);
        hasData = cnt[0].c > 0;
      }
    } else if (col.column_type !== 'formula') {
      const { rows: cnt } = await query(
        `SELECT COUNT(*)::int AS c FROM admin_recharge_rows WHERE COALESCE(TRIM(custom_data ->> $1), '') <> ''`,
        [col.column_key]
      );
      hasData = cnt[0].c > 0;
    }

    if (col.is_system || hasData) {
      await query('UPDATE admin_recharge_columns SET is_visible = FALSE WHERE id = $1', [id]);
      return res.json({
        action: 'hidden',
        has_data: hasData,
        message: hasData
          ? `Column "${col.label}" has data — hidden completely from UI & reports while preserved safely in DB.`
          : `Column "${col.label}" hidden from sheet.`,
      });
    }

    await query('DELETE FROM admin_recharge_columns WHERE id = $1', [id]);
    res.json({ action: 'deleted', has_data: false, message: `Column "${col.label}" deleted.` });
  } catch (err) {
    console.error('Admin recharge delete column error:', err);
    res.status(500).json({ error: 'Failed to remove column' });
  }
});

// Create row
router.post('/rows', async (req, res) => {
  try {
    const {
      store_id = null,
      row_date,
      app_name = '',
      opening_balance = 0,
      added_amount = 0,
      used_amount = 0,
      commission = 0,
      notes = '',
      custom_data = {},
    } = req.body;

    const { rows } = await query(
      `INSERT INTO admin_recharge_rows
         (store_id, row_date, app_name, opening_balance, added_amount, used_amount, commission, notes, custom_data, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)
       RETURNING *`,
      [
        store_id && store_id !== 'all' ? parseInt(store_id, 10) : null,
        row_date || new Date().toISOString().slice(0, 10),
        app_name,
        Number(opening_balance) || 0,
        Number(added_amount) || 0,
        Number(used_amount) || 0,
        Number(commission) || 0,
        notes,
        JSON.stringify(custom_data || {}),
        req.user.id,
      ]
    );

    await logActivity(req, {
      module: 'sheet',
      action: 'ADMIN_RECHARGE_ADD_ROW',
      entityType: 'admin_recharge_row',
      entityId: rows[0].id,
      storeId: rows[0].store_id,
      details: { app_name: rows[0].app_name, opening_balance: rows[0].opening_balance, added_amount: rows[0].added_amount, used_amount: rows[0].used_amount },
    });

    res.status(201).json({ row: rows[0] });
  } catch (err) {
    console.error('Admin recharge add row error:', err);
    res.status(500).json({ error: 'Failed to add recharge balance row' });
  }
});

// Inline update row
router.put('/rows/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const body = req.body;

    const { rows: existing } = await query('SELECT * FROM admin_recharge_rows WHERE id = $1', [id]);
    if (!existing.length) return res.status(404).json({ error: 'Row not found' });
    const old = existing[0];

    const mergedCustom =
      body.custom_data !== undefined
        ? { ...(old.custom_data || {}), ...(body.custom_data || {}) }
        : old.custom_data;

    const { rows } = await query(
      `UPDATE admin_recharge_rows
       SET store_id = COALESCE($1, store_id),
           row_date = COALESCE($2, row_date),
           app_name = COALESCE($3, app_name),
           opening_balance = COALESCE($4, opening_balance),
           added_amount = COALESCE($5, added_amount),
           used_amount = COALESCE($6, used_amount),
           commission = COALESCE($7, commission),
           notes = COALESCE($8, notes),
           custom_data = $9,
           updated_by = $10,
           updated_at = NOW()
       WHERE id = $11
       RETURNING *`,
      [
        body.store_id !== undefined ? (body.store_id && body.store_id !== 'all' ? parseInt(body.store_id, 10) : null) : null,
        body.row_date ?? null,
        body.app_name ?? null,
        body.opening_balance !== undefined ? Number(body.opening_balance) || 0 : null,
        body.added_amount !== undefined ? Number(body.added_amount) || 0 : null,
        body.used_amount !== undefined ? Number(body.used_amount) || 0 : null,
        body.commission !== undefined ? Number(body.commission) || 0 : null,
        body.notes ?? null,
        JSON.stringify(mergedCustom || {}),
        req.user.id,
        id,
      ]
    );

    res.json({ row: rows[0] });
  } catch (err) {
    console.error('Admin recharge update row error:', err);
    res.status(500).json({ error: 'Failed to update recharge balance row' });
  }
});

// Delete row
router.delete('/rows/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { rows } = await query('DELETE FROM admin_recharge_rows WHERE id = $1 RETURNING id, app_name', [id]);
    if (!rows.length) return res.status(404).json({ error: 'Row not found' });
    res.json({ message: 'Row deleted' });
  } catch (err) {
    console.error('Admin recharge delete row error:', err);
    res.status(500).json({ error: 'Failed to delete row' });
  }
});

module.exports = router;
