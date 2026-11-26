const express = require('express');
const { query } = require('../config/db');
const { authenticate, resolveReadStoreId, hasPermission } = require('../middleware/auth');

const router = express.Router();
router.use(authenticate);

router.get('/summary', async (req, res) => {
  try {
    const storeId = resolveReadStoreId(req);
    const { date_from, date_to } = req.query;

    const params = [];
    const conditions = [];

    if (storeId) {
      params.push(storeId);
      conditions.push(`se.store_id = $${params.length}`);
    }
    if (date_from) {
      params.push(date_from);
      conditions.push(`se.entry_date >= $${params.length}::date`);
    }
    if (date_to) {
      params.push(date_to);
      conditions.push(`se.entry_date <= $${params.length}::date`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const storeOnlyParams = storeId ? [storeId] : [];
    const storeOnlyWhere = storeId ? 'WHERE store_id = $1' : '';

    const storeJoinParams = [];
    const storeJoinConds = [];
    if (date_from) {
      storeJoinParams.push(date_from);
      storeJoinConds.push(`se.entry_date >= $${storeJoinParams.length}::date`);
    }
    if (date_to) {
      storeJoinParams.push(date_to);
      storeJoinConds.push(`se.entry_date <= $${storeJoinParams.length}::date`);
    }
    let storeBreakdownWhere = '';
    if (storeId) {
      storeJoinParams.push(storeId);
      storeBreakdownWhere = `WHERE s.id = $${storeJoinParams.length}`;
    }
    const storeJoinExtra = storeJoinConds.length ? `AND ${storeJoinConds.join(' AND ')}` : '';

    const [
      kpiRes,
      todayRes,
      walletsRes,
      storeBreakdownRes,
      serviceBreakdownRes,
      stockShowcaseRes,
      clientStatsRes,
      recentActivityRes,
    ] = await Promise.all([
      query(
        `SELECT COUNT(*)::int AS total_entries,
                COALESCE(SUM(amount), 0)::numeric(14,2) AS total_volume,
                COALESCE(SUM(service_charge), 0)::numeric(14,2) AS total_charges,
                COALESCE(SUM(customer_tax), 0)::numeric(14,2) AS total_customer_tax,
                COALESCE(SUM(internal_tax), 0)::numeric(14,2) AS total_internal_tax,
                COALESCE(SUM(total_payable), 0)::numeric(14,2) AS total_collected,
                COALESCE(SUM(net_profit), 0)::numeric(14,2) AS total_profit
         FROM sheet_entries se
         ${where}`,
        params
      ),
      query(
        `SELECT COUNT(*)::int AS today_entries,
                COALESCE(SUM(total_payable), 0)::numeric(14,2) AS today_collected,
                COALESCE(SUM(net_profit), 0)::numeric(14,2) AS today_profit
         FROM sheet_entries se
         WHERE se.entry_date = CURRENT_DATE ${storeId ? 'AND se.store_id = $1' : ''}`,
        storeOnlyParams
      ),
      query(
        `SELECT w.id, w.name, w.provider, w.wallet_type, w.balance, w.low_balance_alert, w.store_id, s.name AS store_name
         FROM wallets w
         JOIN stores s ON s.id = w.store_id
         WHERE w.is_active = TRUE ${storeId ? 'AND w.store_id = $1' : ''}
         ORDER BY w.store_id ASC, w.id ASC`,
        storeOnlyParams
      ),
      query(
        `SELECT s.id, s.name, s.code, s.is_active,
                (SELECT COUNT(*)::int FROM users u WHERE u.store_id = s.id AND u.is_active = TRUE) AS worker_count,
                (SELECT COUNT(*)::int FROM clients c WHERE c.store_id = s.id) AS client_count,
                (SELECT COALESCE(SUM(w.balance), 0)::numeric(14,2) FROM wallets w WHERE w.store_id = s.id AND w.is_active = TRUE) AS wallet_balance,
                (SELECT COUNT(*)::int FROM stock_items si WHERE si.store_id = s.id AND si.is_active = TRUE AND si.quantity <= si.min_threshold) AS low_stock_count,
                COUNT(se.id)::int AS entry_count,
                COALESCE(SUM(se.amount), 0)::numeric(14,2) AS volume,
                COALESCE(SUM(se.service_charge), 0)::numeric(14,2) AS charges,
                COALESCE(SUM(se.internal_tax), 0)::numeric(14,2) AS internal_tax,
                COALESCE(SUM(se.total_payable), 0)::numeric(14,2) AS collected,
                COALESCE(SUM(se.net_profit), 0)::numeric(14,2) AS profit
         FROM stores s
         LEFT JOIN sheet_entries se ON se.store_id = s.id ${storeJoinExtra}
         ${storeBreakdownWhere}
         GROUP BY s.id
         ORDER BY profit DESC, s.id ASC`,
        storeJoinParams
      ),
      query(
        `SELECT COALESCE(NULLIF(se.service_name, ''), 'Custom / Unassigned') AS service_name,
                COUNT(*)::int AS count,
                COALESCE(SUM(se.amount), 0)::numeric(14,2) AS volume,
                COALESCE(SUM(se.service_charge), 0)::numeric(14,2) AS charges,
                COALESCE(SUM(se.net_profit), 0)::numeric(14,2) AS profit
         FROM sheet_entries se
         ${where}
         GROUP BY 1
         ORDER BY count DESC
         LIMIT 10`,
        params
      ),
      query(
        `SELECT si.id, si.name, si.sku, si.category, si.quantity, si.unit, si.min_threshold, si.sell_price, si.image_url,
                s.name AS store_name,
                CASE
                  WHEN si.quantity <= 0 THEN 'out_of_stock'
                  WHEN si.quantity <= si.min_threshold THEN 'low_stock'
                  ELSE 'in_stock'
                END AS stock_status
         FROM stock_items si
         JOIN stores s ON s.id = si.store_id
         WHERE si.is_active = TRUE ${storeId ? 'AND si.store_id = $1' : ''}
         ORDER BY (si.quantity <= si.min_threshold) DESC, si.quantity ASC
         LIMIT 12`,
        storeOnlyParams
      ),
      query(
        `SELECT COUNT(*)::int AS total_clients,
                COUNT(*) FILTER (WHERE created_at::date = CURRENT_DATE)::int AS new_today,
                (SELECT COUNT(*)::int FROM client_documents ${storeOnlyWhere}) AS total_documents
         FROM clients
         ${storeOnlyWhere}`,
        storeOnlyParams
      ),
      query(
        `SELECT id, user_name, store_name, module, action, details, created_at
         FROM activity_logs
         ${storeOnlyWhere}
         ORDER BY created_at DESC
         LIMIT 12`,
        storeOnlyParams
      ),
    ]);

    const totalWalletBalance = walletsRes.rows.reduce((sum, w) => sum + (Number(w.balance) || 0), 0);
    const lowBalanceWallets = walletsRes.rows.filter((w) => Number(w.balance) <= Number(w.low_balance_alert));

    res.json({
      scope: storeId ? 'store' : 'company',
      can_view_all_stores: hasPermission(req.user, 'view_all_stores'),
      kpis: {
        ...kpiRes.rows[0],
        ...todayRes.rows[0],
        total_wallet_balance: Math.round(totalWalletBalance * 100) / 100,
        low_balance_wallet_count: lowBalanceWallets.length,
        ...clientStatsRes.rows[0],
      },
      wallets: walletsRes.rows,
      stores: storeBreakdownRes.rows,
      services: serviceBreakdownRes.rows,
      stock_showcase: stockShowcaseRes.rows,
      recent_activity: recentActivityRes.rows,
    });
  } catch (err) {
    console.error('Dashboard summary error:', err);
    res.status(500).json({ error: 'Failed to load dashboard summary' });
  }
});

module.exports = router;
