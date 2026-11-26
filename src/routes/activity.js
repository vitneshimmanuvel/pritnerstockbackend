const express = require('express');
const { query } = require('../config/db');
const { authenticate, requirePermission, resolveReadStoreId } = require('../middleware/auth');

const router = express.Router();
router.use(authenticate);

router.get('/', requirePermission('activity_logs'), async (req, res) => {
  try {
    const storeId = resolveReadStoreId(req);
    const { user_id, module, action_group, search, date_from, date_to, limit = 250 } = req.query;
    const params = [];
    const conditions = [];

    if (storeId) {
      params.push(storeId);
      conditions.push(`al.store_id = $${params.length}`);
    }
    if (user_id && user_id !== 'all') {
      params.push(parseInt(user_id, 10));
      conditions.push(`al.user_id = $${params.length}`);
    }
    if (module && module !== 'all') {
      params.push(module);
      conditions.push(`al.module = $${params.length}`);
    }
    if (action_group === 'sessions') {
      conditions.push(`al.action IN ('LOGIN', 'LOGOUT')`);
    } else if (action_group === 'entries') {
      conditions.push(`al.action LIKE 'CREATE%' OR al.action LIKE '%ADD%'`);
    } else if (action_group === 'edits') {
      conditions.push(`al.action LIKE 'UPDATE%' OR al.action LIKE 'DELETE%' OR al.action LIKE 'HIDE%' OR al.action LIKE '%ADJUST%' OR al.action LIKE 'RESTOCK%'`);
    }
    if (date_from) {
      params.push(date_from);
      conditions.push(`al.created_at >= $${params.length}::date`);
    }
    if (date_to) {
      params.push(date_to);
      conditions.push(`al.created_at < ($${params.length}::date + INTERVAL '1 day')`);
    }
    if (search) {
      params.push(`%${search.trim()}%`);
      conditions.push(
        `(al.user_name ILIKE $${params.length} OR al.action ILIKE $${params.length} OR al.store_name ILIKE $${params.length} OR al.details::text ILIKE $${params.length})`
      );
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(Math.min(parseInt(limit, 10) || 250, 500));

    const userParams = storeId ? [storeId] : [];
    const userWhere = storeId ? 'WHERE u.store_id = $1' : '';

    const [{ rows: logs }, { rows: usersSummary }] = await Promise.all([
      query(
        `SELECT al.*
         FROM activity_logs al
         ${where}
         ORDER BY al.created_at DESC
         LIMIT $${params.length}`,
        params
      ),
      query(
        `SELECT u.id, u.name, u.email, u.role, u.is_active,
                u.last_login_at, u.last_logout_at,
                s.name AS store_name,
                (SELECT COUNT(*)::int FROM activity_logs a WHERE a.user_id = u.id AND (a.action LIKE 'CREATE%' OR a.action LIKE '%ADD%')) AS entries_added,
                (SELECT COUNT(*)::int FROM activity_logs a WHERE a.user_id = u.id AND (a.action LIKE 'UPDATE%' OR a.action LIKE 'DELETE%' OR a.action LIKE 'HIDE%' OR a.action LIKE '%ADJUST%')) AS edits_made,
                (SELECT COUNT(*)::int FROM activity_logs a WHERE a.user_id = u.id) AS total_actions
         FROM users u
         LEFT JOIN stores s ON s.id = u.store_id
         ${userWhere}
         ORDER BY u.last_login_at DESC NULLS LAST, u.id ASC`,
        userParams
      ),
    ]);

    res.json({ logs, users_summary: usersSummary });
  } catch (err) {
    console.error('Activity logs error:', err);
    res.status(500).json({ error: 'Failed to load activity logs' });
  }
});

module.exports = router;
