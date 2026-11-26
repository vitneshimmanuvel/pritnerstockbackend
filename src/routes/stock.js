const express = require('express');
const multer = require('multer');
const { query, withTransaction } = require('../config/db');
const { uploadBufferToCloudinary, deleteFromCloudinary } = require('../config/cloudinary');
const { authenticate, requirePermission, resolveReadStoreId, resolveWriteStoreId } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLogger');

const router = express.Router();
router.use(authenticate);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

// List stock items + automatic stock showcase summary
router.get('/', async (req, res) => {
  try {
    const storeId = resolveReadStoreId(req);
    const { search, category, low_only } = req.query;
    const params = [];
    const conditions = ['si.is_active = TRUE'];

    if (storeId) {
      params.push(storeId);
      conditions.push(`si.store_id = $${params.length}`);
    }
    if (category && category !== 'all') {
      params.push(category);
      conditions.push(`si.category = $${params.length}`);
    }
    if (low_only === 'true') {
      conditions.push('si.quantity <= si.min_threshold');
    }
    if (search && search.trim()) {
      params.push(`%${search.trim()}%`);
      conditions.push(`(si.name ILIKE $${params.length} OR si.sku ILIKE $${params.length} OR si.category ILIKE $${params.length})`);
    }

    const { rows } = await query(
      `SELECT si.*,
              s.name AS store_name,
              s.code AS store_code,
              CASE
                WHEN si.quantity <= 0 THEN 'out_of_stock'
                WHEN si.quantity <= si.min_threshold THEN 'low_stock'
                ELSE 'in_stock'
              END AS stock_status
       FROM stock_items si
       JOIN stores s ON s.id = si.store_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY (si.quantity <= si.min_threshold) DESC, si.store_id ASC, si.name ASC`,
      params
    );

    const summary = rows.reduce(
      (acc, item) => {
        const qty = Number(item.quantity) || 0;
        const cost = Number(item.cost_price) || 0;
        const sell = Number(item.sell_price) || 0;
        acc.total_items += 1;
        acc.total_units += qty;
        acc.total_cost_value += qty * cost;
        acc.total_sell_value += qty * sell;
        if (item.stock_status === 'out_of_stock') acc.out_of_stock_count += 1;
        else if (item.stock_status === 'low_stock') acc.low_stock_count += 1;
        else acc.in_stock_count += 1;
        return acc;
      },
      {
        total_items: 0,
        total_units: 0,
        total_cost_value: 0,
        total_sell_value: 0,
        low_stock_count: 0,
        out_of_stock_count: 0,
        in_stock_count: 0,
      }
    );

    res.json({ items: rows, summary });
  } catch (err) {
    console.error('List stock error:', err);
    res.status(500).json({ error: 'Failed to load stock items' });
  }
});

// Create stock item (supports optional Cloudinary image upload)
router.post('/', requirePermission('stock'), upload.single('image'), async (req, res) => {
  try {
    const {
      store_id,
      name,
      sku = '',
      category = 'General',
      quantity = 0,
      unit = 'pcs',
      min_threshold = 10,
      cost_price = 0,
      sell_price = 0,
    } = req.body;

    const targetStoreId = resolveWriteStoreId(req, store_id);
    if (!targetStoreId) {
      return res.status(400).json({ error: 'Store is required' });
    }
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Item name is required' });
    }

    let imageUrl = '';
    let imagePublicId = '';
    if (req.file) {
      const uploaded = await uploadBufferToCloudinary(req.file.buffer, 'sevadesk/stock', req.file.originalname);
      imageUrl = uploaded.secure_url;
      imagePublicId = uploaded.public_id;
    }

    const initialQty = Number(quantity) || 0;

    const item = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO stock_items
           (store_id, name, sku, category, quantity, unit, min_threshold, cost_price, sell_price, image_url, image_public_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING *`,
        [
          targetStoreId,
          name.trim(),
          sku.trim(),
          category,
          initialQty,
          unit,
          Number(min_threshold) || 0,
          Number(cost_price) || 0,
          Number(sell_price) || 0,
          imageUrl,
          imagePublicId,
        ]
      );

      const created = rows[0];
      if (initialQty !== 0) {
        await client.query(
          `INSERT INTO stock_movements (stock_item_id, store_id, movement_type, quantity_change, quantity_after, note, created_by)
           VALUES ($1,$2,'restock',$3,$3,'Opening stock',$4)`,
          [created.id, targetStoreId, initialQty, req.user.id]
        );
      }
      return created;
    });

    await logActivity(req, {
      module: 'stock',
      action: 'CREATE_STOCK_ITEM',
      entityType: 'stock_item',
      entityId: item.id,
      storeId: targetStoreId,
      details: { name: item.name, quantity: item.quantity, unit: item.unit },
    });

    res.status(201).json({ item });
  } catch (err) {
    console.error('Create stock item error:', err);
    res.status(500).json({ error: 'Failed to create stock item' });
  }
});

// Update stock item metadata
router.put('/:id', requirePermission('stock'), upload.single('image'), async (req, res) => {
  try {
    const { id } = req.params;
    const { name, sku, category, unit, min_threshold, cost_price, sell_price, is_active } = req.body;

    const { rows: existingRows } = await query('SELECT * FROM stock_items WHERE id = $1', [id]);
    if (!existingRows.length) {
      return res.status(404).json({ error: 'Stock item not found' });
    }

    let imageUrl = existingRows[0].image_url;
    let imagePublicId = existingRows[0].image_public_id;
    if (req.file) {
      if (imagePublicId) {
        await deleteFromCloudinary(imagePublicId, 'image');
      }
      const uploaded = await uploadBufferToCloudinary(req.file.buffer, 'sevadesk/stock', req.file.originalname);
      imageUrl = uploaded.secure_url;
      imagePublicId = uploaded.public_id;
    }

    const { rows } = await query(
      `UPDATE stock_items
       SET name = COALESCE($1, name),
           sku = COALESCE($2, sku),
           category = COALESCE($3, category),
           unit = COALESCE($4, unit),
           min_threshold = COALESCE($5, min_threshold),
           cost_price = COALESCE($6, cost_price),
           sell_price = COALESCE($7, sell_price),
           image_url = $8,
           image_public_id = $9,
           is_active = COALESCE($10, is_active),
           updated_at = NOW()
       WHERE id = $11
       RETURNING *`,
      [
        name ? name.trim() : null,
        sku ?? null,
        category ?? null,
        unit ?? null,
        min_threshold !== undefined ? Number(min_threshold) : null,
        cost_price !== undefined ? Number(cost_price) : null,
        sell_price !== undefined ? Number(sell_price) : null,
        imageUrl,
        imagePublicId,
        is_active ?? null,
        id,
      ]
    );

    await logActivity(req, {
      module: 'stock',
      action: 'UPDATE_STOCK_ITEM',
      entityType: 'stock_item',
      entityId: rows[0].id,
      storeId: rows[0].store_id,
      details: { name: rows[0].name },
    });

    res.json({ item: rows[0] });
  } catch (err) {
    console.error('Update stock item error:', err);
    res.status(500).json({ error: 'Failed to update stock item' });
  }
});

// Restock / Deduct / Adjust stock quantity
router.post('/:id/adjust', requirePermission('stock'), async (req, res) => {
  try {
    const { id } = req.params;
    const { quantity, movement_type = 'restock', note = '' } = req.body;
    const qtyNum = Number(quantity);

    if (!Number.isFinite(qtyNum) || qtyNum === 0) {
      return res.status(400).json({ error: 'A non-zero quantity is required' });
    }

    const signedChange =
      movement_type === 'manual_out' ? -Math.abs(qtyNum) : movement_type === 'restock' ? Math.abs(qtyNum) : qtyNum;

    const result = await withTransaction(async (client) => {
      const { rows } = await client.query('SELECT * FROM stock_items WHERE id = $1 FOR UPDATE', [id]);
      if (!rows.length) {
        throw Object.assign(new Error('Stock item not found'), { status: 404 });
      }
      const item = rows[0];
      const after = Math.round((Number(item.quantity) + signedChange) * 100) / 100;

      const { rows: updated } = await client.query(
        'UPDATE stock_items SET quantity = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
        [after, id]
      );

      await client.query(
        `INSERT INTO stock_movements (stock_item_id, store_id, movement_type, quantity_change, quantity_after, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [item.id, item.store_id, movement_type, signedChange, after, note || movement_type, req.user.id]
      );

      return updated[0];
    });

    await logActivity(req, {
      module: 'stock',
      action: signedChange > 0 ? 'RESTOCK' : 'STOCK_DEDUCT',
      entityType: 'stock_item',
      entityId: result.id,
      storeId: result.store_id,
      details: { name: result.name, change: signedChange, quantity_after: result.quantity, note },
    });

    res.json({ item: result });
  } catch (err) {
    console.error('Adjust stock error:', err);
    res.status(err.status || 500).json({ error: err.message || 'Failed to adjust stock' });
  }
});

// Stock movements log
router.get('/movements/list', async (req, res) => {
  try {
    const storeId = resolveReadStoreId(req);
    const { stock_item_id, limit = 100 } = req.query;
    const params = [];
    const conditions = [];

    if (storeId) {
      params.push(storeId);
      conditions.push(`sm.store_id = $${params.length}`);
    }
    if (stock_item_id && stock_item_id !== 'all') {
      params.push(parseInt(stock_item_id, 10));
      conditions.push(`sm.stock_item_id = $${params.length}`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(Math.min(parseInt(limit, 10) || 100, 300));

    const { rows } = await query(
      `SELECT sm.*, si.name AS item_name, si.unit, s.name AS store_name, u.name AS created_by_name
       FROM stock_movements sm
       JOIN stock_items si ON si.id = sm.stock_item_id
       JOIN stores s ON s.id = sm.store_id
       LEFT JOIN users u ON u.id = sm.created_by
       ${where}
       ORDER BY sm.created_at DESC
       LIMIT $${params.length}`,
      params
    );

    res.json({ movements: rows });
  } catch (err) {
    console.error('Stock movements error:', err);
    res.status(500).json({ error: 'Failed to load stock movements' });
  }
});

router.delete('/:id', requirePermission('stock'), async (req, res) => {
  try {
    const { id } = req.params;
    const { rows } = await query('DELETE FROM stock_items WHERE id = $1 RETURNING *', [id]);
    if (!rows.length) {
      return res.status(404).json({ error: 'Stock item not found' });
    }
    if (rows[0].image_public_id) {
      await deleteFromCloudinary(rows[0].image_public_id, 'image');
    }

    await logActivity(req, {
      module: 'stock',
      action: 'DELETE_STOCK_ITEM',
      entityType: 'stock_item',
      entityId: rows[0].id,
      storeId: rows[0].store_id,
      details: { name: rows[0].name },
    });

    res.json({ message: 'Stock item deleted' });
  } catch (err) {
    console.error('Delete stock item error:', err);
    res.status(500).json({ error: 'Failed to delete stock item' });
  }
});

module.exports = router;
