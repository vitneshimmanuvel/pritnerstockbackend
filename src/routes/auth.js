const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { query } = require('../config/db');
const { JWT_SECRET, authenticate } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLogger');

const router = express.Router();

router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const { rows } = await query(
      `SELECT u.*, s.name AS store_name, s.code AS store_code
       FROM users u
       LEFT JOIN stores s ON s.id = u.store_id
       WHERE LOWER(u.email) = LOWER($1)`,
      [String(email).trim()]
    );

    if (!rows.length) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const user = rows[0];
    if (!user.is_active) {
      return res.status(403).json({ error: 'Account is disabled. Contact your administrator.' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    await query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);

    const token = jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });

    const safeUser = {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      store_id: user.store_id,
      store_name: user.store_name,
      store_code: user.store_code,
      permissions: user.permissions,
    };

    req.user = safeUser;
    await logActivity(req, {
      module: 'auth',
      action: 'LOGIN',
      entityType: 'user',
      entityId: user.id,
      storeId: user.store_id,
      storeName: user.store_name,
      details: { email: user.email, role: user.role },
    });

    res.json({ token, user: safeUser });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Failed to sign in' });
  }
});

router.get('/me', authenticate, async (req, res) => {
  res.json({ user: req.user });
});

router.post('/logout', authenticate, async (req, res) => {
  try {
    await query('UPDATE users SET last_logout_at = NOW() WHERE id = $1', [req.user.id]);
    await logActivity(req, {
      module: 'auth',
      action: 'LOGOUT',
      entityType: 'user',
      entityId: req.user.id,
      storeId: req.user.store_id,
      storeName: req.user.store_name,
      details: { email: req.user.email, logout_time: new Date().toISOString() },
    });
    res.json({ message: 'Logged out' });
  } catch (err) {
    console.error('Logout error:', err);
    res.status(500).json({ error: 'Logout failed' });
  }
});

router.post('/change-password', authenticate, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword || newPassword.length < 6) {
      return res.status(400).json({ error: 'Current password and new password (min 6 chars) are required' });
    }

    const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    const valid = await bcrypt.compare(currentPassword, rows[0].password_hash);
    if (!valid) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }

    const hash = await bcrypt.hash(newPassword, 10);
    await query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, req.user.id]);

    await logActivity(req, {
      module: 'auth',
      action: 'CHANGE_PASSWORD',
      entityType: 'user',
      entityId: req.user.id,
    });

    res.json({ message: 'Password updated successfully' });
  } catch (err) {
    console.error('Change password error:', err);
    res.status(500).json({ error: 'Failed to update password' });
  }
});

module.exports = router;
