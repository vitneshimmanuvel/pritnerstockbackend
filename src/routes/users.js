const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../config/db');
const { ROLE_PRESETS } = require('../db/initDb');
const { authenticate, requirePermission } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLogger');

const router = express.Router();
router.use(authenticate);

router.get('/presets', (req, res) => {
  res.json({ presets: ROLE_PRESETS });
});

router.get('/', requirePermission('users'), async (req, res) => {
  try {
    const { store_id, search } = req.query;
    const params = [];
    const conditions = [];

    if (store_id && store_id !== 'all') {
      params.push(parseInt(store_id, 10));
      conditions.push(`u.store_id = $${params.length}`);
    }

    if (search) {
      params.push(`%${search.trim()}%`);
      conditions.push(`(u.name ILIKE $${params.length} OR u.email ILIKE $${params.length} OR u.phone ILIKE $${params.length})`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await query(
      `SELECT u.id, u.name, u.email, u.phone, u.role, u.store_id, u.permissions, u.is_active, u.last_login_at, u.created_at,
              s.name AS store_name, s.code AS store_code
       FROM users u
       LEFT JOIN stores s ON s.id = u.store_id
       ${where}
       ORDER BY u.id ASC`,
      params
    );

    res.json({ users: rows });
  } catch (err) {
    console.error('List users error:', err);
    res.status(500).json({ error: 'Failed to load users' });
  }
});

router.post('/', requirePermission('users'), async (req, res) => {
  try {
    const { name, email, phone = '', password, role = 'worker', store_id = null, permissions } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Name, email, and password are required' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const finalPerms = permissions && typeof permissions === 'object'
      ? permissions
      : (ROLE_PRESETS[role] || ROLE_PRESETS.worker);

    const { rows } = await query(
      `INSERT INTO users (name, email, phone, password_hash, role, store_id, permissions)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, name, email, phone, role, store_id, permissions, is_active, created_at`,
      [name.trim(), email.trim().toLowerCase(), phone, passwordHash, role, store_id || null, JSON.stringify(finalPerms)]
    );

    await logActivity(req, {
      module: 'users',
      action: 'CREATE_USER',
      entityType: 'user',
      entityId: rows[0].id,
      storeId: rows[0].store_id,
      details: { name: rows[0].name, email: rows[0].email, role: rows[0].role },
    });

    res.status(201).json({ user: rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ error: 'A user with this email already exists' });
    }
    console.error('Create user error:', err);
    res.status(500).json({ error: 'Failed to create user' });
  }
});

router.put('/:id', requirePermission('users'), async (req, res) => {
  try {
    const { id } = req.params;
    const { name, email, phone, password, role, store_id, permissions, is_active } = req.body;

    const updates = [];
    const params = [];

    if (name !== undefined) {
      params.push(name.trim());
      updates.push(`name = $${params.length}`);
    }
    if (email !== undefined) {
      params.push(email.trim().toLowerCase());
      updates.push(`email = $${params.length}`);
    }
    if (phone !== undefined) {
      params.push(phone);
      updates.push(`phone = $${params.length}`);
    }
    if (password && password.length >= 6) {
      const hash = await bcrypt.hash(password, 10);
      params.push(hash);
      updates.push(`password_hash = $${params.length}`);
    }
    if (role !== undefined) {
      params.push(role);
      updates.push(`role = $${params.length}`);
    }
    if (store_id !== undefined) {
      params.push(store_id || null);
      updates.push(`store_id = $${params.length}`);
    }
    if (permissions !== undefined) {
      params.push(JSON.stringify(permissions));
      updates.push(`permissions = $${params.length}`);
    }
    if (is_active !== undefined) {
      params.push(Boolean(is_active));
      updates.push(`is_active = $${params.length}`);
    }

    if (!updates.length) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    params.push(id);
    const { rows } = await query(
      `UPDATE users SET ${updates.join(', ')}
       WHERE id = $${params.length}
       RETURNING id, name, email, phone, role, store_id, permissions, is_active, created_at`,
      params
    );

    if (!rows.length) {
      return res.status(404).json({ error: 'User not found' });
    }

    await logActivity(req, {
      module: 'users',
      action: 'UPDATE_USER',
      entityType: 'user',
      entityId: rows[0].id,
      storeId: rows[0].store_id,
      details: { name: rows[0].name, role: rows[0].role, is_active: rows[0].is_active },
    });

    res.json({ user: rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ error: 'Email already in use' });
    }
    console.error('Update user error:', err);
    res.status(500).json({ error: 'Failed to update user' });
  }
});

router.delete('/:id', requirePermission('users'), async (req, res) => {
  try {
    const { id } = req.params;
    if (parseInt(id, 10) === req.user.id) {
      return res.status(400).json({ error: 'You cannot delete your own account' });
    }

    const { rows } = await query('DELETE FROM users WHERE id = $1 RETURNING id, name, email', [id]);
    if (!rows.length) {
      return res.status(404).json({ error: 'User not found' });
    }

    await logActivity(req, {
      module: 'users',
      action: 'DELETE_USER',
      entityType: 'user',
      entityId: rows[0].id,
      details: { name: rows[0].name, email: rows[0].email },
    });

    res.json({ message: 'User deleted' });
  } catch (err) {
    console.error('Delete user error:', err);
    res.status(500).json({ error: 'Failed to delete user' });
  }
});

module.exports = router;
