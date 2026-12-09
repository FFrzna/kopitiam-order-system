const express = require('express');
const cors = require('cors');
const { validateOrderInput, calculateOrderTotal, getNextOrderStatus } = require('./logic');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('./auth');

function formatMenuItem(row) {
  return {
    ...row,
    price: Number(row.price),
  };
}

function formatOrder(row) {
  return {
    ...row,
    total_amount: Number(row.total_amount),
  };
}

function formatUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    created_at: row.created_at,
  };
}

function parsePositiveId(rawId) {
  const id = Number(rawId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function attachUser(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    req.user = null;
    return next();
  }

  const [scheme, token] = authHeader.split(' ');
  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ error: 'Invalid Authorization header format.' });
  }

  const decoded = verifyToken(token);
  if (!decoded) {
    return res.status(401).json({ error: 'Invalid or expired auth token.' });
  }

  req.user = decoded;
  return next();
}

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  return next();
}

/**
 * Create the Express application with an injected PostgreSQL pool.
 * @param {import('pg').Pool} [customPool]
 */
function createApp(customPool) {
  const pool = customPool || require('./db').pool;
  const app = express();

  app.use(cors());
  app.use(express.json());
  app.use(attachUser);

  app.post('/api/auth/register', async (req, res) => {
    const { name, email, password, role } = req.body || {};
    const normalizedRole = role || 'customer';

    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Name is required.' });
    }
    if (typeof email !== 'string' || !email.includes('@')) {
      return res.status(400).json({ error: 'A valid email address is required.' });
    }
    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (normalizedRole !== 'customer' && normalizedRole !== 'vendor') {
      return res.status(400).json({ error: 'Role must be customer or vendor.' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    try {
      const existing = await pool.query('SELECT id FROM users WHERE email = $1', [normalizedEmail]);
      if (existing.rows.length > 0) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }

      const passwordHash = hashPassword(password);
      const created = await pool.query(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, email, role, created_at`,
        [name.trim(), normalizedEmail, passwordHash, normalizedRole]
      );

      const user = formatUser(created.rows[0]);
      const token = signToken(user);
      return res.status(201).json({ token, user });
    } catch (error) {
      console.error('POST /api/auth/register failed:', error);
      return res.status(500).json({ error: 'Failed to register user.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const { email, password, role } = req.body || {};

    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    try {
      const result = await pool.query('SELECT * FROM users WHERE email = $1', [normalizedEmail]);
      if (result.rows.length === 0) {
        return res.status(401).json({ error: 'Invalid email or password.' });
      }

      const userRow = result.rows[0];
      if (!verifyPassword(password, userRow.password_hash)) {
        return res.status(401).json({ error: 'Invalid email or password.' });
      }

      if (role && userRow.role !== role) {
        return res.status(403).json({
          error: `This account is registered as ${userRow.role}, not ${role}.`,
        });
      }

      const user = formatUser(userRow);
      const token = signToken(user);
      return res.status(200).json({ token, user });
    } catch (error) {
      console.error('POST /api/auth/login failed:', error);
      return res.status(500).json({ error: 'Failed to log in.' });
    }
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    return res.status(200).json({ user: req.user });
  });

  app.get('/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      return res.status(200).json({ status: 'ok', database: 'connected' });
    } catch {
      return res.status(503).json({ status: 'error', database: 'disconnected' });
    }
  });

  app.get('/api/menu', async (_req, res) => {
    try {
      const { rows } = await pool.query(
        'SELECT id, name, category, price, stock, is_available, created_at FROM menu_items ORDER BY id ASC'
      );
      return res.status(200).json(rows.map(formatMenuItem));
    } catch (error) {
      console.error('GET /api/menu failed:', error);
      return res.status(500).json({ error: 'Failed to load menu items.' });
    }
  });

  app.patch('/api/menu/:id/availability', async (req, res) => {
    if (req.user && req.user.role !== 'vendor') {
      return res.status(403).json({ error: 'Only vendors can update menu availability.' });
    }
    const id = parsePositiveId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'Invalid menu item ID.' });
    }

    const { is_available: rawSnakeAvailable, isAvailable: rawCamelAvailable, stock } = req.body || {};
    const requestedAvailable = rawSnakeAvailable !== undefined ? rawSnakeAvailable : rawCamelAvailable;

    if (requestedAvailable !== undefined && typeof requestedAvailable !== 'boolean') {
      return res.status(400).json({ error: 'is_available must be a boolean.' });
    }

    if (stock !== undefined && (!Number.isInteger(stock) || stock < 0)) {
      return res.status(400).json({ error: 'stock must be a non-negative integer.' });
    }

    try {
      const existing = await pool.query('SELECT * FROM menu_items WHERE id = $1', [id]);
      if (existing.rows.length === 0) {
        return res.status(404).json({ error: 'Menu item not found.' });
      }

      const current = existing.rows[0];
      const nextStock = stock !== undefined ? stock : current.stock;

      let nextAvailable;
      if (requestedAvailable !== undefined) {
        if (requestedAvailable && nextStock === 0) {
          return res.status(409).json({ error: 'Cannot mark item available while stock is 0.' });
        }
        nextAvailable = requestedAvailable;
      } else if (stock !== undefined) {
        nextAvailable = nextStock > 0;
      } else {
        if (!current.is_available && current.stock === 0) {
          return res.status(409).json({ error: 'Cannot mark item available while stock is 0.' });
        }
        nextAvailable = !current.is_available;
      }

      const updated = await pool.query(
        'UPDATE menu_items SET stock = $1, is_available = $2 WHERE id = $3 RETURNING *',
        [nextStock, nextAvailable, id]
      );

      return res.status(200).json(formatMenuItem(updated.rows[0]));
    } catch (error) {
      console.error('PATCH /api/menu/:id/availability failed:', error);
      return res.status(500).json({ error: 'Failed to update menu item availability.' });
    }
  });

  app.post('/api/orders', async (req, res) => {
    const { customerName, pickupTime, items } = req.body || {};
    const resolvedCustomerName =
      typeof customerName === 'string' && customerName.trim()
        ? customerName.trim()
        : req.user?.name || '';

    if (!resolvedCustomerName) {
      return res.status(400).json({ error: 'customerName is required.' });
    }

    const validation = validateOrderInput({ items, pickupTime });
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error });
    }

    // Merge duplicate menu item IDs and lock rows in deterministic ascending ID order.
    const quantityByItemId = new Map();
    for (const item of items) {
      const itemId = item.menuItemId ?? item.menu_item_id ?? item.id;
      const combined = (quantityByItemId.get(itemId) || 0) + item.quantity;
      if (combined > 50) {
        return res.status(400).json({ error: 'Combined quantity per item cannot exceed 50.' });
      }
      quantityByItemId.set(itemId, combined);
    }

    const sortedRequests = Array.from(quantityByItemId.entries())
      .sort(([idA], [idB]) => idA - idB)
      .map(([menuItemId, quantity]) => ({ menuItemId, quantity }));

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const lineItems = [];
      for (const reqItem of sortedRequests) {
        const result = await client.query('SELECT * FROM menu_items WHERE id = $1 FOR UPDATE', [
          reqItem.menuItemId,
        ]);

        if (result.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: `Menu item ${reqItem.menuItemId} not found.` });
        }

        const menuItem = result.rows[0];
        if (!menuItem.is_available || menuItem.stock < reqItem.quantity) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            error: `Insufficient stock or unavailable item: ${menuItem.name} (available: ${menuItem.stock}, requested: ${reqItem.quantity}).`,
          });
        }

        const newStock = menuItem.stock - reqItem.quantity;
        const newAvailable = newStock > 0 ? menuItem.is_available : false;

        await client.query('UPDATE menu_items SET stock = $1, is_available = $2 WHERE id = $3', [
          newStock,
          newAvailable,
          menuItem.id,
        ]);

        const unitPrice = Number(menuItem.price);
        lineItems.push({
          menu_item_id: menuItem.id,
          name: menuItem.name,
          unit_price: unitPrice,
          quantity: reqItem.quantity,
          subtotal: calculateOrderTotal([{ price: unitPrice, quantity: reqItem.quantity }]),
        });
      }

      const totalAmount = calculateOrderTotal(lineItems);
      const orderResult = await client.query(
        `INSERT INTO orders (user_id, customer_name, pickup_time, items, total_amount, status)
         VALUES ($1, $2, $3, $4, $5, 'PREPARING')
         RETURNING *`,
        [
          req.user ? req.user.id : null,
          resolvedCustomerName,
          pickupTime,
          JSON.stringify(lineItems),
          totalAmount,
        ]
      );

      await client.query('COMMIT');
      return res.status(201).json(formatOrder(orderResult.rows[0]));
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('POST /api/orders failed:', error);
      return res.status(500).json({ error: 'Failed to place order.' });
    } finally {
      client.release();
    }
  });

  app.get('/api/orders/my', requireAuth, async (req, res) => {
    try {
      const { rows } = await pool.query(
        `SELECT id, user_id, customer_name, pickup_time, items, total_amount, status, created_at
         FROM orders
         WHERE user_id = $1
         ORDER BY created_at DESC, id DESC`,
        [req.user.id]
      );
      return res.status(200).json(rows.map(formatOrder));
    } catch (error) {
      console.error('GET /api/orders/my failed:', error);
      return res.status(500).json({ error: 'Failed to fetch your orders.' });
    }
  });

  app.get('/api/orders', async (req, res) => {
    try {
      const isCustomer = req.user && req.user.role === 'customer';
      const query = isCustomer
        ? `SELECT id, user_id, customer_name, pickup_time, items, total_amount, status, created_at
           FROM orders WHERE user_id = $1 ORDER BY created_at DESC, id DESC`
        : `SELECT id, user_id, customer_name, pickup_time, items, total_amount, status, created_at
           FROM orders ORDER BY created_at DESC, id DESC`;
      const params = isCustomer ? [req.user.id] : [];
      const { rows } = await pool.query(query, params);
      return res.status(200).json(rows.map(formatOrder));
    } catch (error) {
      console.error('GET /api/orders failed:', error);
      return res.status(500).json({ error: 'Failed to fetch orders.' });
    }
  });

  app.patch('/api/orders/:id/status', async (req, res) => {
    if (req.user && req.user.role !== 'vendor') {
      return res.status(403).json({ error: 'Only vendors can update order status.' });
    }
    const id = parsePositiveId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'Invalid order ID.' });
    }

    try {
      const existing = await pool.query('SELECT * FROM orders WHERE id = $1', [id]);
      if (existing.rows.length === 0) {
        return res.status(404).json({ error: 'Order not found.' });
      }

      const current = existing.rows[0];
      const nextStatus = getNextOrderStatus(current.status);

      if (!nextStatus) {
        return res.status(409).json({ error: 'Order is already COMPLETED.' });
      }

      if (req.body && req.body.status !== undefined && req.body.status !== nextStatus) {
        return res.status(400).json({
          error: `Invalid status transition from ${current.status} to ${req.body.status}. Expected ${nextStatus}.`,
        });
      }

      const updated = await pool.query('UPDATE orders SET status = $1 WHERE id = $2 RETURNING *', [
        nextStatus,
        id,
      ]);

      return res.status(200).json(formatOrder(updated.rows[0]));
    } catch (error) {
      console.error('PATCH /api/orders/:id/status failed:', error);
      return res.status(500).json({ error: 'Failed to update order status.' });
    }
  });

  return app;
}

module.exports = { createApp };
