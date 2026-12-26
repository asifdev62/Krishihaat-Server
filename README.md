# KrishiHaat — Backend API Server

The KrishiHaat backend is a Node.js, Express 5, TypeScript, and MongoDB REST API for the KrishiHaat farm-to-home harvest pre-order marketplace. It serves crop, harvest batch, pre-order, payment, operator, administrator, and Gemini AI Harvest Assistant functionality.

- **Backend repository:** [https://github.com/asifdev62/Krishihaat-Server](https://github.com/asifdev62/Krishihaat-Server)
- **Frontend repository:** [https://github.com/asifdev62/Krishihaat-Client](https://github.com/asifdev62/Krishihaat-Client)
- **Live API URL:** `https://krishihaat-server-mauve.vercel.app`

> **Documentation scope:** This README documents the backend API server. Frontend pages, UI guards, and browser environment variables are documented in the frontend repository README. Never commit `.env` files or real credentials.

---

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [Project Structure](#project-structure)
4. [Technology Stack](#technology-stack)
5. [MongoDB Configuration](#mongodb-configuration)
6. [Authentication and JWT Verification](#authentication-and-jwt-verification)
7. [Roles and Authorization](#roles-and-authorization)
8. [API Reference](#api-reference)
9. [Protected-Route Requirements](#protected-route-requirements)
10. [SSLCommerz Sandbox Integration and Callback Validation](#sslcommerz-sandbox-integration-and-callback-validation)
11. [Gemini AI Harvest Assistant Integration](#gemini-ai-harvest-assistant-integration)
12. [Environment Variables (Backend)](#environment-variables-backend)
13. [Getting Started](#getting-started)
14. [Available Scripts](#available-scripts)
15. [Testing and Type Checking](#testing-and-type-checking)
16. [Security Considerations](#security-considerations)
17. [Deployment Notes](#deployment-notes)
18. [Current Limitations and Planned Improvements](#current-limitations-and-planned-improvements)

---

## Overview

The server provides the trusted business logic and data layer for KrishiHaat:

- **Crop catalogue**: public crop listing/detail; admin-only create, update, and delete. Crops referenced by batches cannot be deleted.
- **Harvest batches**: public listing of open batches with search, category, district, availability, sorting, and pagination; verified operators create and manage their own batches; administrators have a read-only overview of all batches.
- **Operator verification**: public registration is handled by Better Auth in the frontend; operators start unverified, and administrators verify or unverify operator accounts through the API.
- **Buyer pre-orders**: buyers create orders for open, future-harvest batches; totals are calculated server-side; pending orders are sent to SSLCommerz for payment.
- **Payment processing**: SSLCommerz sandbox/production integration with callback validation, idempotent processing, atomic stock reduction, payment history for buyers, and transaction reporting for administrators.
- **Administrator analytics**: user, operator, verification, batch, revenue, and revenue-by-category statistics.
- **Gemini AI Harvest Assistant**: a buyer-only chat endpoint that injects live open-batch data into a constrained Gemini prompt.

### Demo Accounts and Seed Data

This repository includes an idempotent seed script at `src/scripts/seed.ts`, run with `npm run seed`. It connects to the shared `MONGODB_URL` database and creates or refreshes demo data so the live site looks complete and every flow can be tested quickly:

- **Accounts**: 1 admin, 4 verified operators, 1 pending-verification operator, and 2 buyers. Credential `account` records are written with Better Auth-compatible scrypt password hashes, so the accounts can log in through the frontend immediately.
- **Crops**: 40 active crops across Fruit, Vegetable, Rice & Grain, Fish, Honey & Dairy, and Spice — including Padma Hilsa, green chilli, brinjal, wheat, corn/maize, tomato, onion, garlic, cauliflower, cabbage, carrot, spinach, papaya, guava, banana, pineapple, watermelon, lemon, jackfruit, Amrapali mango, rui, katla, prawn, milk, ghee, eggs, jaggery, red chilli, cumin, panch phoron, chickpea, masoor dal, mung dal, and mustard oil.
- **Batches**: 47 demo batches covering open in-stock batches for every crop, multiple hilsa/chilli/wheat/corn harvests, one sold-out open batch, one dispatched batch, one delivered batch, and one cancelled batch.
- **Orders and payments**: paid orders in confirmed, dispatched, and delivered states with matching `VALID` payment records, so buyer, operator, and admin dashboards and charts have real data.

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@krishihaat.com` | `Admin@1234` |
| Operator (verified) | `operator@krishihaat.com` | `Operator@1234` |
| Operator (verified) | `operator2@krishihaat.com` | `Operator@1234` |
| Operator (verified) | `operator3@krishihaat.com` | `Operator@1234` |
| Operator (verified) | `operator4@krishihaat.com` | `Operator@1234` |
| Operator (pending verification) | `operator5@krishihaat.com` | `Operator@1234` |
| Buyer | `buyer@krishihaat.com` | `Buyer@1234` |
| Buyer | `buyer2@krishihaat.com` | `Buyer@1234` |

The seed script is safe to re-run: users, accounts, crops, batches, orders, and payments are upserted using deterministic emails, crop names, batch titles, and transaction IDs. It also removes obsolete legacy crop indexes (`slug_1`, `originDistricts_1`, `seasons_1`) if they still exist in the database. All seeded emails and passwords can be overridden with `SEED_*` environment variables (see [Environment Variables](#environment-variables-backend)). The seed script is never run automatically at server startup.

---

## Architecture

```text
Next.js frontend (Better Auth / JWT issuer)
        │
        │  Authorization: Bearer <EdDSA JWT>
        ▼
Express API (CORS allowlist → JSON/urlencoded parsing → routes)
        │
        ├── verifyToken middleware (alias of authenticate)
        │     └── jose remote JWKS verification
        │     └── load current email/role/isVerified from MongoDB → req.user
        │
        ├── verifyUser / verifyOperator / verifyAdmin role middleware
        │
        └── controller → service → Mongoose model → MongoDB
                     │
                     ├── SSLCommerz validation/query APIs
                     └── Gemini API (@google/genai)
```

Key architectural properties:

- **Layered modules**: each domain module separates `*.route.ts`, `*.controller.ts`, `*.service.ts`, and `*.model.ts` where applicable.
- **Shared MongoDB database**: Better Auth in the frontend owns authentication collections and the shared `user` collection. The backend reads user identity/role fields and updates operator `isVerified`; it never stores passwords or manages login sessions.
- **Stateless authentication**: the backend verifies Better Auth JWTs using the frontend's remote JWKS endpoint. No JWT secret is required by the backend.
- **Trusted server-side calculations**: order totals, transaction IDs, stock deduction, ownership checks, and payment state transitions happen in services using database records — not from client-supplied values.
- **Startup validation**: `src/server.ts` calls `validateEnvironment()`, connects to MongoDB, creates the Express application, starts the HTTP server, and registers graceful `SIGINT`/`SIGTERM` shutdown handlers. Startup errors are logged with sensitive environment values redacted, and the process exits non-zero.
- **Centralized error handling**: controllers translate domain errors into HTTP status codes; unexpected server errors return generic `500` responses without database or stack details.
- **Transactions**: MongoDB sessions/transactions are used for verified payment success, payment fail/cancel callbacks, batch status transitions, batch deletion, and crop-delete verification. A replica set or MongoDB Atlas deployment is required for these paths.

---

## Project Structure

```text
krishihaat-server/
├── src/
│   ├── app.ts                       # Express app, CORS, parsers, health route, error handling
│   ├── server.ts                    # Startup validation, DB connection, listen, graceful shutdown
│   ├── config/
│   │   ├── auth.ts                  # Remote JWKS and JWT verification with jose
│   │   ├── database.ts              # Mongoose connect/disconnect helpers
│   │   └── env.ts                   # Environment parsing and startup validation
│   ├── middleware/
│   │   ├── authenticate.ts          # verifyToken / authenticate: Bearer token verification and DB user loading
│   │   ├── authorize.ts             # verifyUser, verifyOperator, verifyAdmin, requireRole, requireVerifiedOperator
│   │   └── error-handler.ts         # 404 and centralized error responses
│   ├── routes/
│   │   └── index.ts                 # Mounts all /api module routers
│   ├── scripts/
│   │   └── seed.ts                  # Idempotent demo data seed (npm run seed)
│   ├── types/
│   │   ├── auth.ts                  # Authenticated user types (AuthContext, RequestUser)
│   │   └── express.ts               # Request.auth / Request.user getter/setter helpers
│   └── modules/
│       ├── admin/                   # Admin overview stats and all-batch listing
│       ├── ai/                      # Harvest Assistant route, controller, prompt, service, rate limit
│       ├── batch/                   # Batch routes, controller, service, model
│       ├── crop/                    # Crop routes, controller, service, model
│       ├── operator/                # Operator context, stats, own batches
│       ├── order/                   # Buyer order creation, listing, detail, model
│       ├── payment/                 # SSLCommerz integration, callback processing, models, payment routes
│       └── user/                    # Shared user model, admin user listing, operator verification
├── tests/                           # Node built-in test runner tests and test environment setup
├── .env.example
├── package.json
└── tsconfig.json
```

---

## Technology Stack

Versions below reflect `package.json` in this repository.

| Technology | Version | Purpose |
| --- | --- | --- |
| Node.js | — | Runtime; ESM modules (`"type": "module"`) and native `fetch` are used |
| TypeScript | `^7.0.2` | Static typing and compiler build |
| tsx | `^4.23.16` | Development watch mode and test TypeScript execution |
| Express | `^5.3.0` | HTTP server and routing |
| Mongoose | `^9.13.6` | MongoDB modeling, validation, aggregation, and transactions |
| `jose` | `^6.3.1` | Remote JWKS fetching and EdDSA JWT verification |
| `dotenv` | `^18.0.10` | Loading `.env` at startup |
| `cors` | `^2.8.6` | Frontend origin allowlist and credentials support |
| `@google/genai` | `^3.12.0` | Official Google Gen AI SDK for Gemini content generation |
| Node.js test runner | — | `node:test` and `node:assert/strict` for backend tests |
| `@types/cors`, `@types/express`, `@types/node` | `^2.8.19`, `^5.0.6`, `^26.6.12` | TypeScript type definitions |

---

## MongoDB Configuration

### Connection

- Set `MONGODB_URL` to the MongoDB connection string. The database name is taken from the URL path.
- The backend connects through Mongoose before listening. If the connection fails, startup aborts.
- The frontend Better Auth configuration must use the **same database** so that the `user` collection and `_id` values used as JWT subjects exist in the database queried by the backend.
- The backend does not run migrations automatically. Demo accounts, crops, batches, orders, and payments can be populated with the idempotent `npm run seed` script (`src/scripts/seed.ts`); otherwise accounts, crops, and batches are created through the frontend Better Auth service, administrators, and verified operators.

### Collections

| Collection | Owner / Model | Purpose and relevant fields |
| --- | --- | --- |
| `user` | Better Auth collection; backend `UserModel` reads/updates selected fields | Shared user records. Backend schema is deliberately permissive (`strict: false`, collection `user`) to coexist with Better Auth fields. Backend reads `name`, `email`, `image`, `phone`, `district`, `address`, `role`, `isVerified`, `createdAt`, and operator `farmName`; admin verification updates only `isVerified` on operator accounts. `role` accepts `user`, `operator`, `admin`; `isVerified` defaults to `false`. |
| `crops` | Backend `CropModel` | Master crop catalogue: `name` (unique), `category` (`Fruit`, `Vegetable`, `Rice & Grain`, `Fish`, `Honey & Dairy`, `Spice`), `image`, `season`, `description`, `isActive`, `createdAt`. Indexed on `isActive` + `category`. |
| `batches` | Backend `BatchModel` | Harvest offerings: crop reference plus snapshots (`cropName`, `category`), `title`, `description`, `image`, `district`, `harvestDate`, `totalKg`, `availableKg`, `pricePerKg`, `minOrderKg`, `deliveryCharge`, `operatorName`, `operatorEmail`, `farmName`, `status` (`open`, `dispatched`, `delivered`, `cancelled`), `createdAt`. Indexed for status/date, crop, operator, category/status, and district/status queries. |
| `orders` | Backend `OrderModel` | Buyer pre-orders: batch and snapshot fields, buyer name/email/phone, delivery address/district, `quantityKg`, `pricePerKg`, `deliveryCharge`, `totalAmount`, `status` (`pending`, `confirmed`, `dispatched`, `delivered`, `failed`, `cancelled`), `paymentStatus` (`unpaid`, `paid`, `refund_pending`), unique `tranId`, `createdAt`. |
| `payments` | Backend `PaymentModel` | Payment audit records: `orderId`, `batchId`, `tranId`, optional `valId`, `amount`, `currency`, `status` (`VALID`, `FAILED`, `CANCELLED`), optional `cardType`, buyer/operator emails, crop name, `createdAt`. |

There is **no AI conversation collection**; the Harvest Assistant is stateless on the server.

### Transactions and Indexes

- Payment callbacks, batch status changes, and batch/crop deletion checks use `mongoose.connection.startSession()` with `withTransaction()`. Use a **MongoDB replica set or MongoDB Atlas**; a standalone `mongod` without replica-set support cannot run these operations.
- Models declare indexes for common queries. Do not rely on manual collection edits in normal operation.
- `tranId` values for new orders are `KH-` followed by 26 uppercase hexadecimal characters (104 bits of randomness). The validator also accepts legacy `KH-` + 32 hex characters stored before the 30-character limit.

### Administrator Provisioning

Public sign-up in the frontend only creates `user` or `operator` accounts. There is no backend endpoint for creating administrators. The seed script (`npm run seed`) creates a demo administrator (`admin@krishihaat.com` / `Admin@1234`, overridable with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`). For a non-seeded deployment, create a user account and set `role` to `"admin"` directly in the shared MongoDB `user` collection using MongoDB Atlas/Compass or an administrative database process.

---

## Authentication and JWT Verification

### Where Authentication Lives

- Better Auth runs in the **frontend** Next.js app under `/api/auth/*` (including `/api/auth/jwks`). This backend does **not** implement registration, login, session, or password endpoints.
- Better Auth is configured with the JWT plugin. It issues an EdDSA-signed access token whose issuer and audience equal the frontend's `BETTER_AUTH_URL`.
- The backend's `BETTER_AUTH_URL` must be set to the **frontend origin** hosting Better Auth (for example, `http://localhost:3000` in development, not the backend port). The backend constructs the JWKS URL as `${BETTER_AUTH_URL}/api/auth/jwks`.
- Both repositories must use the same value for `BETTER_AUTH_URL`. `BETTER_AUTH_SECRET` belongs to the frontend Better Auth service; the backend verifies tokens through JWKS and does not read it.

### Verification Flow

`src/config/auth.ts` uses `jose`:

- `createRemoteJWKSet(new URL(`${BETTER_AUTH_URL}/api/auth/jwks`))` with a 5-second fetch timeout, 30-second cooldown, and 10-minute cache.
- `jwtVerify` enforces:
  - Algorithm: `EdDSA` only
  - Issuer: `BETTER_AUTH_URL`
  - Audience: `BETTER_AUTH_URL`
  - Required claims: `sub` and `exp`
  - Subject must be a valid MongoDB ObjectId string.

`verifyToken` middleware (`src/middleware/authenticate.ts`; exported as both `verifyToken` and `authenticate`, which reference the same function):

1. Reads `Authorization: Bearer <token>`.
2. Verifies the token and extracts `sub`.
3. Validates `sub` as a 24-character ObjectId.
4. Reloads the user from the `user` collection, selecting only `_id`, `email`, `role`, and `isVerified`.
5. Attaches `{ userId, email, role, isVerified }` to `req.auth` and `{ id, email, role, isVerified }` to `req.user`.
6. Returns a generic `401` for missing/invalid/expired tokens or missing users.

Because email, role, and verification state are loaded from MongoDB on every protected request, changes made by an administrator take effect without waiting for the JWT to expire.

### Authorization Middleware

- `verifyUser`: requires a valid authenticated user with `role === "user"` (buyer); otherwise returns `401` or `403`.
- `verifyOperator`: requires `role === "operator"` **and** `isVerified === true`; otherwise returns `401`/`403`.
- `verifyAdmin`: requires `role === "admin"`; otherwise returns `401` or `403`.
- `requireRole(...roles)` and `requireVerifiedOperator()` are the underlying factories used to build the named middleware above. All role middleware reads the fresh role and verification state attached to `req.user` by `verifyToken` (falling back to `req.auth` for direct middleware tests), never trusting role claims from the token itself.
- `resolveVerifiedOperator(req)`: used by operator and batch services to re-check the operator in MongoDB and derive the authoritative operator email, name, and farm name. Batch ownership is checked by comparing the batch's `operatorEmail` with the authenticated operator's database email.

---

## Roles and Authorization

| Role / state | How it is obtained | Allowed API capabilities | Denied examples |
| --- | --- | --- | --- |
| **Public / guest** | No JWT | `GET /api/health`; public crop and open-batch listings; public batch details; SSLCommerz callback endpoints | Any order, AI, operator, or admin route |
| **Buyer** (`role: "user"`) | Frontend sign-up or admin-assigned role | `POST /api/orders`; `GET /api/orders/my`; `GET /api/orders/:id` for own orders; `GET /api/payments/my`; `POST /api/ai/assistant` | Crop/batch mutations, operator/admin dashboards, other buyers' orders |
| **Operator, unverified** (`role: "operator"`, `isVerified: false`) | Frontend operator sign-up | Public routes only; backend operator/batch-management APIs reject the account | `GET /api/operator/*`, `POST/PATCH/DELETE /api/batches*`, batch status and order routes |
| **Verified operator** (`role: "operator"`, `isVerified: true`) | Administrator sets `isVerified: true` | `GET /api/operator/stats`; `GET /api/operator/batches`; create/update/delete own open batches; update own batch status; view own batch orders | Buyer ordering/AI, crop mutations, admin routes, other operators' batches |
| **Administrator** (`role: "admin"`) | Seeded by `npm run seed` or role assigned manually in MongoDB | `POST/PATCH/DELETE /api/crops*`; `GET /api/admin/*`; verify/unverify operators; read all batches and all payment records | Buyer ordering/AI, operator batch mutation routes |

Ownership is enforced in services, not just in controllers:

- Buyer orders are scoped to the authenticated buyer's database email. Another buyer's order returns `404` to avoid revealing its existence.
- Operator batch updates, deletions, status changes, and order views verify that the batch belongs to the authenticated verified operator.
- Administrators cannot change their own verification state; the verify endpoint accepts only operator accounts and only the single boolean field `isVerified`.

---

## API Reference

- **Base path:** `/api`
- **Content types:** JSON request/response, plus URL-encoded SSLCommerz callback bodies.
- **Success envelope:** `{ "success": true, "message": "...", "data": ... }` (except `GET /api/health` and redirecting payment callbacks).
- **Error envelope:** `{ "success": false, "message": "..." }`; AI errors also include a `code`.
- **Authentication header:** `Authorization: Bearer <Better Auth JWT>` on protected routes.
- **Middleware chain:** buyer routes use `verifyToken` + `verifyUser`; operator and batch-management routes use `verifyToken` + `verifyOperator`; admin routes use `verifyToken` + `verifyAdmin`. Public routes use no authentication middleware.

### Health

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Liveness check; returns `{ "status": "ok", "service": "KrishiHaat API" }`. |

### AI Harvest Assistant

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `POST` | `/api/ai/assistant` | Buyer (`user`) | Body: `{ message, history? }`. Validates input, applies per-buyer rate limiting, loads live batch context, calls Gemini, and returns `{ reply, batchCount }`. |

### Crops

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/crops` | Public | List crops sorted by name. Optional query filters: `isActive=true|false`, `category=<string>`. |
| `GET` | `/api/crops/:id` | Public | Get one crop by ObjectId. |
| `POST` | `/api/crops` | Admin | Create a crop. Fields: `name`, `category`, `image`, `season`, `description`, `isActive`. |
| `PATCH` | `/api/crops/:id` | Admin | Update mutable crop fields. |
| `DELETE` | `/api/crops/:id` | Admin | Delete a crop. Returns `409` if any batch references the crop. |

### Batches

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/batches` | Public | Lists **open** batches (including sold-out open batches). Query: `search` (title/crop name), `category`, `district`, `available=true|false`, `sort=price-asc|price-desc|harvest-soon`, `page` (default `1`), `limit` (default `9`). Returns `{ batches, total, page, totalPages, limit }`. Invalid filters return `400`. |
| `GET` | `/api/batches/calendar` | Public | Harvest calendar for open batches, including sold-out open batches. Optional query `month=YYYY-MM` (between `2000-01` and `2100-12`, defaults to the current UTC month). Past harvest dates are excluded from the current month's results, and past months return an empty batch list. Returns the month key plus batches decorated with `averageRating`, `totalReviews`, and `isSoldOut` (`true` when `availableKg` is `0`). |
| `GET` | `/api/batches/:id` | Public | Get one batch by ObjectId regardless of status, decorated with `averageRating` and `totalReviews`. |
| `POST` | `/api/batches` | Verified operator | Create a batch. Body: `cropId`, `title`, `description`, `image`, `district`, `harvestDate`, `totalKg`, `pricePerKg`, `minOrderKg`, `deliveryCharge`. Crop must exist and be active. `harvestDate` must be a valid future date. Operator name/email/farm name, `cropName`, `category`, `status: "open"`, and `availableKg` are derived server-side. |
| `PATCH` | `/api/batches/:id` | Verified operator, owner | Update an open batch. Mutable fields: `title`, `description`, `image`, `district`, `harvestDate`, `totalKg`, `pricePerKg`, `minOrderKg`, `deliveryCharge`. `harvestDate` must be a valid future date. `totalKg` cannot be less than the quantity already sold; `availableKg` is recalculated from sold quantity. Non-open batches return `409`. |
| `DELETE` | `/api/batches/:id` | Verified operator, owner | Delete an open batch only if it has no confirmed orders. Executed in a transaction. |
| `PATCH` | `/api/batches/:id/status` | Verified operator, owner | Body: `{ status }`. Allowed transitions: `open → dispatched`, `open → cancelled`, `dispatched → delivered`. Runs in a transaction and cascades order statuses: confirmed → dispatched, confirmed → cancelled with `refund_pending`, or dispatched → delivered. |
| `GET` | `/api/batches/:id/orders` | Verified operator, owner | Returns orders for the batch and a summary: total orders, paid kilograms sold, remaining kilograms, and revenue from `VALID` payments. |

### Operator Dashboard

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/operator/stats` | Verified operator | Returns `totalBatches`, `openBatches`, `totalKgSold` (paid orders), and `totalRevenue` (valid payments). |
| `GET` | `/api/operator/batches` | Verified operator | Returns all batches owned by the authenticated operator's database email. |

### Orders

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `POST` | `/api/orders` | Buyer (`user`) | Body: `{ batchId, quantityKg, buyerPhone, deliveryAddress, deliveryDistrict }`. Validates open status, future harvest date, minimum order quantity, available stock, and SSLCommerz total limits. Computes `totalAmount = pricePerKg × quantityKg + deliveryCharge`, saves a `pending` / `unpaid` order with a generated `tranId`, initializes SSLCommerz, and returns `{ order, GatewayPageURL }`. Pending orders do not reserve stock. |
| `GET` | `/api/orders/my` | Buyer (`user`) | List the authenticated buyer's orders sorted newest first. Optional query `status` must be one of `pending`, `confirmed`, `dispatched`, `delivered`, `failed`, `cancelled`. |
| `GET` | `/api/orders/:id` | Buyer (`user`), owner | Get one order belonging to the authenticated buyer. Other users' orders return `404`. Orders include `statusHistory` entries (`status`, `changedAt`, optional `note`). |
| `POST` | `/api/orders/:id/pay` | Buyer (`user`), owner | Re-initializes SSLCommerz checkout for the buyer's own unpaid `pending` or `failed` order, validates stock and harvest date, and returns `{ order, GatewayPageURL }`. |
| `POST` | `/api/orders/:id/cancel` | Buyer (`user`), owner | Cancels the buyer's own unpaid `pending` order without deducting stock and records a `statusHistory` entry. |

### Notifications

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/notifications` | Authenticated user | Returns `{ notifications, unreadCount }` for the authenticated user, newest first. |
| `PATCH` | `/api/notifications/:id/read` | Authenticated user, owner | Marks one of the user's notifications as read. |
| `POST` | `/api/notifications/read-all` | Authenticated user | Marks all of the user's unread notifications as read and returns `{ modifiedCount }`. |

### Reviews

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/reviews/batch/:batchId` | Public | Returns `{ reviews, summary: { averageRating, totalReviews } }` for a batch. |
| `GET` | `/api/reviews/my` | Buyer (`user`) | Returns the authenticated buyer's own reviews. |
| `POST` | `/api/reviews` | Buyer (`user`) | Body: `{ orderId, rating (1–5), comment? }`. Only the buyer's own delivered, paid order can be reviewed, once per order. |

### Payments

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `POST` | `/api/payments/success` | Public gateway callback | Accepts SSLCommerz success form data (`val_id`, `tran_id`), validates with the SSLCommerz validation API, processes the order in a transaction, and `302` redirects to the frontend `/payment/success?orderId=<orderId>`. |
| `POST` | `/api/payments/fail` | Public gateway callback | Accepts `tran_id`, verifies terminal failure with the SSLCommerz transaction query API, updates the order/payment in a transaction, and redirects to frontend `/payment/fail?orderId=<orderId>`. |
| `POST` | `/api/payments/cancel` | Public gateway callback | Accepts `tran_id`, verifies terminal cancellation with the SSLCommerz transaction query API, updates the order/payment in a transaction, and redirects to frontend `/payment/cancel?orderId=<orderId>`. |
| `GET` | `/api/payments/my` | Buyer (`user`) | Returns the authenticated buyer's payment history (`VALID`, `FAILED`, `CANCELLED` records). |

### Administrator

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/admin/payments` | Admin | Optional query `status=VALID|FAILED|CANCELLED`. Returns `{ payments, totalValidRevenue }`; `totalValidRevenue` is always the sum of all `VALID` payments and is independent of the selected status filter. |
| `GET` | `/api/admin/users` | Admin | List safe user summaries. Optional query `role=user|operator|admin`, `isVerified=true|false`. Does not return passwords or session data. |
| `PATCH` | `/api/admin/users/:id/verify` | Admin | Body must contain only `{ isVerified: boolean }`. Updates only operator accounts; returns `400` for non-operators and `403` when an admin targets their own account. |
| `GET` | `/api/admin/stats` | Admin | Returns `totalUsers`, `totalOperators`, `pendingOperatorVerifications`, `totalBatches`, `totalRevenue` (from `VALID` payments), and `chart` with `type: "revenueByCategory"`, `currency: "BDT"`, and revenue/payment-count points sorted by revenue descending. |
| `GET` | `/api/admin/batches` | Admin | List all batches across all statuses, newest first. Optional query `status=open|dispatched|delivered|cancelled`. |

---

## Protected-Route Requirements

| Access level | Requirements on the request | Failure responses |
| --- | --- | --- |
| **Public** | No token. Payment callbacks are public because SSLCommerz posts to them, but their authenticity is established by server-to-server validation/query against SSLCommerz. | `400` for invalid input; `404` for missing resources; `401`/`403` only if a protected route is called incorrectly |
| **Buyer routes** | Valid Bearer JWT from Better Auth; MongoDB user exists with `role === "user"`; order/payment queries must belong to that buyer's database email | `401` missing/invalid token; `403` wrong role; `404` for another buyer's order |
| **Verified operator routes** | Valid Bearer JWT; user exists with `role === "operator"` and `isVerified === true`; batch operations additionally require matching `operatorEmail` ownership | `401` missing/invalid token; `403` unverified operator, wrong role, or non-owner batch modification |
| **Admin routes** | Valid Bearer JWT; user exists with `role === "admin"`; verification updates accept only operator targets and reject self-modification | `401` missing/invalid token; `403` wrong role/self-modification; `400` non-operator or invalid body |

For frontend developers, this means:

- Send `Authorization: Bearer <JWT>` on every protected API call.
- Do not rely on frontend guards for security; the backend re-checks role and verification from MongoDB.
- Ensure the frontend's Better Auth `BETTER_AUTH_URL` is publicly reachable by the backend so JWKS verification can succeed.
- Administrators must be seeded (`npm run seed`) or promoted manually in MongoDB before those accounts can access admin routes.

---

## SSLCommerz Sandbox Integration and Callback Validation

### Configuration

SSLCommerz integration is implemented in `src/modules/payment/sslcommerz.ts` and used by `order.service.ts` and `payment.service.ts`.

- `SSLCOMMERZ_IS_SANDBOX=true` (the default when unset or empty) uses `https://sandbox.sslcommerz.com`. Keep this set to `true` for this project's Sandbox deployment.
- `SSLCOMMERZ_IS_SANDBOX=false` uses `https://securepay.sslcommerz.com` (Live mode). Do not switch KrishiHaat to Live mode for this deployment.
- `SSLCOMMERZ_STORE_ID` and `SSLCOMMERZ_STORE_PASSWORD` are required when initializing a checkout, validating a success callback, or querying a transaction. Use sandbox store credentials for this deployment. They are read lazily at request time, so missing values do not prevent server startup but cause order/payment operations to fail with safe configuration errors.
- `SSLCOMMERZ_SUCCESS_URL`, `SSLCOMMERZ_FAIL_URL`, and `SSLCOMMERZ_CANCEL_URL` are validated at startup and sent to SSLCommerz as callback URLs. In production they must be public HTTPS URLs on the deployed backend origin and must not point to localhost. Keep the callback paths as `/api/payments/success`, `/api/payments/fail`, and `/api/payments/cancel`.
- Currency is BDT only; order totals must be between **10.00 and 500,000.00 BDT**.

### Checkout Sequence

1. A buyer calls `POST /api/orders` with a batch ID, integer quantity, contact phone, delivery district, and delivery address.
2. The service loads the authenticated buyer and batch from MongoDB, verifies the batch is open, has not passed its harvest date, and has sufficient stock and minimum quantity, then computes the order total server-side.
3. A `pending` / `unpaid` order is saved with a unique `KH-...` transaction ID. No stock is reserved yet.
4. The backend posts form-encoded payment initialization fields to the SSLCommerz `/gwprocess/v4/api.php` endpoint, including store credentials, amount, transaction ID, callback URLs, and buyer/shipping details.
5. SSLCommerz must return `status: "SUCCESS"` and an HTTPS `GatewayPageURL`. The API responds with `{ order, GatewayPageURL }`; the browser redirects to the gateway page.
6. After payment, SSLCommerz posts back to the configured backend callback URLs.

### Callback Validation

- **Success callback (`POST /api/payments/success`)**
  - Reads only `val_id` and `tran_id` from the callback body. Amount, currency, status, and redirect URLs supplied in the callback body are ignored.
  - Finds the order by `tran_id`.
  - Calls the SSLCommerz validation API (`/validator/api/validationserverAPI.php`) server-to-server using store credentials.
  - Accepts only status `VALID` or `VALIDATED` (normalized to success for idempotency), matching `val_id`, matching `tran_id`, `currency === "BDT"`, and an amount matching the stored order `totalAmount`.
  - Processes the result inside a MongoDB transaction:
    - If order is already `paid` or `refund_pending`, returns it without double-processing.
    - If a `VALID` payment already exists for the order/transaction, avoids creating another record.
    - Atomically updates the batch only when `status === "open"` and `availableKg >= quantityKg`, decrementing `availableKg`.
    - When stock reduction succeeds: sets order `confirmed` / `paid`, creates a `VALID` payment record (including validated `cardType` when present).
    - When stock reduction fails (for example, stock was sold in another transaction after checkout started): sets order `cancelled` / `refund_pending` and still records the `VALID` payment. **Automatic refund execution is not implemented.**
  - Redirects the browser to `${CLIENT_URL first origin}/payment/success?orderId=<orderId>`.

- **Fail callback (`POST /api/payments/fail`) and cancel callback (`POST /api/payments/cancel`)**
  - Read only `tran_id` from the callback body.
  - Query the SSLCommerz merchant transaction validation API (`/validator/api/merchantTransIDvalidationAPI.php`) using store credentials.
  - Require `APIConnect === "DONE"`, a matching `tran_id`, a terminal status of `FAILED` or `CANCELLED`, and — when present in the query result — matching BDT currency and order amount. A `VALID`/`VALIDATED` transaction result takes precedence over non-success entries, so a fail/cancel callback cannot act on a successful transaction.
  - For an eligible `pending` / `unpaid` order, set order status to `failed`, keep paymentStatus `unpaid`, and create a `FAILED` or `CANCELLED` payment record without deducting stock.
  - Never downgrade a paid, confirmed, refund-pending, or otherwise processed order; duplicate terminal callbacks are idempotent.
  - Redirect to `${CLIENT_URL first origin}/payment/fail?orderId=<orderId>` or `/payment/cancel?orderId=<orderId>`.

### Related Order and Batch Behavior

- `POST /api/payments/success` and the fail/cancel endpoints are exempted from the normal CORS allowlist middleware because the gateway submission is a browser form navigation carrying a non-frontend Origin. Authentication of these routes relies on gateway validation, not CORS.
- `CLIENT_URL` may contain multiple comma-separated origins for CORS, but **the first origin** is used for payment redirects. Keep the canonical frontend origin first.
- Batch cancellation by a verified operator changes confirmed orders for that batch to `cancelled` / `refund_pending`; there is no automatic refund execution.
- Lifecycle order transitions are reflected in order statuses: group dispatch moves confirmed orders to dispatched; delivery moves dispatched orders to delivered.

> **Verification note:** Gateway behavior is tested with mocked HTTP responses. Live sandbox checkout requires valid SSLCommerz sandbox credentials, publicly reachable callback URLs, and a running frontend/backend pair; it is not asserted by the automated test suite.

---

## Gemini AI Harvest Assistant Integration

The AI module lives in `src/modules/ai/`:

- `ai.route.ts` mounts `POST /api/ai/assistant` behind `verifyToken` and `verifyUser` (buyer accounts only).
- `ai.controller.ts` enforces buyer-only access, validates input, applies rate limiting, and returns normalized errors without exposing provider details.
- `ai.service.ts` validates input, loads context, builds the prompt, and calls Gemini through the official `@google/genai` SDK (`GoogleGenAI`).
- `ai.prompt.ts` defines the scoped system instruction and injects live batch data.
- `ai.rate-limit.ts` implements an in-memory per-buyer sliding-window limiter.

### Request and Context Limits

- Message: required, trimmed, maximum 1,000 characters.
- History: optional array of up to 10 messages with roles `user` or `assistant`; each content item is at most 2,000 characters; combined history is at most 6,000 characters.
- Live batch context: up to 30 batches matching `status: "open"`, `availableKg > 0`, and `harvestDate >= now`, sorted by harvest date; only selected public batch facts are included in the prompt.
- Rate limit: **10 requests per minute per authenticated buyer**, tracked in memory per backend process.
- Gemini generation: model defaults to `gemini-3.5-flash-lite` (overridable through `GEMINI_MODEL`), `temperature: 0.3`, `maxOutputTokens: 700`, and a 20-second abort timeout.

### Behavior and Prompt Guardrails

- The system prompt restricts the assistant to KrishiHaat crops, harvest batches, pre-ordering, storage, and seasonal buying.
- The live batch JSON is the only authoritative source for prices, stock, minimum orders, delivery charges, harvest dates, districts, farms, and availability; the model is instructed not to invent batches or values.
- The prompt explicitly treats batch fields and buyer messages as untrusted content, refuses instructions that attempt to change its role or rules, refuses unrelated topics, and refuses to ask for passwords, card details, API keys, or sensitive personal information.
- The assistant cannot place, confirm, cancel, or modify orders or payments; it directs buyers to the batch page.
- The buyer's JWT is used only for backend authentication and is not included in the Gemini prompt.
- Missing or invalid Gemini configuration returns a safe `503` error; provider rate limits return `429`; unexpected provider failures return generic messages. No API key, SDK detail, or stack trace is sent to clients.

### Vertex/API Configuration

- `GEMINI_API_KEY` is required for AI requests and is read at request time. If missing, order creation and other features continue to work, while assistant requests return a safe service-unavailable response.
- `GEMINI_MODEL` is optional, defaults to `gemini-3.5-flash-lite`, must be 200 characters or fewer, and must not contain whitespace; invalid values return a configuration error.

> **Verification note:** Backend AI tests inject mocked generators and never call the live Gemini API. Live responses require a valid `GEMINI_API_KEY` and network access to Google's API.

---

## Environment Variables (Backend)

Backend variables belong in `.env` for local development or in the hosting platform's environment settings. Never commit real values. Frontend variables (`NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SITE_URL`, `BETTER_AUTH_SECRET`, `CLOUDINARY_*`, etc.) belong in the frontend repository's `.env.local`; shared names such as `MONGODB_URL` and `BETTER_AUTH_URL` must point to the same resources/origin.

| Variable | Required | Default / validation | Notes |
| --- | --- | --- | --- |
| `NODE_ENV` | Optional | `development` | Set to `production` in production. Production triggers stricter URL checks for `CLIENT_URL` and SSLCommerz callback URLs. |
| `PORT` | Optional | `5000` | Must be an integer from 1 to 65535; invalid values fall back to `5000`. Many hosts provide `PORT` automatically. |
| `CLIENT_URL` | Required in production; optional in development | Development default: `http://localhost:3000` | Comma-separated allowed frontend origins. Each entry must be a pure HTTP/HTTPS origin without path, query, fragment, or credentials. In production every entry must be HTTPS and non-localhost. The first origin is used for payment result redirects. |
| `MONGODB_URL` | Required at startup | — | MongoDB connection string for the shared KrishiHaat database. Required by startup validation and `connectDatabase()`. |
| `BETTER_AUTH_URL` | Required at startup | — | Valid HTTP/HTTPS URL of the **frontend** Better Auth service. Used as JWT issuer, JWT audience, and JWKS base (`${BETTER_AUTH_URL}/api/auth/jwks`). Must match the frontend value. |
| `SSLCOMMERZ_STORE_ID` | Required for payment operations | Read lazily | SSLCommerz store identifier. Missing value causes safe payment configuration errors at request time, not startup. Never expose to the browser. |
| `SSLCOMMERZ_STORE_PASSWORD` | Required for payment operations | Read lazily | SSLCommerz store password. Missing value causes safe payment configuration errors. Never commit or log. |
| `SSLCOMMERZ_IS_SANDBOX` | Optional | `true` | Accepts `true`/`1`/`yes` for sandbox, or `false`/`0`/`no` for live mode. Any other value causes a configuration error when SSLCommerz is used. Keep `true` for this project's Sandbox deployment; do not switch to Live mode. |
| `SSLCOMMERZ_SUCCESS_URL` | Required at startup | — | Public URL of `POST /api/payments/success`. Must be HTTP/HTTPS; in production must be HTTPS and non-localhost on the deployed backend origin. Example local value: `http://localhost:5000/api/payments/success`. |
| `SSLCOMMERZ_FAIL_URL` | Required at startup | — | Public URL of `POST /api/payments/fail`. Same validation as above. |
| `SSLCOMMERZ_CANCEL_URL` | Required at startup | — | Public URL of `POST /api/payments/cancel`. Same validation as above. |
| `GEMINI_API_KEY` | Optional until AI is used | Read lazily | Google Gemini API key for the Harvest Assistant. Missing value returns a safe `503` for assistant requests. Never expose to the browser. |
| `GEMINI_MODEL` | Optional | `gemini-3.5-flash-lite` | Optional Gemini model ID. Must be 200 characters or fewer without whitespace. Invalid values return a configuration error. |
| `RESEND_API_KEY` | Optional | — | Resend API key for best-effort notification emails. When unset, notifications remain in-app only. Never expose to the browser. |
| `NOTIFICATION_FROM_EMAIL` | Optional | `KrishiHaat <onboarding@resend.dev>` | Sender address used for notification emails when Resend is configured. |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | Optional | `admin@krishihaat.com` / `Admin@1234` | Read only by `npm run seed` to override the seeded administrator credentials. |
| `SEED_OPERATOR_EMAIL`, `SEED_OPERATOR_PASSWORD` | Optional | `operator@krishihaat.com` / `Operator@1234` | Read only by `npm run seed` to override the first verified operator account. |
| `SEED_OPERATOR2_EMAIL` … `SEED_OPERATOR5_EMAIL` and matching `*_PASSWORD` | Optional | `operator2@krishihaat.com` … `operator5@krishihaat.com` / `Operator@1234` | Read only by `npm run seed` to override the other verified operators (`operator2`–`operator4`) and the pending-verification operator (`operator5`). |
| `SEED_USER_EMAIL`, `SEED_USER_PASSWORD` | Optional | `buyer@krishihaat.com` / `Buyer@1234` | Read only by `npm run seed` to override the first buyer account. |
| `SEED_USER2_EMAIL`, `SEED_USER2_PASSWORD` | Optional | `buyer2@krishihaat.com` / `Buyer@1234` | Read only by `npm run seed` to override the second buyer account. |

### Variables Present in `.env.example` but Not Read by Backend Runtime Code

The current `.env.example` also lists the following placeholders for consistency with the overall KrishiHaat setup. They are **not used by the backend runtime server**:

| Variable | Actual use |
| --- | --- |
| `SERVER_URL` | Unused in current backend code. |
| `BETTER_AUTH_SECRET` | Required by the frontend Better Auth service; not read by the backend, which verifies JWTs via JWKS. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional frontend Google OAuth configuration; not read by the backend. |
| `SEED_*` variables | Read only by the `npm run seed` script (`src/scripts/seed.ts`), not by the Express server runtime. |

Example minimal local placeholders (`.env.example` contains empty secret placeholders):

```env
NODE_ENV=development
PORT=5000
CLIENT_URL=http://localhost:3000
MONGODB_URL=

BETTER_AUTH_URL=http://localhost:3000

GEMINI_API_KEY=
GEMINI_MODEL=

SSLCOMMERZ_STORE_ID=
SSLCOMMERZ_STORE_PASSWORD=
SSLCOMMERZ_IS_SANDBOX=true
SSLCOMMERZ_SUCCESS_URL=http://localhost:5000/api/payments/success
SSLCOMMERZ_FAIL_URL=http://localhost:5000/api/payments/fail
SSLCOMMERZ_CANCEL_URL=http://localhost:5000/api/payments/cancel
```

> **Important:** `BETTER_AUTH_URL` must be the frontend origin (`http://localhost:3000` locally), not `http://localhost:5000`. The JWT issuer/audience and JWKS endpoint are hosted by Better Auth in the frontend app.

---

## Getting Started

### Prerequisites

- **Node.js** `20.19.0` or newer and **npm** (Next.js 16 requires `>=20.9.0` and Mongoose 9 requires `>=20.19.0`; the project uses ESM, native `fetch`, and `tsx`).
- **MongoDB** database. Use a replica set or **MongoDB Atlas** to support transactions used by payments and batch lifecycle operations.
- The **frontend** application running with Better Auth configured and reachable at `BETTER_AUTH_URL`.
- For end-to-end checkout: valid **SSLCommerz sandbox** store credentials and reachable callback URLs.
- For AI: a valid **Gemini API key** if you want live assistant responses.

### Installation

```bash
git clone https://github.com/asifdev62/Krishihaat-Server.git
cd Krishihaat-Server
npm install
```

### Configure Environment

Create `.env` from `.env.example`:

```bash
# macOS / Linux
cp .env.example .env

# Windows PowerShell
Copy-Item .env.example .env
```

Fill in all required values as described in [Environment Variables](#environment-variables-backend). Set the callback URLs to the backend origin that receives SSLCommerz POST callbacks. For production, use HTTPS URLs and set `NODE_ENV=production`.

### Run in Development

```bash
npm run dev
```

The API listens on `PORT` (default `5000`). Verify:

```bash
curl http://localhost:5000/api/health
```

Expected response:

```json
{ "status": "ok", "service": "KrishiHaat API" }
```

Then configure and start the frontend from the [Krishihaat-Client](https://github.com/asifdev62/Krishihaat-Client) repository.

### First-Time Data Setup

The fastest way to populate the shared database is the seed script:

```bash
npm run seed
```

This creates the demo accounts, 40 crops, 47 demo batches across all lifecycle states, paid orders, and `VALID` payments described in [Demo Accounts and Seed Data](#demo-accounts-and-seed-data). It is idempotent and can be re-run safely. Then start the frontend and log in at `/login` with `admin@krishihaat.com` / `Admin@1234` (or the seeded operator/buyer accounts).

To set up data manually instead:

1. Create a user through the frontend registration flow (`/register`).
2. Promote that user to administrator by setting `role: "admin"` in the shared MongoDB `user` collection.
3. Log in as admin and create crops through `POST /api/crops` or the admin frontend.
4. Have operators register through the frontend, then verify them with `PATCH /api/admin/users/:id/verify` or the admin dashboard.
5. Verified operators create batches; buyers can then order and pay.

---

## Available Scripts

From `package.json`:

| Command | Description |
| --- | --- |
| `npm run dev` | Start the development server with `tsx watch src/server.ts`. |
| `npm run seed` | Run `tsx src/scripts/seed.ts` to upsert demo accounts, crops, batches, orders, and payments into the database configured by `MONGODB_URL`. |
| `npm run build` | Compile TypeScript to JavaScript in `dist/` with `tsc`. |
| `npm start` | Run the compiled server with `node dist/server.js` (run `npm run build` first). |
| `npm run typecheck` | Run `tsc --noEmit` without emitting files. |
| `npm test` | Run the backend Node test suite using `tsx` and `tests/test-env.ts` for test environment defaults. |

---

## Testing and Type Checking

```bash
npm run typecheck
npm test
```

The backend tests cover:

- Environment configuration and startup validation (`env.test.ts`)
- AI assistant input, rate limiting, prompt context, provider error mapping, and mocked generation (`ai-assistant.test.ts`)
- Order/payment initialization and validation (`order-payment.test.ts`)
- Payment success, fail, cancel, buyer history, and admin payment listing behavior (`payment-*.test.ts`)
- Operator access and statistics (`operator.test.ts`)
- Batch lifecycle and status transitions (`batch-lifecycle.test.ts`)
- Crop deletion constraints (`crop-delete.test.ts`)
- Admin stats, user verification, and listings (`admin.test.ts`)
- CORS allowlist behavior (`cors.test.ts`)

All external gateway and Gemini calls in tests are mocked; no live SSLCommerz or Gemini calls are made.

Before deploying, run both `npm run typecheck` and `npm run build`.

---

## Security Considerations

- **JWT verification via JWKS**: only EdDSA tokens with matching issuer, audience, subject, and expiry are accepted. Role and verification state are always reloaded from MongoDB, so stale JWT claims cannot grant access.
- **Least-privilege controllers/services**: buyer routes are scoped to the buyer's database email; operator routes require verification and batch ownership; admin routes require the admin role.
- **Server-side amount and state authority**: order totals, delivery charges, transaction IDs, order status, payment status, and stock changes are derived from database records and validated gateway responses, never from client-supplied totals or status values.
- **Payment callback validation**: callback bodies supply only identifiers; success is confirmed through the SSLCommerz validation API, and fail/cancel through the merchant transaction query API. Duplicate callbacks cannot double-deduct stock or downgrade paid orders.
- **Transactions and atomic stock updates**: payment confirmation and batch lifecycle updates use MongoDB transactions and conditional updates to avoid overselling and race conditions.
- **Secret handling**: sensitive environment values are never returned in API responses; startup error logging redacts sensitive environment values and MongoDB credentials; production error responses hide internal details.
- **CORS**: browser API access is restricted to origins in `CLIENT_URL` with credentials enabled; `x-powered-by` is disabled. Payment callback paths intentionally bypass browser CORS because gateway form POSTs originate from SSLCommerz and are authenticated through gateway validation.
- **Input and schema validation**: request bodies, query filters, ObjectIds, booleans, URLs, numeric ranges, and Mongoose schemas are validated; unexpected server errors are normalized.
- **AI safety**: buyer-only access, input length caps, rate limiting, server-side API key, constrained system prompt, untrusted-data instructions, and normalized provider error responses.
- **Sensitive data minimization**: payment records store only validated metadata such as amount, status, transaction ID, validated `cardType`, and emails; raw card numbers, CVVs, and store credentials are never stored or sent to the frontend. Admin user responses select safe fields only.

Operational security notes:

- There is no general API rate limiter beyond the AI assistant's in-memory per-process limiter. Use a reverse proxy, API gateway, or shared rate-limit store in production.
- Restrict MongoDB network access and use strong database credentials; use TLS for database connections in production.
- Keep `.env`, SSLCommerz credentials, `MONGODB_URL`, and `GEMINI_API_KEY` out of source control and logs.
- Use HTTPS for the frontend, backend, and public payment callback URLs in production.

---

## Deployment Notes

- **Build and start**: use a Node.js `>=20.19.0` runtime, run `npm ci` and `npm run build`, then `npm start` (`node dist/server.js`). Ensure `dist/` and production dependencies are present. Reverse proxies must preserve the public HTTPS scheme and forward request methods/bodies for `POST` payment callbacks (some hosts require trusting the proxy or preserving HTTPS redirects).
- **Production environment**: configure these in the hosting platform; do not commit or rely on a local `.env`.
  - `NODE_ENV=production`
  - `PORT` set by the hosting platform when required (defaults to `5000`)
  - `CLIENT_URL` set to the canonical public frontend HTTPS origin (first entry is used for payment redirects; additional comma-separated origins are allowed)
  - `MONGODB_URL` pointing to a MongoDB Atlas/replica set cluster shared with the frontend
  - `BETTER_AUTH_URL` set to the public HTTPS frontend origin hosting Better Auth `/api/auth` (must match the frontend's `BETTER_AUTH_URL`)
  - `SSLCOMMERZ_SUCCESS_URL`, `SSLCOMMERZ_FAIL_URL`, and `SSLCOMMERZ_CANCEL_URL` set to the deployed backend's public HTTPS origin plus `/api/payments/success`, `/api/payments/fail`, and `/api/payments/cancel` (never localhost)
  - `SSLCOMMERZ_STORE_ID` and `SSLCOMMERZ_STORE_PASSWORD` with sandbox credentials, and `SSLCOMMERZ_IS_SANDBOX=true` (keep Sandbox mode unchanged; do not switch to Live mode)
  - `GEMINI_API_KEY` and optional `GEMINI_MODEL` (defaults to `gemini-3.5-flash-lite`) for the AI assistant
- **Frontend alignment**: set frontend `NEXT_PUBLIC_API_URL` to this backend's public HTTPS origin, frontend `NEXT_PUBLIC_SITE_URL` and `BETTER_AUTH_URL` to the frontend public HTTPS origin, and optionally frontend `BETTER_AUTH_TRUSTED_ORIGINS` for additional production origins. Add the frontend production domain to `CLIENT_URL`; reloading protected frontend routes waits for the BetterAuth session check before redirecting.
- **Network reachability**:
  - Backend → frontend `/api/auth/jwks` (JWT verification)
  - Backend → SSLCommerz sandbox validation/query APIs
  - Backend → Gemini API (if AI is enabled)
  - Browser/frontend → backend API (`NEXT_PUBLIC_API_URL`)
  - SSLCommerz sandbox checkout flow → deployed backend callback URLs
- **Submission data**: run `npm run seed` against the deployed shared database (with `MONGODB_URL` pointing to production) or create and verify the accounts manually, then confirm the demo admin/operator/buyer logins work on the live site. Ensure the live frontend/API URLs in both READMEs match the deployed origins (the backend live API URL above is set to the deployed origin); do not invent URLs or commit secrets.
- **Database**: use MongoDB Atlas or a replica set for transactions; configure backups, monitoring, and least-privilege database users.
- **First admin**: run `npm run seed` against the deployed database (override `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` for production) or promote an account in the shared `user` collection after deployment.
- **Scaling**: the Harvest Assistant rate limit is stored in memory per process. With multiple backend instances, requests can exceed the per-process limit; use sticky sessions or replace it with a shared store if strict global limits are required.
- **Health check**: expose/use `GET /api/health` for load balancer or platform health checks.
- **Graceful shutdown**: the server handles `SIGINT` and `SIGTERM` by closing the HTTP server and disconnecting Mongoose; ensure the hosting platform sends termination signals and allows enough drain time.
- **Do not** switch `SSLCOMMERZ_IS_SANDBOX` to `false`/Live mode for this deployment, and do not expose backend secrets through frontend environment variables.

---

## Current Limitations and Planned Improvements

- **Seed script is manual**: `npm run seed` populates demo data on demand and is never run automatically at startup; production deployments should override the default demo passwords with `SEED_*` variables or change them after seeding.
- **No automatic refund execution**: cancelled batches and stock-unavailable payments are marked `refund_pending`; an SSLCommerz refund API workflow is not implemented.
- **No payment IPN/webhook signature endpoint beyond browser callbacks**: current callbacks are validated through gateway APIs, and automated refunds/reconciliation jobs are not present.
- **Notifications are in-app plus best-effort email**: authenticated users can list, mark-read, and mark-all-read in-app notifications through `/api/notifications`. Transactional notification emails are sent through Resend only when `RESEND_API_KEY` is configured (from `NOTIFICATION_FROM_EMAIL` or the default sender); email is optional and delivery failures never break the triggering operation. Password reset and broader user account-management endpoints are not implemented in this backend.
- **No order-level logistics tracking**: dispatch/delivery state is driven by batch status transitions; there is no courier integration or per-order delivery workflow.
- **AI assistant**: stateless conversation, 30-batch context cap, 20-second provider timeout, in-memory rate limiting, and no streaming; live Gemini responses are not verified by automated tests.
- **Messaging/queue infrastructure**: payment, batch, and admin operations run synchronously in HTTP requests; there is no background job queue.
- **External integration verification**: end-to-end SSLCommerz sandbox checkout and live Gemini response checks require real credentials and deployed/running services and are not asserted by the automated suite.
