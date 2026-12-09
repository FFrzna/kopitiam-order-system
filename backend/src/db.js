const { Pool } = require('pg');
const { hashPassword } = require('./auth');

if (!process.env.DATABASE_URL || !process.env.DATABASE_URL.trim()) {
  console.error('FATAL: DATABASE_URL environment variable is missing.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

const SEED_MENU_ITEMS = [
  {
    name: 'Nasi Lemak Ayam Berempah',
    category: 'Mains',
    price: 12.9,
    stock: 15,
    is_available: true,
  },
  {
    name: 'Kaya Butter Toast Set',
    category: 'Breakfast',
    price: 6.5,
    stock: 20,
    is_available: true,
  },
  {
    name: 'Teh Tarik Kaw',
    category: 'Beverages',
    price: 3.8,
    stock: 30,
    is_available: true,
  },
  {
    name: 'Half-Boiled Eggs',
    category: 'Sides',
    price: 3.5,
    stock: 25,
    is_available: true,
  },
];

/**
 * Initialize database schema and seed initial kopitiam menu items if empty.
 */
async function initDatabase() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role VARCHAR(20) NOT NULL CHECK (role IN ('customer', 'vendor')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS menu_items (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        price NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
        stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
        is_available BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        customer_name TEXT NOT NULL,
        pickup_time VARCHAR(5) NOT NULL,
        items JSONB NOT NULL,
        total_amount NUMERIC(10, 2) NOT NULL CHECK (total_amount >= 0),
        status VARCHAR(20) NOT NULL DEFAULT 'PREPARING'
          CHECK (status IN ('PREPARING', 'READY', 'COMPLETED')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
    `);

    const userCountResult = await client.query('SELECT COUNT(*)::int AS count FROM users');
    if (userCountResult.rows[0].count === 0) {
      const demoCustomerPassword = process.env.DEMO_CUSTOMER_PASSWORD || 'customer123';
      const demoVendorPassword = process.env.DEMO_VENDOR_PASSWORD || 'vendor123';
      await client.query(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES ($1, $2, $3, 'customer'), ($4, $5, $6, 'vendor')`,
        [
          'Aiman Customer',
          'customer@kopitiam.my',
          hashPassword(demoCustomerPassword),
          'Kopitiam Kitchen',
          'vendor@kopitiam.my',
          hashPassword(demoVendorPassword),
        ]
      );
    }

    const countResult = await client.query('SELECT COUNT(*)::int AS count FROM menu_items');
    if (countResult.rows[0].count === 0) {
      for (const item of SEED_MENU_ITEMS) {
        await client.query(
          `INSERT INTO menu_items (name, category, price, stock, is_available)
           VALUES ($1, $2, $3, $4, $5)`,
          [item.name, item.category, item.price, item.stock, item.is_available]
        );
      }
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  pool,
  initDatabase,
  SEED_MENU_ITEMS,
};
