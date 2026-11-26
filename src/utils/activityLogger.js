const { query } = require('../config/db');

async function logActivity(req, { module, action, entityType = '', entityId = null, storeId = null, storeName = '', details = {} }) {
  try {
    const user = req && req.user ? req.user : null;
    const resolvedStoreId = storeId !== null && storeId !== undefined ? storeId : (user ? user.store_id : null);
    let resolvedStoreName = storeName || (user && user.store_id === resolvedStoreId ? user.store_name : '');

    if (resolvedStoreId && !resolvedStoreName) {
      const { rows } = await query('SELECT name FROM stores WHERE id = $1', [resolvedStoreId]);
      if (rows.length) resolvedStoreName = rows[0].name;
    }

    const ip =
      (req && req.headers && (req.headers['x-forwarded-for'] || '').split(',')[0].trim()) ||
      (req && req.socket && req.socket.remoteAddress) ||
      '';

    await query(
      `INSERT INTO activity_logs (user_id, user_name, store_id, store_name, module, action, entity_type, entity_id, details, ip_address)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        user ? user.id : null,
        user ? user.name : 'System',
        resolvedStoreId || null,
        resolvedStoreName || '',
        module,
        action,
        entityType,
        entityId,
        JSON.stringify(details || {}),
        ip,
      ]
    );
  } catch (err) {
    console.error('Activity log failed:', err.message);
  }
}

module.exports = { logActivity };
