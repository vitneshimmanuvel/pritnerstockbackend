const express = require('express');
const multer = require('multer');
const { query } = require('../config/db');
const { uploadBufferToCloudinary, deleteFromCloudinary } = require('../config/cloudinary');
const { authenticate, requirePermission, resolveReadStoreId, resolveWriteStoreId } = require('../middleware/auth');
const { logActivity } = require('../utils/activityLogger');
const { digitsToWords } = require('../utils/numberWords');

const router = express.Router();
router.use(authenticate);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 }, // 15MB max per document
});

// ===== DYNAMIC CUSTOMER DETAIL FIELD SETTINGS =====

router.get('/fields/list', async (req, res) => {
  try {
    const { rows } = await query(
      'SELECT * FROM client_field_definitions WHERE is_visible = TRUE ORDER BY sort_order ASC, id ASC'
    );
    res.json({ fields: rows });
  } catch (err) {
    console.error('List client fields error:', err);
    res.status(500).json({ error: 'Failed to load customer detail fields' });
  }
});

router.post('/fields', requirePermission('clients'), async (req, res) => {
  try {
    const { title, data_type = 'text', options = [], is_required = false } = req.body;
    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'Field title is required' });
    }

    const baseKey =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || `field_${Date.now()}`;
    const safeKey = `cf_${baseKey}_${String(Date.now()).slice(-4)}`;

    const cleanOptions = Array.isArray(options)
      ? options
      : typeof options === 'string' && options.trim()
        ? options.split(',').map((s) => s.trim()).filter(Boolean)
        : [];

    const { rows: maxOrd } = await query('SELECT COALESCE(MAX(sort_order), 0)::int AS m FROM client_field_definitions');

    const { rows } = await query(
      `INSERT INTO client_field_definitions (field_key, title, data_type, options, is_required, is_visible, sort_order)
       VALUES ($1,$2,$3,$4,$5,TRUE,$6)
       RETURNING *`,
      [safeKey, title.trim(), data_type, JSON.stringify(cleanOptions), Boolean(is_required), maxOrd[0].m + 1]
    );

    await logActivity(req, {
      module: 'clients',
      action: 'ADD_CLIENT_FIELD',
      entityType: 'client_field',
      entityId: rows[0].id,
      details: { title: rows[0].title, data_type: rows[0].data_type },
    });

    res.status(201).json({ field: rows[0] });
  } catch (err) {
    console.error('Create client field error:', err);
    res.status(500).json({ error: 'Failed to add customer detail field' });
  }
});

router.put('/fields/:fieldId', requirePermission('clients'), async (req, res) => {
  try {
    const { fieldId } = req.params;
    const { title, data_type, options, is_required, is_visible } = req.body;

    const cleanOptions =
      options === undefined
        ? null
        : Array.isArray(options)
          ? JSON.stringify(options)
          : typeof options === 'string'
            ? JSON.stringify(options.split(',').map((s) => s.trim()).filter(Boolean))
            : null;

    const { rows } = await query(
      `UPDATE client_field_definitions
       SET title = COALESCE($1, title),
           data_type = COALESCE($2, data_type),
           options = COALESCE($3::jsonb, options),
           is_required = COALESCE($4, is_required),
           is_visible = COALESCE($5, is_visible)
       WHERE id = $6
       RETURNING *`,
      [title ? title.trim() : null, data_type ?? null, cleanOptions, is_required ?? null, is_visible ?? null, fieldId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Field not found' });
    res.json({ field: rows[0] });
  } catch (err) {
    console.error('Update client field error:', err);
    res.status(500).json({ error: 'Failed to update customer field' });
  }
});

router.delete('/fields/:fieldId', requirePermission('clients'), async (req, res) => {
  try {
    const { fieldId } = req.params;
    const { rows: existing } = await query('SELECT * FROM client_field_definitions WHERE id = $1', [fieldId]);
    if (!existing.length) return res.status(404).json({ error: 'Field not found' });
    const field = existing[0];

    const { rows: cnt } = await query(
      `SELECT COUNT(*)::int AS c FROM clients WHERE COALESCE(TRIM(extra_details ->> $1), '') <> ''`,
      [field.field_key]
    );

    if (cnt[0].c > 0) {
      await query('UPDATE client_field_definitions SET is_visible = FALSE WHERE id = $1', [fieldId]);
      return res.json({ action: 'hidden', message: `Field "${field.title}" hidden (existing customer data preserved in DB).` });
    }

    await query('DELETE FROM client_field_definitions WHERE id = $1', [fieldId]);
    res.json({ action: 'deleted', message: `Field "${field.title}" deleted.` });
  } catch (err) {
    console.error('Delete client field error:', err);
    res.status(500).json({ error: 'Failed to delete customer field' });
  }
});

// Fast phone lookup for Sheet auto-fill!
router.get('/lookup', async (req, res) => {
  try {
    const rawPhone = String(req.query.phone || '').trim();
    const digits = rawPhone.replace(/\D/g, '');
    if (digits.length < 4) {
      return res.json({ client: null, matches: [] });
    }

    const { rows } = await query(
      `SELECT c.id, c.name, c.phone, c.alt_phone, c.aadhaar_number, c.pan_number, c.store_id,
              s.name AS store_name,
              (SELECT COUNT(*)::int FROM client_documents d WHERE d.client_id = c.id) AS doc_count,
              (SELECT COUNT(*)::int FROM sheet_entries se WHERE se.client_id = c.id) AS visit_count
       FROM clients c
       LEFT JOIN stores s ON s.id = c.store_id
       WHERE REGEXP_REPLACE(c.phone, '[^0-9]', '', 'g') = $1
          OR REGEXP_REPLACE(c.phone, '[^0-9]', '', 'g') LIKE $2
       ORDER BY (REGEXP_REPLACE(c.phone, '[^0-9]', '', 'g') = $1) DESC, c.updated_at DESC
       LIMIT 8`,
      [digits, `%${digits}%`]
    );

    const exact = rows.find((r) => String(r.phone || '').replace(/\D/g, '') === digits) || null;
    res.json({ client: exact, matches: rows });
  } catch (err) {
    console.error('Client lookup error:', err);
    res.status(500).json({ error: 'Failed to lookup client' });
  }
});

// List clients with store filtration and rich search
router.get('/', requirePermission('clients'), async (req, res) => {
  try {
    const storeId = resolveReadStoreId(req);
    const { search, has_docs } = req.query;
    const params = [];
    const conditions = [];

    if (storeId) {
      params.push(storeId);
      conditions.push(`c.store_id = $${params.length}`);
    }

    if (search && search.trim()) {
      params.push(`%${search.trim()}%`);
      conditions.push(
        `(c.name ILIKE $${params.length}
          OR c.phone ILIKE $${params.length}
          OR c.aadhaar_number ILIKE $${params.length}
          OR c.aadhaar_words ILIKE $${params.length}
          OR c.pan_number ILIKE $${params.length}
          OR c.ration_card ILIKE $${params.length}
          OR c.address ILIKE $${params.length})`
      );
    }

    if (has_docs === 'true') {
      conditions.push('EXISTS (SELECT 1 FROM client_documents d WHERE d.client_id = c.id)');
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await query(
      `SELECT c.*,
              s.name AS store_name,
              s.code AS store_code,
              (SELECT COUNT(*)::int FROM client_documents d WHERE d.client_id = c.id) AS doc_count,
              (SELECT COUNT(*)::int FROM sheet_entries se WHERE se.client_id = c.id) AS tx_count,
              (SELECT COALESCE(SUM(se.total_payable), 0)::numeric(14,2) FROM sheet_entries se WHERE se.client_id = c.id) AS total_spent
       FROM clients c
       LEFT JOIN stores s ON s.id = c.store_id
       ${where}
       ORDER BY c.updated_at DESC, c.id DESC
       LIMIT 300`,
      params
    );

    res.json({ clients: rows });
  } catch (err) {
    console.error('List clients error:', err);
    res.status(500).json({ error: 'Failed to load clients' });
  }
});

// Single client full details + Cloudinary documents + sheet transaction history
router.get('/:id', requirePermission('clients'), async (req, res) => {
  try {
    const { id } = req.params;
    const { rows } = await query(
      `SELECT c.*, s.name AS store_name, u.name AS created_by_name
       FROM clients c
       LEFT JOIN stores s ON s.id = c.store_id
       LEFT JOIN users u ON u.id = c.created_by
       WHERE c.id = $1`,
      [id]
    );

    if (!rows.length) {
      return res.status(404).json({ error: 'Client not found' });
    }

    const { rows: documents } = await query(
      `SELECT d.*, u.name AS uploaded_by_name
       FROM client_documents d
       LEFT JOIN users u ON u.id = d.uploaded_by
       WHERE d.client_id = $1
       ORDER BY d.created_at DESC`,
      [id]
    );

    const { rows: transactions } = await query(
      `SELECT se.id, se.entry_date, se.service_name, se.wallet_name, se.amount, se.service_charge,
              se.customer_tax, se.total_payable, se.status, se.payment_mode, s.name AS store_name
       FROM sheet_entries se
       LEFT JOIN stores s ON s.id = se.store_id
       WHERE se.client_id = $1
       ORDER BY se.entry_date DESC, se.id DESC
       LIMIT 50`,
      [id]
    );

    res.json({ client: rows[0], documents, transactions });
  } catch (err) {
    console.error('Get client error:', err);
    res.status(500).json({ error: 'Failed to load client profile' });
  }
});

// Create client
router.post('/', requirePermission('clients'), async (req, res) => {
  try {
    const {
      store_id,
      name,
      phone,
      alt_phone = '',
      email = '',
      address = '',
      aadhaar_number = '',
      aadhaar_words = '',
      pan_number = '',
      ration_card = '',
      dob = '',
      extra_details = {},
      notes = '',
    } = req.body;

    if (!name || !phone) {
      return res.status(400).json({ error: 'Client name and mobile number are required' });
    }

    const targetStoreId = resolveWriteStoreId(req, store_id);
    const computedWords = aadhaar_words && aadhaar_words.trim()
      ? aadhaar_words.trim()
      : digitsToWords(aadhaar_number);

    const { rows } = await query(
      `INSERT INTO clients
         (store_id, name, phone, alt_phone, email, address, aadhaar_number, aadhaar_words, pan_number, ration_card, dob, extra_details, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING *`,
      [
        targetStoreId,
        name.trim(),
        String(phone).trim(),
        alt_phone,
        email,
        address,
        aadhaar_number,
        computedWords,
        String(pan_number || '').toUpperCase(),
        ration_card,
        dob,
        JSON.stringify(extra_details || {}),
        notes,
        req.user.id,
      ]
    );

    await logActivity(req, {
      module: 'clients',
      action: 'CREATE_CLIENT',
      entityType: 'client',
      entityId: rows[0].id,
      storeId: targetStoreId,
      details: { name: rows[0].name, phone: rows[0].phone },
    });

    res.status(201).json({ client: rows[0] });
  } catch (err) {
    console.error('Create client error:', err);
    res.status(500).json({ error: 'Failed to create client' });
  }
});

// Update client
router.put('/:id', requirePermission('clients'), async (req, res) => {
  try {
    const { id } = req.params;
    const {
      store_id,
      name,
      phone,
      alt_phone,
      email,
      address,
      aadhaar_number,
      aadhaar_words,
      pan_number,
      ration_card,
      dob,
      extra_details,
      notes,
    } = req.body;

    let finalWords = aadhaar_words;
    if (aadhaar_number !== undefined && (aadhaar_words === undefined || aadhaar_words === '')) {
      finalWords = digitsToWords(aadhaar_number);
    }

    const { rows } = await query(
      `UPDATE clients
       SET store_id = COALESCE($1, store_id),
           name = COALESCE($2, name),
           phone = COALESCE($3, phone),
           alt_phone = COALESCE($4, alt_phone),
           email = COALESCE($5, email),
           address = COALESCE($6, address),
           aadhaar_number = COALESCE($7, aadhaar_number),
           aadhaar_words = COALESCE($8, aadhaar_words),
           pan_number = COALESCE($9, pan_number),
           ration_card = COALESCE($10, ration_card),
           dob = COALESCE($11, dob),
           extra_details = COALESCE($12, extra_details),
           notes = COALESCE($13, notes),
           updated_at = NOW()
       WHERE id = $14
       RETURNING *`,
      [
        store_id !== undefined ? (store_id || null) : null,
        name ? name.trim() : null,
        phone ? String(phone).trim() : null,
        alt_phone ?? null,
        email ?? null,
        address ?? null,
        aadhaar_number ?? null,
        finalWords ?? null,
        pan_number !== undefined ? String(pan_number).toUpperCase() : null,
        ration_card ?? null,
        dob ?? null,
        extra_details !== undefined ? JSON.stringify(extra_details) : null,
        notes ?? null,
        id,
      ]
    );

    if (!rows.length) {
      return res.status(404).json({ error: 'Client not found' });
    }

    // Keep linked Live Sheet entries synced whenever customer name or phone is corrected here
    if (name !== undefined || phone !== undefined) {
      await query(
        `UPDATE sheet_entries
         SET client_name = $1,
             client_phone = $2,
             updated_at = NOW()
         WHERE client_id = $3`,
        [rows[0].name, rows[0].phone, rows[0].id]
      );
    }

    await logActivity(req, {
      module: 'clients',
      action: 'UPDATE_CLIENT',
      entityType: 'client',
      entityId: rows[0].id,
      storeId: rows[0].store_id,
      details: { name: rows[0].name, phone: rows[0].phone },
    });

    res.json({ client: rows[0] });
  } catch (err) {
    console.error('Update client error:', err);
    res.status(500).json({ error: 'Failed to update client' });
  }
});

// Upload document asset to Cloudinary for a client
router.post('/:id/documents', requirePermission('clients'), upload.single('file'), async (req, res) => {
  try {
    const { id } = req.params;
    const { doc_type = 'Other', title } = req.body;

    if (!req.file) {
      return res.status(400).json({ error: 'Please select a file to upload' });
    }

    const { rows: clientRows } = await query('SELECT id, name, store_id FROM clients WHERE id = $1', [id]);
    if (!clientRows.length) {
      return res.status(404).json({ error: 'Client not found' });
    }
    const client = clientRows[0];

    const cloudRes = await uploadBufferToCloudinary(
      req.file.buffer,
      `sevadesk/clients/client_${client.id}`,
      req.file.originalname
    );

    const { rows } = await query(
      `INSERT INTO client_documents
         (client_id, store_id, doc_type, title, cloudinary_url, cloudinary_public_id, resource_type, file_format, file_size, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        client.id,
        client.store_id,
        doc_type,
        (title && title.trim()) || req.file.originalname,
        cloudRes.secure_url,
        cloudRes.public_id,
        cloudRes.resource_type || 'image',
        cloudRes.format || '',
        cloudRes.bytes || req.file.size || 0,
        req.user.id,
      ]
    );

    await logActivity(req, {
      module: 'clients',
      action: 'UPLOAD_DOCUMENT',
      entityType: 'client_document',
      entityId: rows[0].id,
      storeId: client.store_id,
      details: { client_name: client.name, doc_type, title: rows[0].title },
    });

    res.status(201).json({ document: rows[0] });
  } catch (err) {
    console.error('Upload client doc error:', err);
    res.status(500).json({ error: err.message || 'Failed to upload document to Cloudinary' });
  }
});

// Delete document from DB & Cloudinary
router.delete('/:id/documents/:docId', requirePermission('clients'), async (req, res) => {
  try {
    const { id, docId } = req.params;
    const { rows } = await query(
      'DELETE FROM client_documents WHERE id = $1 AND client_id = $2 RETURNING *',
      [docId, id]
    );
    if (!rows.length) {
      return res.status(404).json({ error: 'Document not found' });
    }

    const doc = rows[0];
    await deleteFromCloudinary(doc.cloudinary_public_id, doc.resource_type);

    await logActivity(req, {
      module: 'clients',
      action: 'DELETE_DOCUMENT',
      entityType: 'client_document',
      entityId: doc.id,
      storeId: doc.store_id,
      details: { doc_type: doc.doc_type, title: doc.title },
    });

    res.json({ message: 'Document deleted from vault and Cloudinary' });
  } catch (err) {
    console.error('Delete client doc error:', err);
    res.status(500).json({ error: 'Failed to delete document' });
  }
});

// Delete client (and cleanup Cloudinary docs)
router.delete('/:id', requirePermission('can_delete'), async (req, res) => {
  try {
    const { id } = req.params;
    const { rows: docs } = await query(
      'SELECT cloudinary_public_id, resource_type FROM client_documents WHERE client_id = $1',
      [id]
    );

    const { rows } = await query('DELETE FROM clients WHERE id = $1 RETURNING id, name, phone, store_id', [id]);
    if (!rows.length) {
      return res.status(404).json({ error: 'Client not found' });
    }

    for (const d of docs) {
      await deleteFromCloudinary(d.cloudinary_public_id, d.resource_type);
    }

    await logActivity(req, {
      module: 'clients',
      action: 'DELETE_CLIENT',
      entityType: 'client',
      entityId: rows[0].id,
      storeId: rows[0].store_id,
      details: { name: rows[0].name, phone: rows[0].phone },
    });

    res.json({ message: 'Client deleted' });
  } catch (err) {
    console.error('Delete client error:', err);
    res.status(500).json({ error: 'Failed to delete client' });
  }
});

module.exports = router;
