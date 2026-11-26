const express = require('express');
const { query, withTransaction } = require('../config/db');
const { authenticate, requirePermission, resolveReadStoreId, resolveWriteStoreId } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLogger');

const router = express.Router();
router.use(authenticate);

// List wallets with store scoping
router.get('/', async (req, res) => {
  try {
    const storeId = resolveReadStoreId(req);
    const params = [];
    const conditions = [];

    if (storeId) {
      params.push(storeId);
      conditions.push(`w.store_id = $${params.length}`);
    }
    if (req.query.include_inactive !== 'true') {
      conditions.push('w.is_active = TRUE');
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await query(
      `SELECT w.*, s.name AS store_name, s.code AS store_code
       FROM wallets w
       JOIN stores s ON s.id = w.store_id
       ${where}
       ORDER BY w.store_id ASC, w.id ASC`,
      params
    );

    res.json({ wallets: rows });
  } catch (err) {
    console.error('List wallets error:', err);
    res.status(500).json({ error: 'Failed to load wallets' });
  }
});

// Create wallet / recharge app / bank transfer pool
router.post('/', requirePermission('wallets'), async (req, res) => {
  try {
    const {
      store_id,
      name,
      provider = '',
      wallet_type = 'recharge',
      balance = 0,
      low_balance_alert = 2000,
      account_details = '',
    } = req.body;

    const targetStoreId = resolveWriteStoreId(req, store_id);
    if (!targetStoreId) {
      return res.status(400).json({ error: 'Store is required' });
    }
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Wallet / App name is required' });
    }

    const initialBal = Number(balance) || 0;

    const wallet = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO wallets (store_id, name, provider, wallet_type, balance, low_balance_alert, account_details)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING *`,
        [targetStoreId, name.trim(), provider, wallet_type, initialBal, Number(low_balance_alert) || 0, account_details]
      );
      const created = rows[0];

      if (initialBal !== 0) {
        await client.query(
          `INSERT INTO wallet_ledger (wallet_id, store_id, entry_type, amount, balance_before, balance_after, note, created_by)
           VALUES ($1,$2,'topup',$3,0,$3,'Opening balance',$4)`,
          [created.id, targetStoreId, initialBal, req.user.id]
        );
      }
      return created;
    });

    await logActivity(req, {
      module: 'wallets',
      action: 'CREATE_WALLET',
      entityType: 'wallet',
      entityId: wallet.id,
      storeId: targetStoreId,
      details: { name: wallet.name, provider: wallet.provider, balance: wallet.balance },
    });

    res.status(201).json({ wallet });
  } catch (err) {
    console.error('Create wallet error:', err);
    res.status(500).json({ error: 'Failed to create wallet' });
  }
});

// Update wallet metadata
router.put('/:id', requirePermission('wallets'), async (req, res) => {
  try {
    const { id } = req.params;
    const { name, provider, wallet_type, low_balance_alert, account_details, is_active } = req.body;

    const { rows } = await query(
      `UPDATE wallets
       SET name = COALESCE($1, name),
           provider = COALESCE($2, provider),
           wallet_type = COALESCE($3, wallet_type),
           low_balance_alert = COALESCE($4, low_balance_alert),
           account_details = COALESCE($5, account_details),
           is_active = COALESCE($6, is_active),
           updated_at = NOW()
       WHERE id = $7
       RETURNING *`,
      [name, provider, wallet_type, low_balance_alert !== undefined ? Number(low_balance_alert) : null, account_details, is_active, id]
    );

    if (!rows.length) {
      return res.status(404).json({ error: 'Wallet not found' });
    }

    await logActivity(req, {
      module: 'wallets',
      action: 'UPDATE_WALLET',
      entityType: 'wallet',
      entityId: rows[0].id,
      storeId: rows[0].store_id,
      details: { name: rows[0].name },
    });

    res.json({ wallet: rows[0] });
  } catch (err) {
    console.error('Update wallet error:', err);
    res.status(500).json({ error: 'Failed to update wallet' });
  }
});

// Top-up or manual adjustment on wallet balance
router.post('/:id/adjust', requirePermission('wallets'), async (req, res) => {
  try {
    const { id } = req.params;
    const { amount, entry_type = 'topup', note = '' } = req.body;
    const delta = Number(amount);

    if (!Number.isFinite(delta) || delta === 0) {
      return res.status(400).json({ error: 'A non-zero numeric amount is required' });
    }

    const signedDelta = entry_type === 'debit' ? -Math.abs(delta) : entry_type === 'topup' ? Math.abs(delta) : delta;

    const result = await withTransaction(async (client) => {
      const { rows: wRows } = await client.query('SELECT * FROM wallets WHERE id = $1 FOR UPDATE', [id]);
      if (!wRows.length) {
        throw Object.assign(new Error('Wallet not found'), { status: 404 });
      }
      const wallet = wRows[0];
      const before = Number(wallet.balance);
      const after = Math.round((before + signedDelta) * 100) / 100;

      const { rows: updated } = await client.query(
        'UPDATE wallets SET balance = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
        [after, id]
      );

      await client.query(
        `INSERT INTO wallet_ledger (wallet_id, store_id, entry_type, amount, balance_before, balance_after, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [wallet.id, wallet.store_id, entry_type, signedDelta, before, after, note || (signedDelta > 0 ? 'Wallet refill / top-up' : 'Manual adjustment'), req.user.id]
      );

      return { wallet: updated[0], before, after };
    });

    await logActivity(req, {
      module: 'wallets',
      action: signedDelta > 0 ? 'WALLET_TOPUP' : 'WALLET_ADJUST',
      entityType: 'wallet',
      entityId: result.wallet.id,
      storeId: result.wallet.store_id,
      details: { wallet_name: result.wallet.name, change: signedDelta, before: result.before, after: result.after, note },
    });

    res.json({ wallet: result.wallet });
  } catch (err) {
    console.error('Adjust wallet error:', err);
    res.status(err.status || 500).json({ error: err.message || 'Failed to adjust wallet balance' });
  }
});

// Wallet ledger history
router.get('/ledger/list', async (req, res) => {
  try {
    const storeId = resolveReadStoreId(req);
    const { wallet_id, limit = 100 } = req.query;
    const params = [];
    const conditions = [];

    if (storeId) {
      params.push(storeId);
      conditions.push(`wl.store_id = $${params.length}`);
    }
    if (wallet_id && wallet_id !== 'all') {
      params.push(parseInt(wallet_id, 10));
      conditions.push(`wl.wallet_id = $${params.length}`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(Math.min(parseInt(limit, 10) || 100, 300));

    const { rows } = await query(
      `SELECT wl.*, w.name AS wallet_name, w.provider, s.name AS store_name, u.name AS created_by_name
       FROM wallet_ledger wl
       JOIN wallets w ON w.id = wl.wallet_id
       JOIN stores s ON s.id = wl.store_id
       LEFT JOIN users u ON u.id = wl.created_by
       ${where}
       ORDER BY wl.created_at DESC
       LIMIT $${params.length}`,
      params
    );

    res.json({ ledger: rows });
  } catch (err) {
    console.error('Wallet ledger error:', err);
    res.status(500).json({ error: 'Failed to load wallet ledger' });
  }
});

// ===== Internal Recharge Plans =====

router.get('/plans/list', async (req, res) => {
  try {
    const storeId = resolveReadStoreId(req);
    const { wallet_id, operator } = req.query;
    const params = [];
    const conditions = ['rp.is_active = TRUE'];

    if (storeId) {
      params.push(storeId);
      conditions.push(`(w.store_id = $${params.length} OR rp.wallet_id IS NULL)`);
    }
    if (wallet_id && wallet_id !== 'all') {
      params.push(parseInt(wallet_id, 10));
      conditions.push(`rp.wallet_id = $${params.length}`);
    }
    if (operator && operator !== 'all') {
      params.push(operator);
      conditions.push(`LOWER(rp.operator) = LOWER($${params.length})`);
    }

    const { rows } = await query(
      `SELECT rp.*, w.name AS wallet_name, w.store_id
       FROM recharge_plans rp
       LEFT JOIN wallets w ON w.id = rp.wallet_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY rp.operator ASC, rp.amount ASC`,
      params
    );

    res.json({ plans: rows });
  } catch (err) {
    console.error('List plans error:', err);
    res.status(500).json({ error: 'Failed to load recharge plans' });
  }
});

router.post('/plans', requirePermission('wallets'), async (req, res) => {
  try {
    const {
      wallet_id = null,
      operator,
      plan_name,
      amount,
      validity = '',
      data_benefit = '',
      customer_charge = 0,
      internal_fee = 0,
      description = '',
    } = req.body;

    if (!operator || !plan_name || amount === undefined) {
      return res.status(400).json({ error: 'Operator, plan name, and amount are required' });
    }

    const { rows } = await query(
      `INSERT INTO recharge_plans (wallet_id, operator, plan_name, amount, validity, data_benefit, customer_charge, internal_fee, description)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        wallet_id || null,
        operator.trim(),
        plan_name.trim(),
        Number(amount) || 0,
        validity,
        data_benefit,
        Number(customer_charge) || 0,
        Number(internal_fee) || 0,
        description,
      ]
    );

    await logActivity(req, {
      module: 'wallets',
      action: 'CREATE_RECHARGE_PLAN',
      entityType: 'recharge_plan',
      entityId: rows[0].id,
      details: { operator: rows[0].operator, plan_name: rows[0].plan_name, amount: rows[0].amount },
    });

    res.status(201).json({ plan: rows[0] });
  } catch (err) {
    console.error('Create plan error:', err);
    res.status(500).json({ error: 'Failed to create recharge plan' });
  }
});

router.put('/plans/:planId', requirePermission('wallets'), async (req, res) => {
  try {
    const { planId } = req.params;
    const { wallet_id, operator, plan_name, amount, validity, data_benefit, customer_charge, internal_fee, description, is_active } = req.body;

    const { rows } = await query(
      `UPDATE recharge_plans
       SET wallet_id = COALESCE($1, wallet_id),
           operator = COALESCE($2, operator),
           plan_name = COALESCE($3, plan_name),
           amount = COALESCE($4, amount),
           validity = COALESCE($5, validity),
           data_benefit = COALESCE($6, data_benefit),
           customer_charge = COALESCE($7, customer_charge),
           internal_fee = COALESCE($8, internal_fee),
           description = COALESCE($9, description),
           is_active = COALESCE($10, is_active)
       WHERE id = $11
       RETURNING *`,
      [
        wallet_id !== undefined ? (wallet_id || null) : null,
        operator ?? null,
        plan_name ?? null,
        amount !== undefined ? Number(amount) : null,
        validity ?? null,
        data_benefit ?? null,
        customer_charge !== undefined ? Number(customer_charge) : null,
        internal_fee !== undefined ? Number(internal_fee) : null,
        description ?? null,
        is_active ?? null,
        planId,
      ]
    );

    if (!rows.length) {
      return res.status(404).json({ error: 'Plan not found' });
    }

    res.json({ plan: rows[0] });
  } catch (err) {
    console.error('Update plan error:', err);
    res.status(500).json({ error: 'Failed to update recharge plan' });
  }
});

router.delete('/plans/:planId', requirePermission('wallets'), async (req, res) => {
  try {
    const { planId } = req.params;
    const { rows } = await query('DELETE FROM recharge_plans WHERE id = $1 RETURNING id, plan_name', [planId]);
    if (!rows.length) {
      return res.status(404).json({ error: 'Plan not found' });
    }

    await logActivity(req, {
      module: 'wallets',
      action: 'DELETE_RECHARGE_PLAN',
      entityType: 'recharge_plan',
      entityId: rows[0].id,
      details: { plan_name: rows[0].plan_name },
    });

    res.json({ message: 'Plan deleted' });
  } catch (err) {
    console.error('Delete plan error:', err);
    res.status(500).json({ error: 'Failed to delete recharge plan' });
  }
});

router.delete('/:id', requirePermission('wallets'), async (req, res) => {
  try {
    const { id } = req.params;
    const { rows } = await query('DELETE FROM wallets WHERE id = $1 RETURNING id, name, store_id', [id]);
    if (!rows.length) {
      return res.status(404).json({ error: 'Wallet not found' });
    }

    await logActivity(req, {
      module: 'wallets',
      action: 'DELETE_WALLET',
      entityType: 'wallet',
      entityId: rows[0].id,
      storeId: rows[0].store_id,
      details: { name: rows[0].name },
    });

    res.json({ message: 'Wallet deleted' });
  } catch (err) {
    console.error('Delete wallet error:', err);
    res.status(500).json({ error: 'Failed to delete wallet' });
  }
});

module.exports = router;
