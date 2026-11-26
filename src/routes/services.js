const express = require('express');
const { query } = require('../config/db');
const { authenticate, requirePermission } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLogger');

const router = express.Router();
router.use(authenticate);

// All authenticated users can read active services (so Sheet can call them!)
router.get('/', async (req, res) => {
  try {
    const { include_inactive, category, search } = req.query;
    const params = [];
    const conditions = [];

    if (include_inactive !== 'true') {
      conditions.push('sv.is_active = TRUE');
    }
    if (category && category !== 'all') {
      params.push(category);
      conditions.push(`sv.category = $${params.length}`);
    }
    if (search) {
      params.push(`%${search.trim()}%`);
      conditions.push(`(sv.name ILIKE $${params.length} OR sv.category ILIKE $${params.length} OR sv.description ILIKE $${params.length})`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await query(
      `SELECT sv.*,
              w.name AS default_wallet_name,
              st.name AS linked_stock_name,
              st.unit AS linked_stock_unit
       FROM services sv
       LEFT JOIN wallets w ON w.id = sv.default_wallet_id
       LEFT JOIN stock_items st ON st.id = sv.linked_stock_item_id
       ${where}
       ORDER BY sv.id ASC`,
      params
    );

    res.json({ services: rows });
  } catch (err) {
    console.error('List services error:', err);
    res.status(500).json({ error: 'Failed to load services' });
  }
});

router.post('/', requirePermission('services'), async (req, res) => {
  try {
    const {
      name,
      category = 'General',
      description = '',
      default_charge = 0,
      default_tax_percent = 0,
      default_internal_tax_percent = 0,
      default_wallet_id = null,
      linked_stock_item_id = null,
      linked_stock_qty = 0,
      custom_fields = [],
    } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Service name is required' });
    }

    const sanitizedFields = Array.isArray(custom_fields)
      ? custom_fields
          .filter((f) => f && f.label)
          .map((f, idx) => ({
            key:
              f.key ||
              f.label
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '_')
                .replace(/^_|_$/g, '') ||
              `field_${idx + 1}`,
            label: String(f.label).trim(),
            type: f.type || 'text',
            required: Boolean(f.required),
            options: Array.isArray(f.options)
              ? f.options
              : typeof f.options === 'string' && f.options.trim()
                ? f.options.split(',').map((o) => o.trim()).filter(Boolean)
                : [],
          }))
      : [];

    const { rows } = await query(
      `INSERT INTO services
         (name, category, description, default_charge, default_tax_percent, default_internal_tax_percent, default_wallet_id, linked_stock_item_id, linked_stock_qty, custom_fields)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        name.trim(),
        category,
        description,
        Number(default_charge) || 0,
        Number(default_tax_percent) || 0,
        Number(default_internal_tax_percent) || 0,
        default_wallet_id || null,
        linked_stock_item_id || null,
        Number(linked_stock_qty) || 0,
        JSON.stringify(sanitizedFields),
      ]
    );

    await logActivity(req, {
      module: 'services',
      action: 'CREATE_SERVICE',
      entityType: 'service',
      entityId: rows[0].id,
      details: { name: rows[0].name, category: rows[0].category, custom_fields_count: sanitizedFields.length },
    });

    res.status(201).json({ service: rows[0] });
  } catch (err) {
    console.error('Create service error:', err);
    res.status(500).json({ error: 'Failed to create service' });
  }
});

router.put('/:id', requirePermission('services'), async (req, res) => {
  try {
    const { id } = req.params;
    const {
      name,
      category,
      description,
      default_charge,
      default_tax_percent,
      default_internal_tax_percent,
      default_wallet_id,
      linked_stock_item_id,
      linked_stock_qty,
      custom_fields,
      is_active,
    } = req.body;

    const sanitizedFields = Array.isArray(custom_fields)
      ? custom_fields
          .filter((f) => f && f.label)
          .map((f, idx) => ({
            key:
              f.key ||
              f.label
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '_')
                .replace(/^_|_$/g, '') ||
              `field_${idx + 1}`,
            label: String(f.label).trim(),
            type: f.type || 'text',
            required: Boolean(f.required),
            options: Array.isArray(f.options)
              ? f.options
              : typeof f.options === 'string' && f.options.trim()
                ? f.options.split(',').map((o) => o.trim()).filter(Boolean)
                : [],
          }))
      : undefined;

    const { rows } = await query(
      `UPDATE services
       SET name = COALESCE($1, name),
           category = COALESCE($2, category),
           description = COALESCE($3, description),
           default_charge = COALESCE($4, default_charge),
           default_tax_percent = COALESCE($5, default_tax_percent),
           default_internal_tax_percent = COALESCE($6, default_internal_tax_percent),
           default_wallet_id = $7,
           linked_stock_item_id = $8,
           linked_stock_qty = COALESCE($9, linked_stock_qty),
           custom_fields = COALESCE($10, custom_fields),
           is_active = COALESCE($11, is_active),
           updated_at = NOW()
       WHERE id = $12
       RETURNING *`,
      [
        name ? name.trim() : null,
        category ?? null,
        description ?? null,
        default_charge !== undefined ? Number(default_charge) : null,
        default_tax_percent !== undefined ? Number(default_tax_percent) : null,
        default_internal_tax_percent !== undefined ? Number(default_internal_tax_percent) : null,
        default_wallet_id !== undefined ? (default_wallet_id || null) : null,
        linked_stock_item_id !== undefined ? (linked_stock_item_id || null) : null,
        linked_stock_qty !== undefined ? Number(linked_stock_qty) : null,
        sanitizedFields !== undefined ? JSON.stringify(sanitizedFields) : null,
        is_active ?? null,
        id,
      ]
    );

    if (!rows.length) {
      return res.status(404).json({ error: 'Service not found' });
    }

    await logActivity(req, {
      module: 'services',
      action: 'UPDATE_SERVICE',
      entityType: 'service',
      entityId: rows[0].id,
      details: { name: rows[0].name, is_active: rows[0].is_active },
    });

    res.json({ service: rows[0] });
  } catch (err) {
    console.error('Update service error:', err);
    res.status(500).json({ error: 'Failed to update service' });
  }
});

router.delete('/:id', requirePermission('services'), async (req, res) => {
  try {
    const { id } = req.params;
    const { rows } = await query('DELETE FROM services WHERE id = $1 RETURNING id, name', [id]);
    if (!rows.length) {
      return res.status(404).json({ error: 'Service not found' });
    }

    await logActivity(req, {
      module: 'services',
      action: 'DELETE_SERVICE',
      entityType: 'service',
      entityId: rows[0].id,
      details: { name: rows[0].name },
    });

    res.json({ message: 'Service deleted' });
  } catch (err) {
    console.error('Delete service error:', err);
    res.status(500).json({ error: 'Failed to delete service' });
  }
});

module.exports = router;
