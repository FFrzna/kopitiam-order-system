<<<<<<< HEAD
# Kopitiam Quick-Order

A production-ready full-stack DevOps application for a Malaysian kopitiam pickup ordering system, featuring atomic PostgreSQL row-level stock locking (`SELECT ... FOR UPDATE`), an Expo React Native mobile/web client, multi-stage Docker containerization, and a 3-stage GitHub Actions CI/CD pipeline.

---

## Architecture Overview

```text
+-----------------------+        HTTP/JSON         +---------------------------+        TCP 5432        +----------------------+
|  Expo Mobile / Web    |  --------------------->  |  Express API (Node 20)    |  ------------------->  |  PostgreSQL 16       |
|  mobile/App.js        |  EXPO_PUBLIC_API_URL     |  backend/src/app.js       |  kopitiam_net bridge   |  db (pgdata volume)  |
|  Customer & Operator  |                          |  FOR UPDATE Locking       |                        |  menu_items & orders |
+-----------------------+                          +---------------------------+                        +----------------------+
```

### Repository Layout

```text
.
├── .github/workflows/ci-cd.yml   # 3-stage CI/CD pipeline (Test -> Compose E2E -> GHCR + Expo)
├── backend/
│   ├── src/
│   │   ├── db.js                 # Fail-fast env check, schema DDL & kopitiam menu seeding
│   │   ├── logic.js              # Pure domain validation & MYR cent-accurate calculations
│   │   ├── app.js                # Express routes & atomic PostgreSQL transaction locking
│   │   └── server.js             # Entrypoint, DB initialization & graceful shutdown
│   ├── tests/order.test.js       # Jest + Supertest unit & API test suite
│   ├── Dockerfile                # Multi-stage node:20-alpine build with non-root appuser
│   ├── .dockerignore
│   ├── eslint.config.js
│   └── package.json
├── mobile/
│   ├── App.js                    # Customer View & Operator View UI
│   ├── app.json
│   └── package.json
├── .env.example                  # Documented environment variable template
├── .gitignore                    # Excludes .env, node_modules, dist, build artifacts
├── docker-compose.yml            # PostgreSQL 16 + Backend service on isolated bridge network
└── README.md
```

---

## API Reference

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/health` | Executes `SELECT 1` against Postgres (`200 ok` or `503 error`) |
| `POST` | `/api/auth/register` | Registers a `customer` or `vendor` account and returns a Bearer token |
| `POST` | `/api/auth/login` | Authenticates `customer` or `vendor` credentials and returns a Bearer token |
| `GET` | `/api/auth/me` | Returns the authenticated user profile |
| `GET` | `/api/menu` | Lists all kopitiam menu items sorted by `id` |
| `PATCH` | `/api/menu/:id/availability` | Vendor-only (when authenticated) stock/availability toggle |
| `POST` | `/api/orders` | Atomically locks menu rows (`FOR UPDATE`), decrements stock, creates order (`201`), or rejects with `409 Conflict` |
| `GET` | `/api/orders/my` | Returns live order statuses for the authenticated customer |
| `GET` | `/api/orders` | Lists orders (filtered to customer's own orders for customer tokens; all orders for vendors) |
| `PATCH` | `/api/orders/:id/status` | Vendor-only (when authenticated) transition along `PREPARING` → `READY` → `COMPLETED` |

### Seeded Menu Items
1. **Nasi Lemak Ayam Berempah** (`Mains`, RM 12.90)
2. **Kaya Butter Toast Set** (`Breakfast`, RM 6.50)
3. **Teh Tarik Kaw** (`Beverages`, RM 3.80)
4. **Half-Boiled Eggs** (`Sides`, RM 3.50)

---

## Environment Setup (`.env`)

Copy the example environment file and replace placeholder credentials before running locally or via Docker Compose:

```bash
cp .env.example .env
```

| Variable | Required | Description |
| --- | --- | --- |
| `POSTGRES_USER` | Yes | PostgreSQL username (enforced by `docker-compose.yml`) |
| `POSTGRES_PASSWORD` | Yes | PostgreSQL password (enforced by `docker-compose.yml`) |
| `POSTGRES_DB` | Yes | PostgreSQL database name (enforced by `docker-compose.yml`) |
| `PORT` | No | Host port mapped to backend port `3000` (defaults to `3000`) |
| `DATABASE_URL` | Yes (local) | Postgres connection string used by `backend/src/db.js` (fails fast if missing) |
| `EXPO_PUBLIC_API_URL` | No | Backend base URL for Expo client (defaults to `http://localhost:3000`) |

> **Secrets Hygiene:** `.env` is ignored by Git in `.gitignore`. Never commit real credentials or tokens.

---

## Docker Lifecycle Commands

### Start the Stack (Build & Wait for Healthchecks)
```bash
docker compose up -d --build --wait
```

### Verify Health & Seeded Menu
```bash
curl -f http://localhost:3000/health
curl http://localhost:3000/api/menu
```

### Zero-Data-Loss Restart
Restarts containers while preserving all orders and inventory in the named `pgdata` volume (`kopitiam_pgdata`):
```bash
docker compose restart
# Or recreate containers without deleting volumes:
docker compose down
docker compose up -d --build --wait
```

### Stop & Remove Containers (Keep Data)
```bash
docker compose down
```

### Full Reset (Deletes Database Volume `pgdata`)
```bash
docker compose down -v
```

### Validate Compose Configuration
```bash
docker compose config
```

---

## Local Development & Testing

### Backend
```bash
cd backend
npm install
npm run lint
npm test
```

To run the backend locally against a running Postgres instance:
```bash
export DATABASE_URL=postgresql://kopitiam:change_me_strong_password@localhost:5432/kopitiam_db
npm start
```

### Mobile Client (Expo)
```bash
cd mobile
npm install
npx expo start
# Export static web bundle:
npx expo export --platform web --output-dir dist
```

---

## CI/CD Pipeline (`.github/workflows/ci-cd.yml`)

1. **`stage-1-lint-and-test`**: Validates required environment variables, installs backend dependencies, runs ESLint, and runs Jest unit/Supertest checks.
2. **`stage-2-container-integration`**: Builds and boots the Docker Compose stack (`--wait`), verifies `/health`, executes a live `POST /api/orders` + `GET /api/orders` E2E test against Postgres, and tears down with `docker compose down -v` (`if: always()`).
3. **`stage-3-publish-and-mobile-artifact`** *(runs only on `push` to `main`)*: Authenticates to `ghcr.io`, builds and pushes the multi-stage backend image tagged with `:sha-<sha>` and `:v1.0.<run_number>`, exports the Expo web bundle (`mobile/dist`), and uploads it as a GitHub Actions artifact.

---

## Troubleshooting

- **`FATAL: DATABASE_URL environment variable is missing.`**: Ensure `DATABASE_URL` is exported in your shell (for local Node runs) or that `.env` contains `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB` when using Docker Compose.
- **`docker compose` fails with missing variable error**: `docker-compose.yml` uses `${VAR:?}` required variable interpolation. Create `.env` from `.env.example` before running Compose commands.
- **Port `3000` already in use**: Set `PORT=3001` in `.env` (and update `EXPO_PUBLIC_API_URL=http://localhost:3001`) before running `docker compose up -d`.
- **HTTP `409 Conflict` when placing an order**: Either the item was marked sold out by an operator or concurrent orders depleted stock below the requested quantity. Refresh the menu or restock via Operator View.
- **Expo client cannot reach backend on physical device**: Replace `localhost` in `EXPO_PUBLIC_API_URL` with your host machine's LAN IP address (e.g., `http://192.168.1.50:3000`).
=======
# kopitiam-order-system
>>>>>>> ba7976b4bf58e7564b373601e01f402b0ee81721
