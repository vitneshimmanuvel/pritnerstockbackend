const express = require('express');
const { query, withTransaction } = require('../config/db');
const { authenticate, requirePermission, hasPermission, resolveWriteStoreId } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLogger');
const { evaluateFormula } = require('../utils/formulaEval');

const router = express.Router();
router.use(authenticate);

const SYSTEM_CHECK_COLUMNS = {
  entry_date: `entry_date IS NOT NULL`,
  store_name: `store_id IS NOT NULL`,
  client_phone: `COALESCE(TRIM(client_phone), '') <> ''`,
  client_name: `COALESCE(TRIM(client_name), '') <> ''`,
  service_name: `COALESCE(TRIM(service_name), '') <> ''`,
  wallet_name: `COALESCE(TRIM(wallet_name), '') <> ''`,
  sender_name: `COALESCE(TRIM(sender_name), '') <> '' OR COALESCE(TRIM(sender_phone), '') <> ''`,
  receiver_name: `COALESCE(TRIM(receiver_name), '') <> '' OR COALESCE(TRIM(receiver_details), '') <> ''`,
  amount: `COALESCE(amount, 0) <> 0`,
  service_charge: `COALESCE(service_charge, 0) <> 0`,
  customer_tax: `COALESCE(customer_tax, 0) <> 0`,
  internal_tax: `COALESCE(internal_tax, 0) <> 0`,
  total_payable: `COALESCE(total_payable, 0) <> 0`,
  net_profit: `COALESCE(net_profit, 0) <> 0`,
  wallet_balance_after: `wallet_balance_after IS NOT NULL`,
  payment_mode: `COALESCE(TRIM(payment_mode), '') <> ''`,
  status: `COALESCE(TRIM(status), '') <> ''`,
  notes: `COALESCE(TRIM(notes), '') <> ''`,
};

function parseRequestedStoreIds(req) {
  const canViewAll = hasPermission(req.user, 'view_all_stores');
  if (!canViewAll) {
    return req.user.store_id ? [Number(req.user.store_id)] : [];
  }
  if (req.query.store_ids) {
    const arr = String(req.query.store_ids)
      .split(',')
      .map((x) => parseInt(x.trim(), 10))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (arr.length) return [...new Set(arr)];
  }
  if (req.query.store_id && req.query.store_id !== 'all') {
    const id = parseInt(req.query.store_id, 10);
    if (Number.isFinite(id) && id > 0) return [id];
  }
  return []; // all stores
}

async function resolvePrimaryStoreId(storeIds, user) {
  if (storeIds.length > 0) return storeIds[0];
  if (user && user.store_id) return Number(user.store_id);
  const { rows } = await query('SELECT id FROM stores ORDER BY id ASC LIMIT 1');
  return rows.length ? rows[0].id : null;
}

// ===== PER-STORE DYNAMIC SHEET COLUMNS =====

router.get('/columns', async (req, res) => {
  try {
    const storeIds = parseRequestedStoreIds(req);
    const primaryStoreId = await resolvePrimaryStoreId(storeIds, req.user);
    if (!primaryStoreId) return res.json({ columns: [], compatible: true });

    const { rows } = await query(
      'SELECT * FROM sheet_columns WHERE store_id = $1 AND is_visible = TRUE ORDER BY sort_order ASC, id ASC',
      [primaryStoreId]
    );
    res.json({ columns: rows, store_id: primaryStoreId });
  } catch (err) {
    console.error('List sheet columns error:', err);
    res.status(500).json({ error: 'Failed to load sheet columns' });
  }
});

router.post('/columns', requirePermission('manage_columns'), async (req, res) => {
  try {
    const {
      store_id,
      store_ids,
      label,
      column_key,
      column_type = 'text',
      formula = '',
      options = [],
      color = 'blue',
      show_total = false,
      width = 145,
    } = req.body;

    if (!label || !label.trim()) {
      return res.status(400).json({ error: 'Column name is required' });
    }

    let targetStores = [];
    if (Array.isArray(store_ids) && store_ids.length > 0 && hasPermission(req.user, 'view_all_stores')) {
      targetStores = [...new Set(store_ids.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n > 0))];
    } else {
      const sid = resolveWriteStoreId(req, store_id);
      if (sid) targetStores = [sid];
    }

    if (!targetStores.length) {
      return res.status(400).json({ error: 'Please select a store first' });
    }

    const baseKey =
      (column_key || label)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || `col_${Date.now()}`;
    const safeKey = baseKey.startsWith('c_') || column_key ? baseKey : `c_${baseKey}`;

    const cleanOptions = Array.isArray(options)
      ? options
      : typeof options === 'string' && options.trim()
        ? options.split(',').map((s) => s.trim()).filter(Boolean)
        : [];

    const createdCols = await withTransaction(async (client) => {
      const results = [];
      for (const sid of targetStores) {
        const { rows: maxOrder } = await client.query(
          'SELECT COALESCE(MAX(sort_order), 0)::int AS max_ord FROM sheet_columns WHERE store_id = $1',
          [sid]
        );
        const nextOrder = maxOrder[0].max_ord + 1;

        const { rows } = await client.query(
          `INSERT INTO sheet_columns (store_id, column_key, label, column_type, formula, options, color, show_total, is_visible, is_system, sort_order, width)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,FALSE,$9,$10)
           ON CONFLICT (store_id, column_key) DO UPDATE
             SET label = EXCLUDED.label,
                 column_type = EXCLUDED.column_type,
                 formula = EXCLUDED.formula,
                 options = EXCLUDED.options,
                 color = EXCLUDED.color,
                 show_total = EXCLUDED.show_total,
                 is_visible = TRUE
           RETURNING *`,
          [
            sid,
            safeKey,
            label.trim(),
            column_type,
            formula || '',
            JSON.stringify(cleanOptions),
            color || 'blue',
            Boolean(show_total || column_type === 'formula' || column_type === 'currency'),
            nextOrder,
            Number(width) || 145,
          ]
        );
        results.push(rows[0]);
      }
      return results;
    });

    await logActivity(req, {
      module: 'sheet',
      action: 'CREATE_COLUMN',
      entityType: 'sheet_column',
      entityId: createdCols[0]?.id || null,
      storeId: targetStores[0],
      details: { label: label.trim(), key: safeKey, type: column_type, stores: targetStores },
    });

    res.status(201).json({ column: createdCols[0], columns: createdCols });
  } catch (err) {
    console.error('Create sheet column error:', err);
    res.status(500).json({ error: 'Failed to create column' });
  }
});

router.put('/columns/reorder', requirePermission('manage_columns'), async (req, res) => {
  try {
    const { orderedIds, orderedKeys, sync_store_ids } = req.body;
    if (!Array.isArray(orderedIds) || !orderedIds.length) {
      return res.status(400).json({ error: 'orderedIds array is required' });
    }

    await withTransaction(async (client) => {
      for (let i = 0; i < orderedIds.length; i++) {
        await client.query('UPDATE sheet_columns SET sort_order = $1 WHERE id = $2', [i + 1, orderedIds[i]]);
      }
      // If reordering in a combined multi-store sheet, keep sibling store column orders in sync
      if (
        Array.isArray(orderedKeys) &&
        orderedKeys.length &&
        Array.isArray(sync_store_ids) &&
        sync_store_ids.length > 1 &&
        hasPermission(req.user, 'view_all_stores')
      ) {
        const sids = sync_store_ids.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n > 0);
        for (let i = 0; i < orderedKeys.length; i++) {
          await client.query(
            'UPDATE sheet_columns SET sort_order = $1 WHERE store_id = ANY($2::int[]) AND column_key = $3',
            [i + 1, sids, orderedKeys[i]]
          );
        }
      }
    });

    res.json({ message: 'Reordered' });
  } catch (err) {
    console.error('Reorder columns error:', err);
    res.status(500).json({ error: 'Failed to reorder columns' });
  }
});

router.put('/columns/:id', requirePermission('manage_columns'), async (req, res) => {
  try {
    const { id } = req.params;
    const { label, column_type, formula, options, color, show_total, is_visible, width, sync_store_ids } = req.body;

    const cleanOptions =
      options === undefined
        ? null
        : Array.isArray(options)
          ? JSON.stringify(options)
          : typeof options === 'string'
            ? JSON.stringify(options.split(',').map((s) => s.trim()).filter(Boolean))
            : null;

    const { rows } = await query(
      `UPDATE sheet_columns
       SET label = COALESCE($1, label),
           column_type = CASE WHEN is_system THEN column_type ELSE COALESCE($2, column_type) END,
           formula = COALESCE($3, formula),
           options = COALESCE($4::jsonb, options),
           color = COALESCE($5, color),
           show_total = COALESCE($6, show_total),
           is_visible = COALESCE($7, is_visible),
           width = COALESCE($8, width)
       WHERE id = $9
       RETURNING *`,
      [
        label ? label.trim() : null,
        column_type ?? null,
        formula ?? null,
        cleanOptions,
        color ?? null,
        show_total !== undefined ? Boolean(show_total) : null,
        is_visible !== undefined ? Boolean(is_visible) : null,
        width !== undefined ? Number(width) : null,
        id,
      ]
    );

    if (!rows.length) return res.status(404).json({ error: 'Column not found' });
    const updatedCol = rows[0];

    // If editing a combined multi-store sheet, keep sibling store columns in sync
    if (Array.isArray(sync_store_ids) && sync_store_ids.length > 1 && hasPermission(req.user, 'view_all_stores')) {
      const siblingIds = sync_store_ids.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n !== updatedCol.store_id);
      if (siblingIds.length) {
        await query(
          `UPDATE sheet_columns
           SET label = COALESCE($1, label),
               color = COALESCE($2, color),
               show_total = COALESCE($3, show_total),
               is_visible = COALESCE($4, is_visible)
           WHERE store_id = ANY($5::int[]) AND column_key = $6`,
          [label ? label.trim() : null, color ?? null, show_total ?? null, is_visible ?? null, siblingIds, updatedCol.column_key]
        );
      }
    }

    await logActivity(req, {
      module: 'sheet',
      action: is_visible === false ? 'HIDE_COLUMN_DB_ONLY' : 'UPDATE_COLUMN',
      entityType: 'sheet_column',
      entityId: updatedCol.id,
      storeId: updatedCol.store_id,
      details: { label: updatedCol.label, key: updatedCol.column_key, is_visible: updatedCol.is_visible },
    });

    res.json({ column: updatedCol });
  } catch (err) {
    console.error('Update sheet column error:', err);
    res.status(500).json({ error: 'Failed to update column' });
  }
});

// Remove column ("-"): if system or has data -> hide completely from frontend/exports (DB only); else delete
router.delete('/columns/:id', requirePermission('manage_columns'), async (req, res) => {
  try {
    const { id } = req.params;
    const syncStoreIds = req.query.store_ids
      ? String(req.query.store_ids)
          .split(',')
          .map((n) => parseInt(n.trim(), 10))
          .filter((n) => Number.isFinite(n) && n > 0)
      : [];

    const { rows: existing } = await query('SELECT * FROM sheet_columns WHERE id = $1', [id]);
    if (!existing.length) return res.status(404).json({ error: 'Column not found' });
    const col = existing[0];

    const checkStores = syncStoreIds.length > 0 ? syncStoreIds : col.store_id ? [col.store_id] : [];

    let hasData = false;
    if (col.is_system) {
      const expr = SYSTEM_CHECK_COLUMNS[col.column_key];
      if (expr) {
        const { rows: cnt } = await query(
          `SELECT COUNT(*)::int AS c FROM sheet_entries WHERE (${expr}) ${checkStores.length ? 'AND store_id = ANY($1::int[])' : ''}`,
          checkStores.length ? [checkStores] : []
        );
        hasData = cnt[0].c > 0;
      }
    } else if (col.column_type !== 'formula') {
      const { rows: cnt } = await query(
        `SELECT COUNT(*)::int AS c FROM sheet_entries WHERE COALESCE(TRIM(custom_data ->> $1), '') <> '' ${checkStores.length ? 'AND store_id = ANY($2::int[])' : ''}`,
        checkStores.length ? [col.column_key, checkStores] : [col.column_key]
      );
      hasData = cnt[0].c > 0;
    }

    if (col.is_system || hasData) {
      if (checkStores.length > 1) {
        await query(
          'UPDATE sheet_columns SET is_visible = FALSE WHERE store_id = ANY($1::int[]) AND column_key = $2',
          [checkStores, col.column_key]
        );
      } else {
        await query('UPDATE sheet_columns SET is_visible = FALSE WHERE id = $1', [id]);
      }

      await logActivity(req, {
        module: 'sheet',
        action: 'HIDE_COLUMN_DB_ONLY',
        entityType: 'sheet_column',
        entityId: Number(id),
        storeId: col.store_id,
        details: { label: col.label, key: col.column_key, has_data: hasData },
      });

      return res.json({
        action: 'hidden',
        has_data: hasData,
        message: hasData
          ? `Column "${col.label}" hidden from sheet (data kept safely in DB).`
          : `Column "${col.label}" removed from sheet.`,
      });
    }

    if (checkStores.length > 1) {
      await query(
        'DELETE FROM sheet_columns WHERE store_id = ANY($1::int[]) AND column_key = $2 AND is_system = FALSE',
        [checkStores, col.column_key]
      );
    } else {
      await query('DELETE FROM sheet_columns WHERE id = $1', [id]);
    }

    await logActivity(req, {
      module: 'sheet',
      action: 'DELETE_COLUMN',
      entityType: 'sheet_column',
      entityId: Number(id),
      storeId: col.store_id,
      details: { label: col.label, key: col.column_key },
    });

    res.json({ action: 'deleted', has_data: false, message: `Column "${col.label}" removed.` });
  } catch (err) {
    console.error('Delete sheet column error:', err);
    res.status(500).json({ error: 'Failed to remove column' });
  }
});

// ===== SHEET ENTRIES =====

function computeEntryNumbers(body, walletType) {
  const amount = Math.round((Number(body.amount) || 0) * 100) / 100;
  const service_charge = Math.round((Number(body.service_charge) || 0) * 100) / 100;
  const customer_tax = Math.round((Number(body.customer_tax) || 0) * 100) / 100;
  const internal_tax = Math.round((Number(body.internal_tax) || 0) * 100) / 100;

  const total_payable =
    body.total_payable !== undefined && body.total_payable !== '' && body.override_total
      ? Math.round((Number(body.total_payable) || 0) * 100) / 100
      : Math.round((amount + service_charge + customer_tax) * 100) / 100;

  const net_profit = Math.round((service_charge - internal_tax) * 100) / 100;

  let wallet_deducted = 0;
  if (body.wallet_id) {
    if (body.wallet_deducted !== undefined && body.wallet_deducted !== '' && body.wallet_deducted !== null) {
      wallet_deducted = Math.round((Number(body.wallet_deducted) || 0) * 100) / 100;
    } else if (walletType === 'cash') {
      wallet_deducted = amount;
    } else {
      wallet_deducted = Math.round((amount + internal_tax) * 100) / 100;
    }
  }

  return { amount, service_charge, customer_tax, internal_tax, total_payable, net_profit, wallet_deducted };
}

router.get('/entries', requirePermission('sheet'), async (req, res) => {
  try {
    const storeIds = parseRequestedStoreIds(req);
    const primaryStoreId = await resolvePrimaryStoreId(storeIds, req.user);
    const { search, service_id, wallet_id, status, date_from, date_to, payment_mode, limit = 500 } = req.query;

    const params = [];
    const conditions = [];

    if (storeIds.length > 0) {
      params.push(storeIds);
      conditions.push(`se.store_id = ANY($${params.length}::int[])`);
    }
    if (service_id && service_id !== 'all') {
      params.push(parseInt(service_id, 10));
      conditions.push(`se.service_id = $${params.length}`);
    }
    if (wallet_id && wallet_id !== 'all') {
      params.push(parseInt(wallet_id, 10));
      conditions.push(`se.wallet_id = $${params.length}`);
    }
    if (status && status !== 'all') {
      params.push(status);
      conditions.push(`se.status = $${params.length}`);
    }
    if (payment_mode && payment_mode !== 'all') {
      params.push(payment_mode);
      conditions.push(`se.payment_mode = $${params.length}`);
    }
    if (date_from) {
      params.push(date_from);
      conditions.push(`se.entry_date >= $${params.length}::date`);
    }
    if (date_to) {
      params.push(date_to);
      conditions.push(`se.entry_date <= $${params.length}::date`);
    }
    if (search && search.trim()) {
      params.push(`%${search.trim()}%`);
      conditions.push(
        `(se.client_name ILIKE $${params.length}
          OR se.client_phone ILIKE $${params.length}
          OR se.service_name ILIKE $${params.length}
          OR se.wallet_name ILIKE $${params.length}
          OR se.sender_name ILIKE $${params.length}
          OR se.sender_phone ILIKE $${params.length}
          OR se.receiver_name ILIKE $${params.length}
          OR se.receiver_details ILIKE $${params.length}
          OR se.notes ILIKE $${params.length}
          OR se.custom_data::text ILIKE $${params.length})`
      );
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(Math.min(parseInt(limit, 10) || 500, 1000));

    const [{ rows: entries }, { rows: allColumns }] = await Promise.all([
      query(
        `SELECT se.*,
                s.name AS store_name,
                s.code AS store_code,
                u.name AS created_by_name,
                si.name AS stock_item_name
         FROM sheet_entries se
         JOIN stores s ON s.id = se.store_id
         LEFT JOIN users u ON u.id = se.created_by
         LEFT JOIN stock_items si ON si.id = se.stock_item_id
         ${where}
         ORDER BY se.entry_date DESC, se.id DESC
         LIMIT $${params.length}`,
        params
      ),
      primaryStoreId
        ? query('SELECT * FROM sheet_columns WHERE store_id = $1 ORDER BY sort_order ASC, id ASC', [primaryStoreId])
        : Promise.resolve({ rows: [] }),
    ]);

    const columns = allColumns.filter((c) => c.is_visible);
    const hiddenCustomKeys = new Set(allColumns.filter((c) => !c.is_visible && !c.is_system).map((c) => c.column_key));
    const formulaCols = columns.filter((c) => c.column_type === 'formula' && c.formula);
    const totals = {};

    for (const col of columns) {
      if (col.show_total) totals[col.column_key] = 0;
    }

    const enriched = entries.map((row) => {
      const flatValues = { ...row, ...(row.custom_data || {}) };
      const computed = {};

      for (const fcol of formulaCols) {
        computed[fcol.column_key] = evaluateFormula(fcol.formula, { ...flatValues, ...computed });
      }

      for (const col of columns) {
        if (!col.show_total) continue;
        let rawVal;
        if (col.column_type === 'formula') rawVal = computed[col.column_key];
        else if (col.is_system) rawVal = row[col.column_key];
        else rawVal = row.custom_data ? row.custom_data[col.column_key] : 0;
        const n = parseFloat(rawVal);
        if (Number.isFinite(n)) {
          totals[col.column_key] = Math.round((totals[col.column_key] + n) * 100) / 100;
        }
      }

      let cleanCustom = row.custom_data || {};
      if (hiddenCustomKeys.size > 0 && cleanCustom && typeof cleanCustom === 'object') {
        cleanCustom = Object.fromEntries(Object.entries(cleanCustom).filter(([k]) => !hiddenCustomKeys.has(k)));
      }

      return { ...row, custom_data: cleanCustom, computed };
    });

    res.json({ entries: enriched, columns, totals, count: enriched.length, primary_store_id: primaryStoreId });
  } catch (err) {
    console.error('List sheet entries error:', err);
    res.status(500).json({ error: 'Failed to load sheet entries' });
  }
});

// Create Sheet Entry
router.post('/entries', requirePermission('sheet'), async (req, res) => {
  try {
    const body = req.body;
    const targetStoreId = resolveWriteStoreId(req, body.store_id);
    if (!targetStoreId) {
      return res.status(400).json({ error: 'Please select a store before adding a sheet entry' });
    }

    const result = await withTransaction(async (client) => {
      let clientId = body.client_id ? parseInt(body.client_id, 10) : null;
      let clientName = String(body.client_name || '').trim();
      const clientPhone = String(body.client_phone || '').trim();
      const cleanDigits = clientPhone.replace(/\D/g, '');
      let autoCreatedClient = false;

      if (!clientId && cleanDigits.length >= 6) {
        const { rows: foundClients } = await client.query(
          `SELECT id, name FROM clients WHERE REGEXP_REPLACE(phone, '[^0-9]', '', 'g') = $1 LIMIT 1`,
          [cleanDigits]
        );
        if (foundClients.length) {
          clientId = foundClients[0].id;
          if (!clientName) {
            clientName = foundClients[0].name;
          } else if (clientName !== foundClients[0].name) {
            // Sync corrected customer name back to clients table
            await client.query('UPDATE clients SET name = $1, updated_at = NOW() WHERE id = $2', [clientName, clientId]);
          }
        } else if (clientName) {
          const { rows: newClientRows } = await client.query(
            `INSERT INTO clients (store_id, name, phone, created_by)
             VALUES ($1,$2,$3,$4)
             RETURNING id, name`,
            [targetStoreId, clientName, clientPhone, req.user.id]
          );
          clientId = newClientRows[0].id;
          autoCreatedClient = true;
        }
      } else if (clientId && clientName) {
        await client.query(
          'UPDATE clients SET name = $1, phone = COALESCE(NULLIF($2, \'\'), phone), updated_at = NOW() WHERE id = $3',
          [clientName, clientPhone, clientId]
        );
      }

      let serviceId = body.service_id ? parseInt(body.service_id, 10) : null;
      let serviceName = String(body.service_name || '').trim();
      let serviceRow = null;
      if (serviceId) {
        const { rows: svRows } = await client.query('SELECT * FROM services WHERE id = $1', [serviceId]);
        if (svRows.length) {
          serviceRow = svRows[0];
          serviceName = serviceName || serviceRow.name;
        }
      }

      let walletId = body.wallet_id ? parseInt(body.wallet_id, 10) : null;
      let walletName = String(body.wallet_name || '').trim();
      let walletRow = null;
      if (walletId) {
        const { rows: wRows } = await client.query('SELECT * FROM wallets WHERE id = $1 FOR UPDATE', [walletId]);
        if (!wRows.length) throw Object.assign(new Error('Selected wallet/app not found'), { status: 404 });
        walletRow = wRows[0];
        walletName = walletRow.name;
      }

      const nums = computeEntryNumbers(body, walletRow ? walletRow.wallet_type : null);

      let walletBalanceAfter = null;
      if (walletRow) {
        const beforeBal = Number(walletRow.balance);
        walletBalanceAfter = Math.round((beforeBal - nums.wallet_deducted) * 100) / 100;
        await client.query('UPDATE wallets SET balance = $1, updated_at = NOW() WHERE id = $2', [
          walletBalanceAfter,
          walletRow.id,
        ]);
      }

      let stockItemId = body.stock_item_id ? parseInt(body.stock_item_id, 10) : null;
      let stockQtyUsed = Number(body.stock_qty_used) || 0;
      if (!stockItemId && serviceRow && serviceRow.linked_stock_item_id && Number(serviceRow.linked_stock_qty) > 0 && body.skip_auto_stock !== true) {
        // Only auto-deduct if linked stock belongs to the same store
        const { rows: sameStoreStock } = await client.query(
          'SELECT id FROM stock_items WHERE id = $1 AND store_id = $2',
          [serviceRow.linked_stock_item_id, targetStoreId]
        );
        if (sameStoreStock.length) {
          stockItemId = serviceRow.linked_stock_item_id;
          stockQtyUsed = Number(serviceRow.linked_stock_qty);
        }
      }

      let stockRow = null;
      let stockAfter = null;
      if (stockItemId && stockQtyUsed > 0) {
        const { rows: stRows } = await client.query('SELECT * FROM stock_items WHERE id = $1 FOR UPDATE', [stockItemId]);
        if (stRows.length) {
          stockRow = stRows[0];
          stockAfter = Math.round((Number(stockRow.quantity) - stockQtyUsed) * 100) / 100;
          await client.query('UPDATE stock_items SET quantity = $1, updated_at = NOW() WHERE id = $2', [
            stockAfter,
            stockRow.id,
          ]);
        }
      }

      const { rows: inserted } = await client.query(
        `INSERT INTO sheet_entries (
           store_id, entry_date, client_id, client_name, client_phone,
           service_id, service_name, wallet_id, wallet_name, recharge_plan_id,
           sender_name, sender_phone, receiver_name, receiver_details,
           amount, service_charge, customer_tax, internal_tax, total_payable, net_profit,
           wallet_deducted, wallet_balance_after, stock_item_id, stock_qty_used,
           payment_mode, status, custom_data, notes, created_by, updated_by
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$29)
         RETURNING *`,
        [
          targetStoreId,
          body.entry_date || new Date().toISOString().slice(0, 10),
          clientId,
          clientName,
          clientPhone,
          serviceId,
          serviceName,
          walletId,
          walletName,
          body.recharge_plan_id ? parseInt(body.recharge_plan_id, 10) : null,
          body.sender_name || '',
          body.sender_phone || '',
          body.receiver_name || '',
          body.receiver_details || '',
          nums.amount,
          nums.service_charge,
          nums.customer_tax,
          nums.internal_tax,
          nums.total_payable,
          nums.net_profit,
          nums.wallet_deducted,
          walletBalanceAfter,
          stockRow ? stockRow.id : null,
          stockRow ? stockQtyUsed : 0,
          body.payment_mode || 'Cash',
          body.status || 'Completed',
          JSON.stringify(body.custom_data || {}),
          body.notes || '',
          req.user.id,
        ]
      );

      const entry = inserted[0];

      if (walletRow && nums.wallet_deducted !== 0) {
        await client.query(
          `INSERT INTO wallet_ledger (wallet_id, store_id, entry_type, amount, balance_before, balance_after, reference_sheet_id, note, created_by)
           VALUES ($1,$2,'transaction_debit',$3,$4,$5,$6,$7,$8)`,
          [
            walletRow.id,
            walletRow.store_id,
            -nums.wallet_deducted,
            Number(walletRow.balance),
            walletBalanceAfter,
            entry.id,
            `${serviceName || 'Sheet Entry'} - ${clientName || clientPhone || 'Walk-in'}`,
            req.user.id,
          ]
        );
      }

      if (stockRow && stockQtyUsed > 0) {
        await client.query(
          `INSERT INTO stock_movements (stock_item_id, store_id, movement_type, quantity_change, quantity_after, reference_sheet_id, note, created_by)
           VALUES ($1,$2,'service_deduct',$3,$4,$5,$6,$7)`,
          [
            stockRow.id,
            stockRow.store_id,
            -stockQtyUsed,
            stockAfter,
            entry.id,
            `Auto-deducted for ${serviceName || 'Sheet Entry'} (#${entry.id})`,
            req.user.id,
          ]
        );
      }

      return { entry, autoCreatedClient, walletBalanceAfter };
    });

    await logActivity(req, {
      module: 'sheet',
      action: 'CREATE_ENTRY',
      entityType: 'sheet_entry',
      entityId: result.entry.id,
      storeId: targetStoreId,
      details: {
        row_id: result.entry.id,
        service: result.entry.service_name,
        client: result.entry.client_name,
        mobile: result.entry.client_phone,
        wallet: result.entry.wallet_name,
        amount: result.entry.amount,
        charge: result.entry.service_charge,
        total_payable: result.entry.total_payable,
      },
    });

    res.status(201).json({
      entry: result.entry,
      auto_created_client: result.autoCreatedClient,
      wallet_balance_after: result.walletBalanceAfter,
    });
  } catch (err) {
    console.error('Create sheet entry error:', err);
    res.status(err.status || 500).json({ error: err.message || 'Failed to save sheet entry' });
  }
});

// Update Sheet Entry
router.put('/entries/:id', requirePermission('sheet'), async (req, res) => {
  try {
    const { id } = req.params;
    const body = req.body;

    const { updated, changedFields } = await withTransaction(async (client) => {
      const { rows: oldRows } = await client.query('SELECT * FROM sheet_entries WHERE id = $1 FOR UPDATE', [id]);
      if (!oldRows.length) throw Object.assign(new Error('Sheet entry not found'), { status: 404 });
      const old = oldRows[0];

      const newWalletId = body.wallet_id !== undefined ? (body.wallet_id ? parseInt(body.wallet_id, 10) : null) : old.wallet_id;

      let newWalletRow = null;
      if (newWalletId) {
        const { rows: wRows } = await client.query('SELECT * FROM wallets WHERE id = $1 FOR UPDATE', [newWalletId]);
        if (wRows.length) newWalletRow = wRows[0];
      }

      const mergedForCalc = {
        amount: body.amount !== undefined ? body.amount : old.amount,
        service_charge: body.service_charge !== undefined ? body.service_charge : old.service_charge,
        customer_tax: body.customer_tax !== undefined ? body.customer_tax : old.customer_tax,
        internal_tax: body.internal_tax !== undefined ? body.internal_tax : old.internal_tax,
        wallet_id: newWalletId,
        wallet_deducted: body.wallet_deducted,
        total_payable: body.total_payable,
        override_total: body.override_total,
      };
      const nums = computeEntryNumbers(mergedForCalc, newWalletRow ? newWalletRow.wallet_type : null);

      const oldWalletId = old.wallet_id;
      const oldDeducted = Number(old.wallet_deducted) || 0;
      let walletBalanceAfter = old.wallet_balance_after;

      if (oldWalletId !== newWalletId || oldDeducted !== nums.wallet_deducted) {
        if (oldWalletId && oldDeducted !== 0) {
          const { rows: owRows } = await client.query('SELECT * FROM wallets WHERE id = $1 FOR UPDATE', [oldWalletId]);
          if (owRows.length) {
            const ow = owRows[0];
            const restored = Math.round((Number(ow.balance) + oldDeducted) * 100) / 100;
            await client.query('UPDATE wallets SET balance = $1, updated_at = NOW() WHERE id = $2', [restored, ow.id]);
            await client.query(
              `INSERT INTO wallet_ledger (wallet_id, store_id, entry_type, amount, balance_before, balance_after, reference_sheet_id, note, created_by)
               VALUES ($1,$2,'transaction_reversal',$3,$4,$5,$6,$7,$8)`,
              [ow.id, ow.store_id, oldDeducted, Number(ow.balance), restored, old.id, `Adjustment reversal #${old.id}`, req.user.id]
            );
          }
        }
        if (newWalletId) {
          const { rows: nwRows } = await client.query('SELECT * FROM wallets WHERE id = $1 FOR UPDATE', [newWalletId]);
          if (nwRows.length) {
            const nw = nwRows[0];
            newWalletRow = nw;
            const after = Math.round((Number(nw.balance) - nums.wallet_deducted) * 100) / 100;
            walletBalanceAfter = after;
            await client.query('UPDATE wallets SET balance = $1, updated_at = NOW() WHERE id = $2', [after, nw.id]);
            if (nums.wallet_deducted !== 0) {
              await client.query(
                `INSERT INTO wallet_ledger (wallet_id, store_id, entry_type, amount, balance_before, balance_after, reference_sheet_id, note, created_by)
                 VALUES ($1,$2,'transaction_debit',$3,$4,$5,$6,$7,$8)`,
                [nw.id, nw.store_id, -nums.wallet_deducted, Number(nw.balance), after, old.id, `Updated Entry #${old.id}`, req.user.id]
              );
            }
          }
        } else {
          walletBalanceAfter = null;
        }
      }

      const newStockId = body.stock_item_id !== undefined ? (body.stock_item_id ? parseInt(body.stock_item_id, 10) : null) : old.stock_item_id;
      const newStockQty = body.stock_qty_used !== undefined ? (Number(body.stock_qty_used) || 0) : Number(old.stock_qty_used) || 0;

      if (old.stock_item_id !== newStockId || Number(old.stock_qty_used) !== newStockQty) {
        if (old.stock_item_id && Number(old.stock_qty_used) > 0) {
          const { rows: osRows } = await client.query('SELECT * FROM stock_items WHERE id = $1 FOR UPDATE', [old.stock_item_id]);
          if (osRows.length) {
            const restoredQty = Math.round((Number(osRows[0].quantity) + Number(old.stock_qty_used)) * 100) / 100;
            await client.query('UPDATE stock_items SET quantity = $1, updated_at = NOW() WHERE id = $2', [restoredQty, old.stock_item_id]);
          }
        }
        if (newStockId && newStockQty > 0) {
          const { rows: nsRows } = await client.query('SELECT * FROM stock_items WHERE id = $1 FOR UPDATE', [newStockId]);
          if (nsRows.length) {
            const afterQty = Math.round((Number(nsRows[0].quantity) - newStockQty) * 100) / 100;
            await client.query('UPDATE stock_items SET quantity = $1, updated_at = NOW() WHERE id = $2', [afterQty, newStockId]);
          }
        }
      }

      let serviceName = body.service_name !== undefined ? body.service_name : old.service_name;
      const newServiceId = body.service_id !== undefined ? (body.service_id ? parseInt(body.service_id, 10) : null) : old.service_id;
      if (newServiceId && newServiceId !== old.service_id && !body.service_name) {
        const { rows: svRows } = await client.query('SELECT name FROM services WHERE id = $1', [newServiceId]);
        if (svRows.length) serviceName = svRows[0].name;
      }

      const mergedCustomData =
        body.custom_data !== undefined
          ? { ...(old.custom_data || {}), ...(body.custom_data || {}) }
          : old.custom_data;

      // Two-way sync: if client_name or client_phone is corrected inside the Live Sheet, update Customer Details too!
      let resolvedClientId = old.client_id;
      const nextClientName = body.client_name !== undefined ? String(body.client_name || '').trim() : old.client_name;
      const nextClientPhone = body.client_phone !== undefined ? String(body.client_phone || '').trim() : old.client_phone;
      const nextDigits = String(nextClientPhone || '').replace(/\D/g, '');

      if (body.client_name !== undefined || body.client_phone !== undefined) {
        if (resolvedClientId) {
          await client.query(
            `UPDATE clients
             SET name = COALESCE(NULLIF($1, ''), name),
                 phone = COALESCE(NULLIF($2, ''), phone),
                 updated_at = NOW()
             WHERE id = $3`,
            [nextClientName, nextClientPhone, resolvedClientId]
          );
        } else if (nextDigits.length >= 6) {
          const { rows: found } = await client.query(
            `SELECT id, name FROM clients WHERE REGEXP_REPLACE(phone, '[^0-9]', '', 'g') = $1 LIMIT 1`,
            [nextDigits]
          );
          if (found.length) {
            resolvedClientId = found[0].id;
            if (nextClientName && nextClientName !== found[0].name) {
              await client.query('UPDATE clients SET name = $1, updated_at = NOW() WHERE id = $2', [nextClientName, resolvedClientId]);
            }
          } else if (nextClientName) {
            const { rows: createdCl } = await client.query(
              `INSERT INTO clients (store_id, name, phone, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
              [old.store_id, nextClientName, nextClientPhone, req.user.id]
            );
            resolvedClientId = createdCl[0].id;
          }
        }
      }

      const { rows: updatedRows } = await client.query(
        `UPDATE sheet_entries
         SET entry_date = COALESCE($1, entry_date),
             client_id = $2,
             client_name = COALESCE($3, client_name),
             client_phone = COALESCE($4, client_phone),
             service_id = $5,
             service_name = $6,
             wallet_id = $7,
             wallet_name = $8,
             sender_name = COALESCE($9, sender_name),
             sender_phone = COALESCE($10, sender_phone),
             receiver_name = COALESCE($11, receiver_name),
             receiver_details = COALESCE($12, receiver_details),
             amount = $13,
             service_charge = $14,
             customer_tax = $15,
             internal_tax = $16,
             total_payable = $17,
             net_profit = $18,
             wallet_deducted = $19,
             wallet_balance_after = $20,
             stock_item_id = $21,
             stock_qty_used = $22,
             payment_mode = COALESCE($23, payment_mode),
             status = COALESCE($24, status),
             custom_data = $25,
             notes = COALESCE($26, notes),
             updated_by = $27,
             updated_at = NOW()
         WHERE id = $28
         RETURNING *`,
        [
          body.entry_date ?? null,
          resolvedClientId,
          body.client_name !== undefined ? nextClientName : null,
          body.client_phone !== undefined ? nextClientPhone : null,
          newServiceId,
          serviceName,
          newWalletId,
          newWalletRow ? newWalletRow.name : (newWalletId ? old.wallet_name : ''),
          body.sender_name ?? null,
          body.sender_phone ?? null,
          body.receiver_name ?? null,
          body.receiver_details ?? null,
          nums.amount,
          nums.service_charge,
          nums.customer_tax,
          nums.internal_tax,
          nums.total_payable,
          nums.net_profit,
          nums.wallet_deducted,
          walletBalanceAfter,
          newStockId,
          newStockQty,
          body.payment_mode ?? null,
          body.status ?? null,
          JSON.stringify(mergedCustomData || {}),
          body.notes ?? null,
          req.user.id,
          id,
        ]
      );

      // Track what actually changed for structured activity log
      const changes = {};
      const watchKeys = ['service_name', 'client_name', 'client_phone', 'wallet_name', 'amount', 'service_charge', 'customer_tax', 'internal_tax', 'status', 'payment_mode', 'sender_name', 'receiver_name', 'notes'];
      for (const k of watchKeys) {
        if (String(old[k] ?? '') !== String(updatedRows[0][k] ?? '')) {
          changes[k] = `${old[k] ?? '—'} → ${updatedRows[0][k] ?? '—'}`;
        }
      }
      if (body.custom_data) {
        for (const [ck, cv] of Object.entries(body.custom_data)) {
          changes[ck] = `${old.custom_data?.[ck] ?? '—'} → ${cv}`;
        }
      }

      return { updated: updatedRows[0], changedFields: changes };
    });

    await logActivity(req, {
      module: 'sheet',
      action: 'UPDATE_ENTRY',
      entityType: 'sheet_entry',
      entityId: updated.id,
      storeId: updated.store_id,
      details: {
        row_id: updated.id,
        client: updated.client_name || updated.client_phone,
        service: updated.service_name,
        edited: changedFields,
      },
    });

    res.json({ entry: updated });
  } catch (err) {
    console.error('Update sheet entry error:', err);
    res.status(err.status || 500).json({ error: err.message || 'Failed to update sheet entry' });
  }
});

// Delete Sheet Entry
router.delete('/entries/:id', requirePermission('can_delete'), async (req, res) => {
  try {
    const { id } = req.params;

    const deleted = await withTransaction(async (client) => {
      const { rows } = await client.query('SELECT * FROM sheet_entries WHERE id = $1 FOR UPDATE', [id]);
      if (!rows.length) throw Object.assign(new Error('Sheet entry not found'), { status: 404 });
      const entry = rows[0];

      if (entry.wallet_id && Number(entry.wallet_deducted) !== 0) {
        const { rows: wRows } = await client.query('SELECT * FROM wallets WHERE id = $1 FOR UPDATE', [entry.wallet_id]);
        if (wRows.length) {
          const w = wRows[0];
          const restored = Math.round((Number(w.balance) + Number(entry.wallet_deducted)) * 100) / 100;
          await client.query('UPDATE wallets SET balance = $1, updated_at = NOW() WHERE id = $2', [restored, w.id]);
          await client.query(
            `INSERT INTO wallet_ledger (wallet_id, store_id, entry_type, amount, balance_before, balance_after, note, created_by)
             VALUES ($1,$2,'transaction_reversal',$3,$4,$5,$6,$7)`,
            [w.id, w.store_id, Number(entry.wallet_deducted), Number(w.balance), restored, `Deleted Entry #${entry.id}`, req.user.id]
          );
        }
      }

      if (entry.stock_item_id && Number(entry.stock_qty_used) > 0) {
        const { rows: stRows } = await client.query('SELECT * FROM stock_items WHERE id = $1 FOR UPDATE', [entry.stock_item_id]);
        if (stRows.length) {
          const restoredQty = Math.round((Number(stRows[0].quantity) + Number(entry.stock_qty_used)) * 100) / 100;
          await client.query('UPDATE stock_items SET quantity = $1, updated_at = NOW() WHERE id = $2', [restoredQty, entry.stock_item_id]);
        }
      }

      await client.query('DELETE FROM sheet_entries WHERE id = $1', [id]);
      return entry;
    });

    await logActivity(req, {
      module: 'sheet',
      action: 'DELETE_ENTRY',
      entityType: 'sheet_entry',
      entityId: deleted.id,
      storeId: deleted.store_id,
      details: { row_id: deleted.id, client: deleted.client_name, service: deleted.service_name, amount: deleted.amount },
    });

    res.json({ message: 'Entry deleted and balances reversed' });
  } catch (err) {
    console.error('Delete sheet entry error:', err);
    res.status(err.status || 500).json({ error: err.message || 'Failed to delete entry' });
  }
});

module.exports = router;
