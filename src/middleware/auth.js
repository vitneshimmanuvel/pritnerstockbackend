const jwt = require('jsonwebtoken');
const { query } = require('../config/db');

const JWT_SECRET = process.env.JWT_SECRET || 'sevadesk_fallback_secret_2026';

async function authenticate(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const decoded = jwt.verify(token, JWT_SECRET);
    const { rows } = await query(
      `SELECT u.id, u.name, u.email, u.phone, u.role, u.store_id, u.permissions, u.is_active,
              s.name AS store_name, s.code AS store_code
       FROM users u
       LEFT JOIN stores s ON s.id = u.store_id
       WHERE u.id = $1`,
      [decoded.id]
    );

    if (!rows.length || !rows[0].is_active) {
      return res.status(401).json({ error: 'User account is inactive or no longer exists' });
    }

    req.user = rows[0];
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function isAdminUser(user) {
  return user && (user.role === 'super_admin' || user.role === 'admin');
}

function hasPermission(user, perm) {
  if (!user) return false;
  if (isAdminUser(user)) return true;
  return Boolean(user.permissions && user.permissions[perm]);
}

function requirePermission(perm) {
  return (req, res, next) => {
    if (!hasPermission(req.user, perm)) {
      return res.status(403).json({ error: `Permission denied: requires '${perm}' access` });
    }
    next();
  };
}

function requireAdmin(req, res, next) {
  if (!isAdminUser(req.user)) {
    return res.status(403).json({ error: 'Admin access only' });
  }
  next();
}

/**
 * Determines which store_id filter applies for a read request.
 * Returns null if the user can view all stores and requested 'all' or omitted store_id.
 */
function resolveReadStoreId(req) {
  const canViewAll = hasPermission(req.user, 'view_all_stores');
  const requested = req.query.store_id;

  if (canViewAll) {
    if (!requested || requested === 'all') return null;
    const parsed = parseInt(requested, 10);
    return Number.isNaN(parsed) ? null : parsed;
  }

  return req.user.store_id || null;
}

/**
 * Determines target store_id for a write request.
 */
function resolveWriteStoreId(req, explicitStoreId) {
  const canViewAll = hasPermission(req.user, 'view_all_stores');
  if (canViewAll && explicitStoreId && explicitStoreId !== 'all') {
    const parsed = parseInt(explicitStoreId, 10);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return req.user.store_id || (explicitStoreId ? parseInt(explicitStoreId, 10) : null);
}

module.exports = {
  JWT_SECRET,
  authenticate,
  isAdminUser,
  hasPermission,
  requirePermission,
  requireAdmin,
  resolveReadStoreId,
  resolveWriteStoreId,
};
