const bcrypt = require('bcryptjs');
const { pool } = require('../config/db');

const ALL_PERMISSIONS = {
  dashboard: true,
  sheet: true,
  manage_columns: true,
  services: true,
  wallets: true,
  clients: true,
  stock: true,
  stores: true,
  users: true,
  activity_logs: true,
  view_all_stores: true,
  can_delete: true,
};

const ROLE_PRESETS = {
  super_admin: { ...ALL_PERMISSIONS },
  admin: { ...ALL_PERMISSIONS },
  manager: {
    dashboard: true,
    sheet: true,
    manage_columns: true,
    services: true,
    wallets: true,
    clients: true,
    stock: true,
    stores: false,
    users: false,
    activity_logs: true,
    view_all_stores: false,
    can_delete: true,
  },
  worker: {
    dashboard: true,
    sheet: true,
    manage_columns: false,
    services: false,
    wallets: true,
    clients: true,
    stock: true,
    stores: false,
    users: false,
    activity_logs: false,
    view_all_stores: false,
    can_delete: false,
  },
};

const DEFAULT_SHEET_COLUMNS = [
  { column_key: 'service_name', label: 'Service', column_type: 'text', color: 'purple', show_total: false, is_visible: true, is_system: true, sort_order: 1, width: 165 },
  { column_key: 'client_phone', label: 'Client Mobile', column_type: 'text', color: 'blue', show_total: false, is_visible: true, is_system: true, sort_order: 2, width: 135 },
  { column_key: 'client_name', label: 'Client Name', column_type: 'text', color: 'blue', show_total: false, is_visible: true, is_system: true, sort_order: 3, width: 155 },
  { column_key: 'wallet_name', label: 'App / Bank Pool', column_type: 'text', color: 'cyan', show_total: false, is_visible: true, is_system: true, sort_order: 4, width: 160 },
  { column_key: 'amount', label: 'Transfer / Recharge Amt', column_type: 'currency', color: 'blue', show_total: true, is_visible: true, is_system: true, sort_order: 5, width: 145 },
  { column_key: 'service_charge', label: 'Shop Charge', column_type: 'currency', color: 'emerald', show_total: true, is_visible: true, is_system: true, sort_order: 6, width: 120 },
  { column_key: 'customer_tax', label: 'Customer Tax', column_type: 'currency', color: 'amber', show_total: true, is_visible: true, is_system: true, sort_order: 7, width: 120 },
  { column_key: 'internal_tax', label: 'Internal / App Tax', column_type: 'currency', color: 'rose', show_total: true, is_visible: true, is_system: true, sort_order: 8, width: 130 },
  { column_key: 'total_payable', label: 'Customer Total', column_type: 'currency', color: 'emerald', show_total: true, is_visible: true, is_system: true, sort_order: 9, width: 135 },
  { column_key: 'net_profit', label: 'Net Profit', column_type: 'currency', color: 'emerald', show_total: true, is_visible: true, is_system: true, sort_order: 10, width: 120 },
  { column_key: 'wallet_balance_after', label: 'App / Bank Balance Left', column_type: 'currency', color: 'cyan', show_total: false, is_visible: true, is_system: true, sort_order: 11, width: 155 },
  { column_key: 'sender_name', label: 'Sender Details', column_type: 'text', color: 'slate', show_total: false, is_visible: true, is_system: true, sort_order: 12, width: 150 },
  { column_key: 'receiver_name', label: 'Receiver Details', column_type: 'text', color: 'slate', show_total: false, is_visible: true, is_system: true, sort_order: 13, width: 165 },
  { column_key: 'entry_date', label: 'Date', column_type: 'date', color: 'slate', show_total: false, is_visible: true, is_system: true, sort_order: 14, width: 120 },
  { column_key: 'store_name', label: 'Store', column_type: 'text', color: 'slate', show_total: false, is_visible: true, is_system: true, sort_order: 15, width: 130 },
  { column_key: 'payment_mode', label: 'Paid Via', column_type: 'text', color: 'slate', show_total: false, is_visible: true, is_system: true, sort_order: 16, width: 105 },
  { column_key: 'status', label: 'Status', column_type: 'text', color: 'slate', show_total: false, is_visible: true, is_system: true, sort_order: 17, width: 110 },
  { column_key: 'notes', label: 'Notes', column_type: 'text', color: 'slate', show_total: false, is_visible: false, is_system: true, sort_order: 18, width: 160 },
];

const DEFAULT_ADMIN_RECHARGE_COLUMNS = [
  { column_key: 'row_date', label: 'Date', column_type: 'date', formula: '', color: 'slate', show_total: false, is_system: true, sort_order: 1, width: 125 },
  { column_key: 'app_name', label: 'App / Operator', column_type: 'text', formula: '', color: 'cyan', show_total: false, is_system: true, sort_order: 2, width: 155 },
  { column_key: 'opening_balance', label: 'Opening Bal', column_type: 'currency', formula: '', color: 'blue', show_total: true, is_system: true, sort_order: 3, width: 130 },
  { column_key: 'added_amount', label: 'Added / Refill', column_type: 'currency', formula: '', color: 'emerald', show_total: true, is_system: true, sort_order: 4, width: 130 },
  { column_key: 'used_amount', label: 'Used / Recharge', column_type: 'currency', formula: '', color: 'amber', show_total: true, is_system: true, sort_order: 5, width: 135 },
  { column_key: 'commission', label: 'Commission', column_type: 'currency', formula: '', color: 'purple', show_total: true, is_system: true, sort_order: 6, width: 120 },
  { column_key: 'closing_balance', label: 'Closing Bal', column_type: 'formula', formula: '[opening_balance] + [added_amount] - [used_amount]', color: 'cyan', show_total: true, is_system: true, sort_order: 7, width: 135 },
  { column_key: 'notes', label: 'Notes', column_type: 'text', formula: '', color: 'slate', show_total: false, is_system: true, sort_order: 8, width: 160 },
];

const DEFAULT_CLIENT_FIELDS = [
  { field_key: 'father_name', title: 'Father / Guardian Name', data_type: 'text', options: [], is_required: false, sort_order: 1 },
  { field_key: 'bank_account', title: 'Bank Account / IFSC', data_type: 'text', options: [], is_required: false, sort_order: 2 },
  { field_key: 'eb_service_no', title: 'EB / Consumer Number', data_type: 'number', options: [], is_required: false, sort_order: 3 },
  { field_key: 'community_category', title: 'Community / Category', data_type: 'select', options: ['General', 'BC', 'MBC', 'SC', 'ST', 'Other'], is_required: false, sort_order: 4 },
];

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS stores (
  id SERIAL PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  code VARCHAR(40) UNIQUE NOT NULL,
  address TEXT DEFAULT '',
  phone VARCHAR(30) DEFAULT '',
  email VARCHAR(120) DEFAULT '',
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  email VARCHAR(150) UNIQUE NOT NULL,
  phone VARCHAR(30) DEFAULT '',
  password_hash TEXT NOT NULL,
  role VARCHAR(40) NOT NULL DEFAULT 'worker',
  store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
  permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active BOOLEAN DEFAULT TRUE,
  last_login_at TIMESTAMPTZ,
  last_logout_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS last_logout_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS wallets (
  id SERIAL PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name VARCHAR(150) NOT NULL,
  provider VARCHAR(100) DEFAULT '',
  wallet_type VARCHAR(40) NOT NULL DEFAULT 'recharge',
  balance NUMERIC(14,2) NOT NULL DEFAULT 0,
  low_balance_alert NUMERIC(14,2) NOT NULL DEFAULT 2000,
  account_details TEXT DEFAULT '',
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stock_items (
  id SERIAL PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  sku VARCHAR(60) DEFAULT '',
  category VARCHAR(80) DEFAULT 'General',
  quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
  unit VARCHAR(40) DEFAULT 'pcs',
  min_threshold NUMERIC(12,2) NOT NULL DEFAULT 10,
  cost_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  sell_price NUMERIC(12,2) NOT NULL DEFAULT 0,
  image_url TEXT DEFAULT '',
  image_public_id TEXT DEFAULT '',
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS services (
  id SERIAL PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  category VARCHAR(80) DEFAULT 'General',
  description TEXT DEFAULT '',
  default_charge NUMERIC(12,2) NOT NULL DEFAULT 0,
  default_tax_percent NUMERIC(6,2) NOT NULL DEFAULT 0,
  default_internal_tax_percent NUMERIC(6,2) NOT NULL DEFAULT 0,
  default_wallet_id INTEGER REFERENCES wallets(id) ON DELETE SET NULL,
  linked_stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE SET NULL,
  linked_stock_qty NUMERIC(10,2) NOT NULL DEFAULT 0,
  custom_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS recharge_plans (
  id SERIAL PRIMARY KEY,
  wallet_id INTEGER REFERENCES wallets(id) ON DELETE CASCADE,
  operator VARCHAR(80) NOT NULL,
  plan_name VARCHAR(150) NOT NULL,
  amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  validity VARCHAR(80) DEFAULT '',
  data_benefit VARCHAR(120) DEFAULT '',
  customer_charge NUMERIC(12,2) NOT NULL DEFAULT 0,
  internal_fee NUMERIC(12,2) NOT NULL DEFAULT 0,
  description TEXT DEFAULT '',
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS clients (
  id SERIAL PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
  name VARCHAR(160) NOT NULL,
  phone VARCHAR(30) NOT NULL,
  alt_phone VARCHAR(30) DEFAULT '',
  email VARCHAR(150) DEFAULT '',
  address TEXT DEFAULT '',
  aadhaar_number VARCHAR(30) DEFAULT '',
  aadhaar_words TEXT DEFAULT '',
  pan_number VARCHAR(30) DEFAULT '',
  ration_card VARCHAR(50) DEFAULT '',
  dob VARCHAR(30) DEFAULT '',
  extra_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  notes TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS client_field_definitions (
  id SERIAL PRIMARY KEY,
  field_key VARCHAR(80) UNIQUE NOT NULL,
  title VARCHAR(140) NOT NULL,
  data_type VARCHAR(30) NOT NULL DEFAULT 'text',
  options JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_required BOOLEAN DEFAULT FALSE,
  is_visible BOOLEAN DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS client_documents (
  id SERIAL PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
  doc_type VARCHAR(80) NOT NULL DEFAULT 'Other',
  title VARCHAR(180) NOT NULL,
  cloudinary_url TEXT NOT NULL,
  cloudinary_public_id TEXT NOT NULL,
  resource_type VARCHAR(40) DEFAULT 'image',
  file_format VARCHAR(30) DEFAULT '',
  file_size INTEGER DEFAULT 0,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sheet_columns (
  id SERIAL PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  column_key VARCHAR(80) NOT NULL,
  label VARCHAR(120) NOT NULL,
  column_type VARCHAR(30) NOT NULL DEFAULT 'text',
  formula TEXT DEFAULT '',
  options JSONB NOT NULL DEFAULT '[]'::jsonb,
  color VARCHAR(30) DEFAULT 'slate',
  show_total BOOLEAN DEFAULT FALSE,
  is_visible BOOLEAN DEFAULT TRUE,
  is_system BOOLEAN DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 100,
  width INTEGER DEFAULT 140,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE sheet_columns ADD COLUMN IF NOT EXISTS store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE;

CREATE TABLE IF NOT EXISTS sheet_entries (
  id SERIAL PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  client_name VARCHAR(160) NOT NULL DEFAULT '',
  client_phone VARCHAR(30) NOT NULL DEFAULT '',
  service_id INTEGER REFERENCES services(id) ON DELETE SET NULL,
  service_name VARCHAR(160) DEFAULT '',
  wallet_id INTEGER REFERENCES wallets(id) ON DELETE SET NULL,
  wallet_name VARCHAR(150) DEFAULT '',
  recharge_plan_id INTEGER REFERENCES recharge_plans(id) ON DELETE SET NULL,
  sender_name VARCHAR(160) DEFAULT '',
  sender_phone VARCHAR(40) DEFAULT '',
  receiver_name VARCHAR(160) DEFAULT '',
  receiver_details TEXT DEFAULT '',
  amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  service_charge NUMERIC(14,2) NOT NULL DEFAULT 0,
  customer_tax NUMERIC(14,2) NOT NULL DEFAULT 0,
  internal_tax NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_payable NUMERIC(14,2) NOT NULL DEFAULT 0,
  net_profit NUMERIC(14,2) NOT NULL DEFAULT 0,
  wallet_deducted NUMERIC(14,2) NOT NULL DEFAULT 0,
  wallet_balance_after NUMERIC(14,2),
  stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE SET NULL,
  stock_qty_used NUMERIC(12,2) NOT NULL DEFAULT 0,
  payment_mode VARCHAR(40) DEFAULT 'Cash',
  status VARCHAR(30) DEFAULT 'Completed',
  custom_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  notes TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS wallet_ledger (
  id SERIAL PRIMARY KEY,
  wallet_id INTEGER NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  entry_type VARCHAR(40) NOT NULL,
  amount NUMERIC(14,2) NOT NULL,
  balance_before NUMERIC(14,2) NOT NULL,
  balance_after NUMERIC(14,2) NOT NULL,
  reference_sheet_id INTEGER REFERENCES sheet_entries(id) ON DELETE SET NULL,
  note TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id SERIAL PRIMARY KEY,
  stock_item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  movement_type VARCHAR(40) NOT NULL,
  quantity_change NUMERIC(12,2) NOT NULL,
  quantity_after NUMERIC(12,2) NOT NULL,
  reference_sheet_id INTEGER REFERENCES sheet_entries(id) ON DELETE SET NULL,
  note TEXT DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  user_name VARCHAR(150) DEFAULT 'System',
  store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
  store_name VARCHAR(150) DEFAULT '',
  module VARCHAR(60) NOT NULL,
  action VARCHAR(80) NOT NULL,
  entity_type VARCHAR(60) DEFAULT '',
  entity_id INTEGER,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address VARCHAR(80) DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS app_migrations (
  key VARCHAR(100) PRIMARY KEY,
  applied_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admin_recharge_columns (
  id SERIAL PRIMARY KEY,
  column_key VARCHAR(80) UNIQUE NOT NULL,
  label VARCHAR(120) NOT NULL,
  column_type VARCHAR(30) NOT NULL DEFAULT 'currency',
  formula TEXT DEFAULT '',
  color VARCHAR(30) DEFAULT 'cyan',
  show_total BOOLEAN DEFAULT TRUE,
  is_visible BOOLEAN DEFAULT TRUE,
  is_system BOOLEAN DEFAULT FALSE,
  sort_order INTEGER NOT NULL DEFAULT 100,
  width INTEGER DEFAULT 155,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE admin_recharge_columns ADD COLUMN IF NOT EXISTS is_visible BOOLEAN DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS admin_recharge_rows (
  id SERIAL PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
  row_date DATE NOT NULL DEFAULT CURRENT_DATE,
  app_name VARCHAR(150) DEFAULT '',
  opening_balance NUMERIC(14,2) NOT NULL DEFAULT 0,
  added_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  used_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  commission NUMERIC(14,2) NOT NULL DEFAULT 0,
  notes TEXT DEFAULT '',
  custom_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_clients_phone ON clients(phone);
CREATE INDEX IF NOT EXISTS idx_clients_store ON clients(store_id);
CREATE INDEX IF NOT EXISTS idx_sheet_store_date ON sheet_entries(store_id, entry_date DESC);
CREATE INDEX IF NOT EXISTS idx_sheet_client ON sheet_entries(client_id);
CREATE INDEX IF NOT EXISTS idx_wallets_store ON wallets(store_id);
CREATE INDEX IF NOT EXISTS idx_stock_store ON stock_items(store_id);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_recharge_store_date ON admin_recharge_rows(store_id, row_date DESC);
`;

async function seedStoreSheetColumns(client, storeId) {
  for (const col of DEFAULT_SHEET_COLUMNS) {
    await client.query(
      `INSERT INTO sheet_columns (store_id, column_key, label, column_type, color, show_total, is_visible, is_system, sort_order, width)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (store_id, column_key) DO NOTHING`,
      [storeId, col.column_key, col.label, col.column_type, col.color, col.show_total, col.is_visible, col.is_system, col.sort_order, col.width]
    );
  }
}

async function initDb() {
  const client = await pool.connect();
  try {
    await client.query(SCHEMA_SQL);

    // One-time migration: convert sheet_columns from global to per-store independent columns
    const { rows: perStoreMig } = await client.query(
      `SELECT key FROM app_migrations WHERE key = 'per_store_sheet_columns_v1'`
    );
    if (!perStoreMig.length) {
      await client.query(`ALTER TABLE sheet_columns DROP CONSTRAINT IF EXISTS sheet_columns_column_key_key`);
      const { rows: existingStores } = await client.query('SELECT id FROM stores ORDER BY id ASC');
      if (existingStores.length > 0) {
        const firstStoreId = existingStores[0].id;
        await client.query('UPDATE sheet_columns SET store_id = $1 WHERE store_id IS NULL', [firstStoreId]);
      } else {
        await client.query('DELETE FROM sheet_columns WHERE store_id IS NULL');
      }
      await client.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_sheet_columns_store_key ON sheet_columns(store_id, column_key)`
      );
      await client.query(
        `INSERT INTO app_migrations (key) VALUES ('per_store_sheet_columns_v1') ON CONFLICT DO NOTHING`
      );
    } else {
      await client.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_sheet_columns_store_key ON sheet_columns(store_id, column_key)`
      );
    }

    // Ensure every existing store has its own sheet columns
    const { rows: allStoresNow } = await client.query('SELECT id FROM stores ORDER BY id ASC');
    for (const st of allStoresNow) {
      const { rows: cnt } = await client.query('SELECT COUNT(*)::int AS c FROM sheet_columns WHERE store_id = $1', [st.id]);
      if (cnt[0].c === 0) {
        await seedStoreSheetColumns(client, st.id);
      }
    }

    // One-time migration: make Service the first column on already-initialized databases
    const { rows: migRows } = await client.query(
      `SELECT key FROM app_migrations WHERE key = 'service_first_col_v1'`
    );
    if (!migRows.length) {
      for (const col of DEFAULT_SHEET_COLUMNS) {
        await client.query(
          `UPDATE sheet_columns SET sort_order = $1 WHERE column_key = $2`,
          [col.sort_order, col.column_key]
        );
      }
      await client.query(`INSERT INTO app_migrations (key) VALUES ('service_first_col_v1') ON CONFLICT DO NOTHING`);
    }

    // Ensure default Admin Recharge Balance Sheet columns exist
    for (const col of DEFAULT_ADMIN_RECHARGE_COLUMNS) {
      await client.query(
        `INSERT INTO admin_recharge_columns (column_key, label, column_type, formula, color, show_total, is_system, sort_order, width)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (column_key) DO NOTHING`,
        [col.column_key, col.label, col.column_type, col.formula, col.color, col.show_total, col.is_system, col.sort_order, col.width]
      );
    }

    // Seed starter Customer Detail field settings only once if table is empty
    const { rows: cfCount } = await client.query('SELECT COUNT(*)::int AS c FROM client_field_definitions');
    if (cfCount[0].c === 0) {
      for (const f of DEFAULT_CLIENT_FIELDS) {
        await client.query(
          `INSERT INTO client_field_definitions (field_key, title, data_type, options, is_required, is_visible, sort_order)
           VALUES ($1,$2,$3,$4,$5,TRUE,$6)
           ON CONFLICT (field_key) DO NOTHING`,
          [f.field_key, f.title, f.data_type, JSON.stringify(f.options || []), f.is_required, f.sort_order]
        );
      }
    }

    // One-time migration: add realistic sample customer details into the test shop (or first store) if empty
    const { rows: demoCustMig } = await client.query(
      `SELECT key FROM app_migrations WHERE key = 'seed_test_shop_customers_v1'`
    );
    if (!demoCustMig.length) {
      const { rows: testStores } = await client.query(
        `SELECT id, name FROM stores ORDER BY (LOWER(name) LIKE '%test%' OR LOWER(code) LIKE '%test%') DESC, id DESC LIMIT 1`
      );
      if (testStores.length) {
        const targetStoreId = testStores[0].id;
        const { rows: existingCust } = await client.query(
          'SELECT COUNT(*)::int AS c FROM clients WHERE store_id = $1',
          [targetStoreId]
        );
        if (existingCust[0].c === 0) {
          const sampleCustomers = [
            {
              name: 'Karthik Subramanian',
              phone: '9840123456',
              dob: '1994-05-14',
              aadhaar_number: '4821 9034 7712',
              pan_number: 'BKSPK4821M',
              ration_card: '333012984512',
              address: '14 Gandhi Street, T Nagar',
              notes: 'Regular DMT & mobile recharge customer',
              extra_details: {
                father_name: 'Subramanian R',
                bank_account: 'SBI - 30984512091 / SBIN0001234',
                eb_service_no: '0412987654',
                community_category: 'BC',
                _custom_items: [{ title: 'Driving License', data_type: 'text', value: 'TN0920180045123' }],
              },
            },
            {
              name: 'Priya Lakshmi',
              phone: '9840654321',
              dob: '1997-08-22',
              aadhaar_number: '6190 4421 8830',
              pan_number: 'CPLPL6190R',
              ration_card: '333045671234',
              address: '22 Anna Salai, Main Market',
              notes: 'Applied for Income Certificate',
              extra_details: {
                father_name: 'Venkatesan S',
                bank_account: 'IOB - 14090100004512 / IOBA0001409',
                eb_service_no: '0412334455',
                community_category: 'MBC',
                _custom_items: [{ title: 'Voter ID', data_type: 'text', value: 'TNX4512890' }],
              },
            },
            {
              name: 'Ramesh Kumar',
              phone: '9789011223',
              dob: '1989-11-03',
              aadhaar_number: '7345 1129 6640',
              pan_number: 'ADKPR7345K',
              ration_card: '333078912345',
              address: '8 Temple Road, West Extension',
              notes: 'Monthly Airtel 859 plan & money transfer',
              extra_details: {
                father_name: 'Murugan K',
                bank_account: 'HDFC - 50100234891234 / HDFC0000412',
                eb_service_no: '0412778899',
                community_category: 'General',
                _custom_items: [],
              },
            },
            {
              name: 'Anitha Devi',
              phone: '9444223344',
              dob: '1992-03-19',
              aadhaar_number: '5512 8890 3214',
              pan_number: 'BGFPA5512N',
              ration_card: '333099887766',
              address: '45 Bharathi Nagar, Phase 2',
              notes: 'PVC Aadhaar card & lamination',
              extra_details: {
                father_name: 'Selvam P',
                bank_account: 'Canara - 1290101045912 / CNRB0001290',
                eb_service_no: '0412556677',
                community_category: 'SC',
                _custom_items: [{ title: 'Smart Card Family Head', data_type: 'text', value: 'Selvam P' }],
              },
            },
            {
              name: 'Suresh Babu',
              phone: '9003112299',
              dob: '1986-07-30',
              aadhaar_number: '8901 2345 6789',
              pan_number: 'DPRPS8901F',
              ration_card: '333011223344',
              address: '71 Station Road, Near Bus Stand',
              notes: 'Frequent bank transfer & bill payment',
              extra_details: {
                father_name: 'Rajan V',
                bank_account: 'Indian Bank - 6490123456 / IDIB000M012',
                eb_service_no: '0412990011',
                community_category: 'BC',
                _custom_items: [],
              },
            },
          ];

          for (const c of sampleCustomers) {
            await client.query(
              `INSERT INTO clients (store_id, name, phone, dob, aadhaar_number, pan_number, ration_card, address, notes, extra_details)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
              [
                targetStoreId,
                c.name,
                c.phone,
                c.dob,
                c.aadhaar_number,
                c.pan_number,
                c.ration_card,
                c.address,
                c.notes,
                JSON.stringify(c.extra_details),
              ]
            );
          }
        }
        await client.query(`INSERT INTO app_migrations (key) VALUES ('seed_test_shop_customers_v1') ON CONFLICT DO NOTHING`);
      }
    }

    // Seed starter store, admin, wallets, plans, services & stock only on fresh DB
    const { rows: userCountRows } = await client.query('SELECT COUNT(*)::int AS cnt FROM users');
    if (userCountRows[0].cnt === 0) {
      const { rows: storeRows } = await client.query(
        `INSERT INTO stores (name, code, address, phone, email)
         VALUES ('Main e-Seva Branch', 'MAIN-01', 'Main Market Road, City Center', '9876543210', 'main@sevadesk.local')
         RETURNING id`
      );
      const mainStoreId = storeRows[0].id;
      await seedStoreSheetColumns(client, mainStoreId);

      const adminHash = await bcrypt.hash('admin123', 10);
      await client.query(
        `INSERT INTO users (name, email, phone, password_hash, role, store_id, permissions)
         VALUES ($1, $2, $3, $4, 'super_admin', $5, $6)`,
        ['Company Admin', 'admin@sevadesk.com', '9876543210', adminHash, mainStoreId, JSON.stringify(ALL_PERMISSIONS)]
      );

      // Starter wallets
      const { rows: walletRows } = await client.query(
        `INSERT INTO wallets (store_id, name, provider, wallet_type, balance, low_balance_alert, account_details)
         VALUES
           ($1, 'Airtel Mitra Recharge', 'Airtel', 'recharge', 25000, 3000, 'Airtel LAPU / Mitra Wallet'),
           ($1, 'Jio POS Recharge', 'Jio', 'recharge', 20000, 3000, 'Jio POS Plus Wallet'),
           ($1, 'Bank Transfer Pool (DMT)', 'SBI / DMT', 'bank_transfer', 150000, 15000, 'Domestic Money Transfer Settlement A/C'),
           ($1, 'Shop Cash Counter', 'Cash', 'cash', 40000, 5000, 'Daily Physical Cash Drawer')
         RETURNING id, name`,
        [mainStoreId]
      );

      const airtelWallet = walletRows.find((w) => w.name.includes('Airtel'));
      const jioWallet = walletRows.find((w) => w.name.includes('Jio'));
      const bankWallet = walletRows.find((w) => w.name.includes('Bank'));

      // Starter recharge plans
      if (airtelWallet && jioWallet) {
        await client.query(
          `INSERT INTO recharge_plans (wallet_id, operator, plan_name, amount, validity, data_benefit, customer_charge, internal_fee, description)
           VALUES
             ($1, 'Airtel', 'Airtel 299 Unlimited', 299, '28 Days', '1GB/Day + Unlimited Calls', 5, 1.5, 'Popular monthly plan'),
             ($1, 'Airtel', 'Airtel 349 5G Unlimited', 349, '28 Days', '1.5GB/Day + 5G Unlimited', 5, 1.8, '5G monthly pack'),
             ($1, 'Airtel', 'Airtel 859 Long Validity', 859, '84 Days', '2GB/Day + Unlimited Calls', 10, 3.0, 'Quarterly value pack'),
             ($2, 'Jio', 'Jio 299 True 5G', 299, '28 Days', '1.5GB/Day + Unlimited Calls', 5, 1.5, 'Monthly 5G plan'),
             ($2, 'Jio', 'Jio 666 Value Pack', 666, '84 Days', '1.5GB/Day + Unlimited Calls', 10, 2.5, '84 days popular pack')`,
          [airtelWallet.id, jioWallet.id]
        );
      }

      // Starter stock items
      const { rows: stockRows } = await client.query(
        `INSERT INTO stock_items (store_id, name, sku, category, quantity, unit, min_threshold, cost_price, sell_price)
         VALUES
           ($1, 'A4 Printing Paper', 'STK-A4', 'Stationery', 500, 'sheets', 100, 0.80, 5.00),
           ($1, 'Lamination Pouch (A4)', 'STK-LAM', 'Lamination', 120, 'pcs', 25, 4.00, 30.00),
           ($1, 'PVC Smart Card Blank', 'STK-PVC', 'Cards', 80, 'pcs', 20, 12.00, 60.00),
           ($1, 'Photo Glossy Paper 4x6', 'STK-PHO', 'Printing', 150, 'sheets', 30, 3.00, 20.00)
         RETURNING id, name`,
        [mainStoreId]
      );

      const pvcStock = stockRows.find((s) => s.name.includes('PVC'));
      const lamStock = stockRows.find((s) => s.name.includes('Lamination'));

      // Starter dynamic services
      await client.query(
        `INSERT INTO services (name, category, description, default_charge, default_tax_percent, default_internal_tax_percent, default_wallet_id, linked_stock_item_id, linked_stock_qty, custom_fields)
         VALUES
           ('Money Transfer (DMT)', 'Money Transfer', 'Domestic money transfer to any bank account or UPI', 25, 0, 0.65, $1, NULL, 0, $5::jsonb),
           ('Mobile Recharge', 'Recharge', 'Prepaid / Postpaid mobile & DTH recharge', 5, 0, 0.5, $2, NULL, 0, $6::jsonb),
           ('e-Seva / Aadhaar Smart Card', 'e-Seva', 'Aadhaar PVC card print & e-Seva document processing', 60, 0, 0, NULL, $3, 1, $7::jsonb),
           ('Document Print & Lamination', 'Printing', 'Color printout with thermal lamination', 40, 0, 0, NULL, $4, 1, $8::jsonb)`,
        [
          bankWallet ? bankWallet.id : null,
          airtelWallet ? airtelWallet.id : null,
          pvcStock ? pvcStock.id : null,
          lamStock ? lamStock.id : null,
          JSON.stringify([
            { key: 'bank_name', label: 'Receiver Bank Name', type: 'text', required: false },
            { key: 'account_ifsc', label: 'Account No / IFSC', type: 'text', required: false },
            { key: 'utr_ref', label: 'UTR / Ref Number', type: 'text', required: false },
          ]),
          JSON.stringify([
            { key: 'recharge_number', label: 'Recharge Mobile / DTH No', type: 'phone', required: false },
            { key: 'operator', label: 'Operator', type: 'select', options: ['Airtel', 'Jio', 'Vi', 'BSNL', 'Sun Direct', 'Tata Play'], required: false },
          ]),
          JSON.stringify([
            { key: 'application_no', label: 'e-Seva Application No', type: 'text', required: false },
            { key: 'certificate_type', label: 'Certificate / Service Type', type: 'select', options: ['Aadhaar PVC', 'Income Certificate', 'Community Certificate', 'Nativity Certificate', 'PAN Card', 'Ration Card'], required: false },
          ]),
          JSON.stringify([
            { key: 'pages', label: 'No. of Pages', type: 'number', required: false },
            { key: 'print_type', label: 'Print Type', type: 'select', options: ['Color', 'Black & White', 'Photo Print'], required: false },
          ]),
        ]
      );

      console.log('Seeded initial store, super admin (admin@sevadesk.com / admin123), wallets, plans, services & stock.');
    }
  } finally {
    client.release();
  }
}

module.exports = {
  initDb,
  seedStoreSheetColumns,
  ALL_PERMISSIONS,
  ROLE_PRESETS,
};
