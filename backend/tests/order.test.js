const { spawnSync } = require('child_process');
const path = require('path');
const request = require('supertest');
const { createApp } = require('../src/app');
const { validateOrderInput, calculateOrderTotal, getNextOrderStatus } = require('../src/logic');

describe('Domain Logic (src/logic.js)', () => {
  describe('calculateOrderTotal', () => {
    it('calculates exact total for multiple Malaysian kopitiam items without float drift', () => {
      const total = calculateOrderTotal([
        { price: 12.9, quantity: 2 },
        { price: 3.8, quantity: 3 },
        { price: 6.5, quantity: 1 },
      ]);
      expect(total).toBe(43.7);
    });

    it('supports unit_price field and returns 0 for empty line items', () => {
      expect(calculateOrderTotal([])).toBe(0);
      expect(calculateOrderTotal([{ unit_price: 3.5, quantity: 2 }])).toBe(7);
    });
  });

  describe('validateOrderInput', () => {
    it('accepts valid items and HH:MM pickup time', () => {
      const result = validateOrderInput({
        items: [{ menuItemId: 1, quantity: 2 }],
        pickupTime: '09:30',
      });
      expect(result).toEqual({ valid: true });
    });

    it('rejects empty or missing items array (zero-item order)', () => {
      expect(validateOrderInput({ items: [], pickupTime: '09:30' }).valid).toBe(false);
      expect(validateOrderInput({ items: null, pickupTime: '09:30' }).valid).toBe(false);
      expect(validateOrderInput({ pickupTime: '09:30' }).valid).toBe(false);
    });

    it('rejects malformed pickup times', () => {
      const invalidTimes = ['25:00', '9:30', '12:60', '0830', 'noon', '', null, undefined];
      for (const pickupTime of invalidTimes) {
        const result = validateOrderInput({
          items: [{ menuItemId: 1, quantity: 1 }],
          pickupTime,
        });
        expect(result.valid).toBe(false);
      }
    });

    it('rejects quantities outside integer 1-50 range', () => {
      for (const quantity of [0, -1, 51, 1.5, '2']) {
        const result = validateOrderInput({
          items: [{ menuItemId: 1, quantity }],
          pickupTime: '14:15',
        });
        expect(result.valid).toBe(false);
      }
    });
  });

  describe('getNextOrderStatus', () => {
    it('enforces PREPARING -> READY -> COMPLETED transitions', () => {
      expect(getNextOrderStatus('PREPARING')).toBe('READY');
      expect(getNextOrderStatus('READY')).toBe('COMPLETED');
      expect(getNextOrderStatus('COMPLETED')).toBeNull();
    });
  });
});

describe('Fail-Fast Database Config (src/db.js)', () => {
  it('exits with code 1 and logs FATAL error if DATABASE_URL is missing', () => {
    const dbPath = path.resolve(__dirname, '../src/db.js');
    const env = { ...process.env };
    delete env.DATABASE_URL;

    const proc = spawnSync(process.execPath, [dbPath], {
      env,
      encoding: 'utf8',
    });

    expect(proc.status).toBe(1);
    expect(proc.stderr).toContain('FATAL: DATABASE_URL environment variable is missing.');
  });
});

describe('Orders & Health API (src/app.js)', () => {
  function createMockPool(menuRows = [], orderRows = [], userRows = []) {
    const queryCalls = [];
    const client = {
      query: jest.fn(async (sql, params = []) => {
        queryCalls.push({ sql, params });
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
          return { rows: [] };
        }
        if (sql.includes('FROM menu_items WHERE id = $1 FOR UPDATE')) {
          const item = menuRows.find((r) => r.id === params[0]);
          return { rows: item ? [{ ...item }] : [] };
        }
        if (sql.startsWith('UPDATE menu_items SET stock = $1, is_available = $2')) {
          const item = menuRows.find((r) => r.id === params[2]);
          if (item) {
            item.stock = params[0];
            item.is_available = params[1];
          }
          return { rows: item ? [item] : [] };
        }
        if (sql.startsWith('INSERT INTO orders')) {
          const newOrder = {
            id: orderRows.length + 1,
            user_id: params[0],
            customer_name: params[1],
            pickup_time: params[2],
            items: JSON.parse(params[3]),
            total_amount: String(params[4]),
            status: 'PREPARING',
            created_at: new Date().toISOString(),
          };
          orderRows.unshift(newOrder);
          return { rows: [newOrder] };
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    };

    const pool = {
      query: jest.fn(async (sql, params = []) => {
        if (sql === 'SELECT 1') {
          return { rows: [{ '?column?': 1 }] };
        }
        if (sql === 'SELECT id FROM users WHERE email = $1') {
          const found = userRows.find((u) => u.email === params[0]);
          return { rows: found ? [{ id: found.id }] : [] };
        }
        if (sql === 'SELECT * FROM users WHERE email = $1') {
          const found = userRows.find((u) => u.email === params[0]);
          return { rows: found ? [{ ...found }] : [] };
        }
        if (sql.startsWith('INSERT INTO users')) {
          const newUser = {
            id: userRows.length + 1,
            name: params[0],
            email: params[1],
            password_hash: params[2],
            role: params[3],
            created_at: new Date().toISOString(),
          };
          userRows.push(newUser);
          return { rows: [newUser] };
        }
        if (sql.includes('FROM orders') && sql.includes('WHERE user_id = $1')) {
          return { rows: orderRows.filter((o) => o.user_id === params[0]).map((o) => ({ ...o })) };
        }
        if (sql.startsWith('SELECT * FROM orders WHERE id = $1')) {
          const found = orderRows.find((o) => o.id === params[0]);
          return { rows: found ? [{ ...found }] : [] };
        }
        if (sql.startsWith('UPDATE orders SET status = $1 WHERE id = $2')) {
          const found = orderRows.find((o) => o.id === params[1]);
          if (found) {
            found.status = params[0];
          }
          return { rows: found ? [found] : [] };
        }
        return { rows: [] };
      }),
      connect: jest.fn(async () => client),
      _client: client,
      _queryCalls: queryCalls,
    };

    return pool;
  }

  it('GET /health returns 200 when connected and 503 when disconnected', async () => {
    const okPool = createMockPool();
    const okApp = createApp(okPool);
    const okRes = await request(okApp).get('/health');
    expect(okRes.status).toBe(200);
    expect(okRes.body).toEqual({ status: 'ok', database: 'connected' });

    const badPool = createMockPool();
    badPool.query.mockRejectedValueOnce(new Error('Connection refused'));
    const badApp = createApp(badPool);
    const badRes = await request(badApp).get('/health');
    expect(badRes.status).toBe(503);
    expect(badRes.body).toEqual({ status: 'error', database: 'disconnected' });
  });

  it('POST /api/orders rejects zero-item orders and malformed pickup times with 400', async () => {
    const pool = createMockPool();
    const app = createApp(pool);

    const zeroRes = await request(app).post('/api/orders').send({
      customerName: 'Aiman',
      pickupTime: '08:30',
      items: [],
    });
    expect(zeroRes.status).toBe(400);

    const timeRes = await request(app).post('/api/orders').send({
      customerName: 'Aiman',
      pickupTime: '99:99',
      items: [{ menuItemId: 1, quantity: 1 }],
    });
    expect(timeRes.status).toBe(400);
  });

  it('POST /api/orders returns 409 Conflict for sold-out or insufficient stock and rolls back', async () => {
    const pool = createMockPool([
      { id: 1, name: 'Nasi Lemak Ayam Berempah', price: '12.90', stock: 0, is_available: false },
      { id: 2, name: 'Teh Tarik Kaw', price: '3.80', stock: 2, is_available: true },
    ]);
    const app = createApp(pool);

    const soldOutRes = await request(app).post('/api/orders').send({
      customerName: 'Siti',
      pickupTime: '10:15',
      items: [{ menuItemId: 1, quantity: 1 }],
    });
    expect(soldOutRes.status).toBe(409);
    expect(pool._queryCalls.some((c) => c.sql === 'ROLLBACK')).toBe(true);

    const insufficientRes = await request(app).post('/api/orders').send({
      customerName: 'Siti',
      pickupTime: '10:15',
      items: [{ menuItemId: 2, quantity: 5 }],
    });
    expect(insufficientRes.status).toBe(409);
  });

  it('POST /api/orders locks row, decrements stock, marks sold out at 0, and returns 201', async () => {
    const menuRows = [
      { id: 1, name: 'Kaya Butter Toast Set', price: '6.50', stock: 2, is_available: true },
    ];
    const pool = createMockPool(menuRows);
    const app = createApp(pool);

    const res = await request(app).post('/api/orders').send({
      customerName: 'Mei Ling',
      pickupTime: '08:45',
      items: [{ menuItemId: 1, quantity: 2 }],
    });

    expect(res.status).toBe(201);
    expect(res.body.total_amount).toBe(13);
    expect(res.body.status).toBe('PREPARING');
    expect(menuRows[0].stock).toBe(0);
    expect(menuRows[0].is_available).toBe(false);
    expect(pool._queryCalls.some((c) => c.sql.includes('FOR UPDATE'))).toBe(true);
    expect(pool._queryCalls.some((c) => c.sql === 'COMMIT')).toBe(true);
  });

  it('PATCH /api/orders/:id/status advances status through PREPARING -> READY -> COMPLETED', async () => {
    const orders = [
      { id: 1, customer_name: 'Ali', pickup_time: '09:00', items: [], total_amount: '6.50', status: 'PREPARING' },
    ];
    const pool = createMockPool([], orders);
    const app = createApp(pool);

    const res1 = await request(app).patch('/api/orders/1/status').send({});
    expect(res1.status).toBe(200);
    expect(res1.body.status).toBe('READY');

    const res2 = await request(app).patch('/api/orders/1/status').send({ status: 'COMPLETED' });
    expect(res2.status).toBe(200);
    expect(res2.body.status).toBe('COMPLETED');

    const res3 = await request(app).patch('/api/orders/1/status').send({});
    expect(res3.status).toBe(409);
  });

  it('supports customer & vendor login, customer order tracking via GET /api/orders/my, and role enforcement', async () => {
    const menuRows = [
      { id: 1, name: 'Teh Tarik Kaw', price: '3.80', stock: 10, is_available: true },
    ];
    const orderRows = [];
    const userRows = [];
    const pool = createMockPool(menuRows, orderRows, userRows);
    const app = createApp(pool);

    // 1. Register customer and vendor
    const custReg = await request(app).post('/api/auth/register').send({
      name: 'Farah',
      email: 'farah@kopitiam.my',
      password: 'password123',
      role: 'customer',
    });
    expect(custReg.status).toBe(201);
    expect(custReg.body.user.role).toBe('customer');
    const custToken = custReg.body.token;

    const vendorReg = await request(app).post('/api/auth/register').send({
      name: 'Chef Lim',
      email: 'chef@kopitiam.my',
      password: 'password123',
      role: 'vendor',
    });
    expect(vendorReg.status).toBe(201);
    expect(vendorReg.body.user.role).toBe('vendor');
    const vendorToken = vendorReg.body.token;

    // 2. Customer cannot log into vendor portal
    const wrongRoleRes = await request(app).post('/api/auth/login').send({
      email: 'farah@kopitiam.my',
      password: 'password123',
      role: 'vendor',
    });
    expect(wrongRoleRes.status).toBe(403);

    // 3. Customer places an order with Bearer token
    const orderRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        pickupTime: '10:30',
        items: [{ menuItemId: 1, quantity: 2 }],
      });
    expect(orderRes.status).toBe(201);
    expect(orderRes.body.user_id).toBe(custReg.body.user.id);

    // 4. Customer cannot advance order status (403)
    const forbiddenRes = await request(app)
      .patch(`/api/orders/${orderRes.body.id}/status`)
      .set('Authorization', `Bearer ${custToken}`)
      .send({ status: 'READY' });
    expect(forbiddenRes.status).toBe(403);

    // 5. Vendor advances order status to READY
    const advanceRes = await request(app)
      .patch(`/api/orders/${orderRes.body.id}/status`)
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({ status: 'READY' });
    expect(advanceRes.status).toBe(200);
    expect(advanceRes.body.status).toBe('READY');

    // 6. Customer sees updated READY status on GET /api/orders/my
    const myOrdersRes = await request(app)
      .get('/api/orders/my')
      .set('Authorization', `Bearer ${custToken}`);
    expect(myOrdersRes.status).toBe(200);
    expect(myOrdersRes.body).toHaveLength(1);
    expect(myOrdersRes.body[0].status).toBe('READY');
  });
});
