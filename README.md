<p align="center">
  <img src="https://capsule-render.vercel.app/api?type=rect&color=0:0F172A,100:1D4ED8&height=190&section=header&text=Enterprise%20E-Commerce%20Platform&fontSize=34&fontColor=FFFFFF&fontAlignY=40&desc=An%20HTTP-based%20microservices%20reference%20implementation&descAlignY=66&descSize=15" alt="Enterprise E-Commerce Platform banner" width="100%">
</p>

<p align="center">
  <strong>A portfolio-ready e-commerce system built from independently deployable services.</strong>
</p>

<p align="center">
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-Express-339933?logo=nodedotjs&logoColor=white" alt="Node.js and Express"></a>
  <a href="https://laravel.com/"><img src="https://img.shields.io/badge/PHP-Laravel-FF2D20?logo=laravel&logoColor=white" alt="PHP and Laravel"></a>
  <a href="https://www.python.org/"><img src="https://img.shields.io/badge/Python-Flask-3776AB?logo=python&logoColor=white" alt="Python and Flask"></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-Vite-61DAFB?logo=react&logoColor=black" alt="React and Vite"></a>
  <a href="https://docs.docker.com/compose/"><img src="https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white" alt="Docker Compose"></a>
</p>

An educational e-commerce project demonstrating service boundaries, HTTP-based service-to-service communication, API aggregation, and service-owned databases. The platform includes a React storefront, an API Gateway, and four backend services.

> **Project scope:** This is a learning and portfolio project, not a production-ready commerce platform. See [Design Decisions and Limitations](#design-decisions-and-limitations) before using it beyond local development.

## Table of Contents

- [Architecture](#architecture)
- [Services and Responsibilities](#services-and-responsibilities)
- [Repository Structure](#repository-structure)
- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [Configuration](#configuration)
- [Troubleshooting a fresh clone](#troubleshooting-a-fresh-clone)
- [API Reference](#api-reference)
  - [Gateway](#gateway)
  - [Product Service](#product-service-api)
  - [Cart Service](#cart-service-api)
  - [Review Service](#review-service-api)
  - [Order Service](#order-service-api)
- [Checkout Workflow](#checkout-workflow)
- [Data Model and Persistence](#data-model-and-persistence)
- [Testing](#testing)
- [Design Decisions and Limitations](#design-decisions-and-limitations)
- [Further Documentation](#further-documentation)

## Architecture

The browser-facing UI sends requests to the Gateway. The Gateway proxies service endpoints and provides a catalog aggregation endpoint. Each backend service owns its database; cross-service data is obtained over HTTP rather than by querying another service's database.

```mermaid
flowchart LR
    Browser[Web Browser] --> UI[React + Vite UI]
    UI -->|HTTP| Gateway[API Gateway<br/>Node.js + Express]

    Gateway -->|Proxy: /products| Product[Product Service<br/>Node.js + Express]
    Gateway -->|Proxy: /carts| Cart[Cart Service<br/>Laravel]
    Gateway -->|Proxy: /reviews| Review[Review Service<br/>Python + Flask]
    Gateway -->|Proxy: /orders| Order[Order Service<br/>Laravel]
    Gateway -.->|GET products + rating summaries| Product
    Gateway -.->|GET review summaries| Review

    Product --> ProductDB[(MySQL<br/>product-db)]
    Cart --> CartDB[(PostgreSQL<br/>cart-db)]
    Review --> ReviewDB[(MongoDB<br/>review-db)]
    Order --> OrderDB[(MySQL<br/>order-db)]

    Cart -.->|Validate product| Product
    Review -.->|Validate product on review creation| Product
    Order -.->|Read product details| Product
    Order -.->|Read and clear cart| Cart
```

Solid arrows represent the browser/API path and service-owned persistence. Dashed arrows represent service-to-service HTTP calls.

| Component | Technology | Data store | Local port |
|---|---|---|---:|
| Web UI | React, Vite | — | 5173 (Vite default) |
| API Gateway | Node.js, Express | — | 8080 |
| Product Service | Node.js, Express | MySQL | 3000 |
| Cart Service | Laravel, PHP | PostgreSQL | 3001 |
| Review Service | Python, Flask | MongoDB | 3002 |
| Order Service | Laravel, PHP | MySQL | 3003 |

The UI is not a Docker Compose service; run it separately as described in [Quick Start](#quick-start).
The Gateway is published on port `8080`; backend services are published on `localhost:3200`–`localhost:3203` for local health monitoring and diagnostics. Service-to-service traffic still uses the internal Compose ports listed above.

## Services and Responsibilities

| Service | Responsibilities |
|---|---|
| **API Gateway** | Routes `/products`, `/carts`, `/reviews`, and `/orders` to their respective services. `GET /catalog` combines Product Service results with Review Service rating summaries. |
| **Product Service** | Owns the product catalog, including product details, price, stock, and image data. Provides product CRUD endpoints and is queried by Cart, Review, and Order services. |
| **Cart Service** | Owns per-user cart items. Validates products with Product Service when adding an item, and supports retrieving, updating, removing, and clearing a cart. |
| **Review Service** | Owns product reviews and their rating summaries. Validates the referenced product with Product Service when a review is created. |
| **Order Service** | Checks out a user's cart, reads product details, validates product availability and stock, stores the order and item snapshots transactionally, and requests that Cart Service clear the cart. It also exposes order lookup and a simulated payment status transition. |
| **Web UI** | React storefront that uses the Gateway for the catalog and service APIs for product, cart, review, and order workflows. |

## Repository Structure

```text
enterprise001/
├── cart-service/       # Laravel cart API, migrations, and tests
├── docs/               # Operational and Docker verification notes
├── ecommerce-ui/       # React + Vite storefront
├── gateway/            # Express API Gateway and catalog aggregation
├── insomnia/           # Insomnia request collection
├── order-service/      # Laravel order API, migrations, and tests
├── product-service/    # Express product API and MySQL initialization
├── review-service/     # Flask review API and MongoDB integration
├── docker-compose.yml  # Backend services and their databases
└── README.md
```

## Prerequisites

- Git
- Docker Desktop (Windows/macOS) or Docker Engine and the Docker Compose plugin (Linux)
- Node.js 22.12+ and npm, only if you want to run the web UI outside Docker
- PHP 8.3+ and Composer, only if you want to run Order Service tests locally

No PHP, Composer, Python, or database installation is needed for the default Docker setup. Ensure Docker is running before using Compose. Docker builds and runs the Gateway, four backend services, and four databases from the checked-in dependency lockfiles. The root and service `.env` files are optional for this default setup; Compose supplies the local development settings.

## Quick Start

The following steps work on Windows, macOS, and Linux. On Windows, run commands in PowerShell; use the PowerShell alternatives shown where shell syntax differs.

### 1. Clone the repository

```bash
git clone https://github.com/satzcd/enterprise001.git
cd enterprise001
```

### 2. Build and start the backend stack

```bash
docker compose up --build -d
```

On the first run, Compose builds all service images, creates the databases, initializes the product database with sample products, and runs the Laravel migrations. Product sample data is loaded only when the product database volume is first created; Laravel migrations run when their service containers start. The first build needs an internet connection to download base images and dependencies.

The Gateway is available at `http://localhost:8080`. Check container status and follow logs with:

```bash
docker compose ps
docker compose logs -f
```

The database containers have Compose health checks. Application containers do not define Docker health checks, so `Up` indicates that a container is running, not that every dependency-backed API request has already succeeded. Verify the Gateway directly:

```bash
curl -i http://localhost:8080/health
curl -i http://localhost:8080/catalog
```

You should receive a successful health response and a catalog response. To diagnose a service that is not running, inspect its logs with `docker compose logs <service-name>` (for example, `docker compose logs review-service`).

### 3. Run the web UI (optional)

In another terminal, install the exact versions from the committed npm lockfile and create the local environment file from the provided template:

```bash
cd ecommerce-ui
cp .env.example .env   # PowerShell: Copy-Item .env.example .env
npm ci
npm run dev
```

Open the URL printed by Vite (typically `http://localhost:5173`). The template points the UI at the Gateway on `http://localhost:8080`. In PowerShell, run `Set-Location ecommerce-ui` before copying the file.

### 4. Change the Gateway host port (optional)

The Compose file publishes the Gateway on host port `8080` by default. To use another host port, create a root `.env` file containing, for example:

```dotenv
GATEWAY_PORT=8081
```

Then recreate the Gateway:

```bash
docker compose up -d --force-recreate gateway
```

If running the UI, update `VITE_GATEWAY_URL` in `ecommerce-ui/.env` to match, for example `http://localhost:8081`.

### 5. Stop the stack

Stop containers without deleting database data:

```bash
docker compose stop
```

Start the stopped containers again with `docker compose start`. To remove containers and the Compose network while retaining named volumes, use `docker compose down`. **Do not use `docker compose down -v` unless you intend to delete all persisted database data.**

## Configuration

### Compose and local UI

| Variable | Used by | Default / purpose |
|---|---|---|
| `GATEWAY_PORT` | Root Compose file | Host port published for the Gateway; defaults to `8080`. Set in the root `.env` file. |
| `PRODUCT_URL` | Gateway | Product Service URL inside Compose: `http://product-service:3000`. |
| `CART_URL` | Gateway | Cart Service URL inside Compose: `http://cart-service:3001`. |
| `REVIEW_URL` | Gateway | Review Service URL inside Compose: `http://review-service:3002`. |
| `ORDER_URL` | Gateway | Order Service URL inside Compose: `http://order-service:3003`. |
| `VITE_GATEWAY_URL` | Web UI | Gateway URL used by the browser; defaults to `http://localhost:8080` in `.env.example`. |

When running the Gateway outside Compose, it also accepts `PRODUCT_SERVICE_URL`, `CART_SERVICE_URL`, `REVIEW_SERVICE_URL`, and `ORDER_SERVICE_URL` as aliases for the corresponding `*_URL` variables.

### Service-specific settings

The root Compose file supplies database connection settings and inter-service URLs to each backend. Service-level `.env.example` files are intended as templates for local development:

- Product Service: `product-service/.env.example` (`DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`)
- Cart Service: `cart-service/.env.example` (Laravel and PostgreSQL settings)
- Review Service: `review-service/.env.example` (Flask and MongoDB settings)
- Order Service: `order-service/.env.example` (Laravel, MySQL, and dependency URLs)

Order Service's key settings include `APP_ENV`, `APP_DEBUG`, `APP_KEY`, `LOG_CHANNEL`, `DB_CONNECTION`, `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD`, `CART_SERVICE_URL`, and `PRODUCT_SERVICE_URL`.

The Compose file currently uses development credentials and enables Laravel debug mode for Order Service. Do not reuse these credentials or enable debug mode in a production deployment. Keep local `.env` files and real credentials out of version control.

## Troubleshooting a fresh clone

- **Docker command not found or daemon unavailable:** install/start Docker Desktop or Docker Engine with the Compose plugin, then retry `docker compose up --build -d`.
- **Port 8080 is already in use:** set `GATEWAY_PORT=8081` in the root `.env` file and recreate the Gateway as described above.
- **A service fails during startup:** run `docker compose ps` and `docker compose logs <service-name>`. Database initialization can take a short time on the first run; wait for its health check before retrying.
- **You need to discard local database data and reinitialize sample data:** `docker compose down -v` removes all database volumes and is destructive. Only use it when you are certain that the local data can be deleted.

## API Reference

Routes under `/products`, `/carts`, `/reviews`, and `/orders` should be called through the Gateway at `http://localhost:8080`. Service health routes belong to the individual services; the Gateway's own health endpoint is `GET /health`. Laravel API paths are registered without the conventional `/api` prefix in this project.

### Gateway

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Gateway process health response. Does not check dependency readiness. |
| `GET` | `/health/stats` | JSON request, latency, route, and upstream statistics; requires an admin bearer token. |
| `POST` | `/auth/login` | Returns a bearer token after successful login. |
| `GET` | `/metrics` | Prometheus metrics; requires an admin bearer token. |
| `GET` | `/health/circuits` | Circuit breaker state; requires an admin bearer token. |
| `GET` | `/catalog` | Returns products from Product Service with a rating summary from Review Service. |
| Any supported method | `/products...` | Proxies to Product Service. |
| Any supported method | `/carts...` | Proxies to Cart Service. |
| Any supported method | `/reviews...` | Proxies to Review Service. |
| Any supported method | `/orders...` | Proxies to Order Service. |

Example:

```bash
curl -i http://localhost:8080/health
curl -i http://localhost:8080/catalog
```

The catalog response is shaped as `{ "data": [...] }`. Each product includes a `rating` object with `average_rating` and `total_reviews`; the value is `null` when the review summary cannot be loaded. A Product Service connection failure returns `503`, an unsuccessful Product Service response or invalid product payload returns `502`.

The `/metrics` endpoint uses Prometheus text format and reports HTTP request counters and duration histograms, upstream outcomes and retries, circuit breaker state, and gateway uptime. HTTP route labels use normalized paths (for example, `/products/42` is reported as `/products/:id`); unknown routes are grouped under `other`. Monitoring endpoints are excluded from HTTP traffic metrics.

```bash
TOKEN=$(curl -s -X POST http://localhost:8080/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"<admin-password>"}' | jq -r .data.token)
curl -H "Authorization: Bearer $TOKEN" http://localhost:8080/metrics
curl -H "Authorization: Bearer $TOKEN" http://localhost:8080/health/stats
```

The Gateway monitor compares counters and histogram buckets between readings so error-rate and p95 warnings describe the recent interval, not the process lifetime. It requires a local `gateway/.env` file because its npm command loads that file. From the `gateway` directory, create it from the template (`cp .env.example .env`, or `Copy-Item .env.example .env` in PowerShell), then run:

```bash
npm run monitor
npm run monitor -- --interval 5000
npm run monitor -- --once
```

The default interval is 3 seconds; `--interval` is in milliseconds. `--once` takes two readings, prints the second, and exits with code `0` when there are no warnings or `1` when there are warnings. The monitor loads `gateway/.env`, logs in using `MONITOR_USER` and `MONITOR_PASSWORD` (which must identify an admin account), and checks the same service URLs as the gateway (`PRODUCT_URL`, `CART_URL`, `REVIEW_URL`, and `ORDER_URL`). It checks `/up` for Cart Service and `/health` for the other services. `GATEWAY_URL` can override the gateway address.

### Product Service API

Direct base URL: `http://localhost:3200`

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Health check. |
| `GET` | `/products` | List products. Response contains `message` and a `data` array. |
| `GET` | `/products/{id}` | Get a product by ID. |
| `POST` | `/products` | Create a product. |
| `PUT` | `/products/{id}` | Replace product fields. |
| `DELETE` | `/products/{id}` | Delete a product. |

Product create and update requests use JSON fields `name`, `description`, `price`, `stock`, and `image`. The `image` field is required and must be valid Base64 data no larger than 2 MiB.

```bash
curl -i http://localhost:8080/products
curl -i http://localhost:8080/products/1
```

### Cart Service API

Direct base URL: `http://localhost:3201`

| Method | Path | Description |
|---|---|---|
| `GET` | `/up` | Laravel framework health endpoint. |
| `GET` | `/carts/{userId}` | List cart items for a user. |
| `POST` | `/carts` | Add a product to a user's cart. |
| `PUT` | `/carts/items/{id}` | Set a cart item's quantity. |
| `DELETE` | `/carts/items/{id}` | Remove a cart item. |
| `DELETE` | `/carts/{userId}` | Clear a user's cart. |

Add a product to a cart (the product must exist):

```bash
curl -i -X POST http://localhost:8080/carts \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -d '{"user_id":10002,"product_id":1,"quantity":2}'
```

Update quantity and retrieve the user's cart:

```bash
curl -i http://localhost:8080/carts/10002
# Replace 1 with the cart item ID returned by the add-item request.
curl -i -X PUT http://localhost:8080/carts/items/1 \
  -H "Content-Type: application/json" \
  -d '{"quantity":3}'
```

### Review Service API

Direct base URL: `http://localhost:3202`

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Health check. |
| `GET` | `/reviews/product/{productId}` | List product reviews and return rating summary. |
| `GET` | `/reviews/{reviewId}` | Get a review by its MongoDB ID. |
| `POST` | `/reviews` | Create a review. |
| `PUT` | `/reviews/{reviewId}` | Update a review's rating and/or comment. |
| `DELETE` | `/reviews/{reviewId}` | Delete a review. |

Create a review for an existing product. `rating` must be an integer from 1 to 5; `comment` is optional and limited to 1,000 characters:

```bash
curl -i -X POST http://localhost:8080/reviews \
  -H "Content-Type: application/json" \
  -d '{"product_id":1,"user_id":10002,"rating":5,"comment":"Great value."}'
```

`GET /reviews/product/{productId}` returns `product_id`, `total_reviews`, `average_rating`, and a `reviews` array. The database enforces one review per user and product.

### Order Service API

Direct base URL: `http://localhost:3203`

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Order Service health check. |
| `GET` | `/up` | Laravel framework health endpoint. |
| `POST` | `/orders` | Create an order from the user's current cart. |
| `GET` | `/orders/{id}` | Retrieve order details. |
| `GET` | `/orders/user/{userId}` | List orders for a user. |
| `PATCH` | `/orders/{id}/pay` | Change an order from `PENDING` to `PAID`. |

Supported order statuses are `PENDING` and `PAID`. Filter a user's order list with the optional `status` query parameter.

The following end-to-end example uses the sample product with ID `1`, inserted when the Product database is first initialized. Add an item before checking out:

```bash
curl -i -X POST http://localhost:8080/carts \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -d '{"user_id":10002,"product_id":1,"quantity":1}'
```

Create an order from that cart:

```bash
curl -i -X POST http://localhost:8080/orders \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -d '{"user_id":10002}'
```

Read the order, filter the user's orders, or mark it paid:

```bash
# Replace 1 with the order ID returned by the checkout request.
curl -i http://localhost:8080/orders/1
curl -i "http://localhost:8080/orders/user/10002?status=PENDING"
curl -i -X PATCH http://localhost:8080/orders/1/pay \
  -H "Accept: application/json"
```

The payment endpoint only changes the order status; payment-provider integration is out of scope.

#### Order responses and errors

| HTTP status | Meaning |
|---:|---|
| `200` | Request succeeded. |
| `201` | Order created. |
| `404` | Order or requested resource not found. |
| `409` | Business conflict, such as an empty cart, unavailable product, insufficient stock, or invalid status transition. |
| `422` | Request validation failed, including a missing `user_id` or invalid status filter. |
| `503` | Cart Service or Product Service is unavailable. |
| `500` | Unexpected internal error. |

For example, an empty body is rejected because `user_id` is required:

```bash
curl -i -X POST http://localhost:8080/orders \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -d '{}'
```

An empty cart or insufficient product stock causes `409 Conflict`. If a dependency cannot be reached during checkout, Order Service returns `503 Service Unavailable` and logs the dependency failure.

## Checkout Workflow

1. The client submits `POST /orders` with a `user_id`.
2. Order Service retrieves the user's cart from Cart Service.
3. It requests product details from Product Service and validates each product and its available stock.
4. It calculates line subtotals and the order total.
5. It stores the order and order items in a database transaction. Product names and unit prices are captured as snapshots.
6. After the order is committed, Order Service asks Cart Service to clear the user's cart.

If checkout fails before the order transaction commits, the database transaction is rolled back. If clearing the cart fails after the order is saved, the order is retained and the failure is logged.

## Data Model and Persistence

Each service uses its own database and named Compose volume:

| Service | Database | Compose volume |
|---|---|---|
| Product Service | MySQL (`product-db`) | `product-db-data` |
| Cart Service | PostgreSQL (`cartdb`) | `cart-db-data` |
| Review Service | MongoDB (`reviewdb`) | `review-db-data` |
| Order Service | MySQL (`orderdb`) | `order-db-data` |

The main Order Service tables are:

- **`orders`**: `id`, `user_id`, `status`, `total_amount`, `created_at`, `updated_at`
- **`order_items`**: `id`, `order_id`, `product_id`, `product_name`, `unit_price`, `quantity`, `subtotal`

Order items store product name and price snapshots so historical order details remain consistent if catalog data changes later. The order and its items are written within a database transaction. Services do not read or write another service's database directly.

## Testing

Run Order Service's PHPUnit suite locally from its directory. Install development dependencies first; the production Docker image intentionally omits them:

```bash
cd order-service
composer install
php artisan test
```

The Product Service also defines a Node.js test script:

```bash
cd product-service
npm install
npm test
```

For manual API checks, use `curl`, Postman, or the [Insomnia collection](insomnia/Order-Service-Insomnia.json). Additional Docker verification notes are available in [docs/DOCKER-VERIFICATION.md](docs/DOCKER-VERIFICATION.md).

## Design Decisions and Limitations

- Each microservice owns its data store; all inter-service communication uses HTTP APIs.
- Order Service separates HTTP handling from checkout business logic and uses service clients for Cart and Product dependencies.
- Checkout persists the order and line items transactionally and records product name and price snapshots.
- Cart clearing happens after the order is persisted. A failure to clear the cart is logged; it does not roll back an already committed order.
- There is no message broker or distributed transaction mechanism.
- Authentication and authorization are not implemented.
- Payment is simulated by changing the order status; no real payment integration is included.
- Product stock is validated during checkout but is not decremented.
- Order cancellation is not implemented.
- Compose credentials and debug settings are for local development only and must not be used as production configuration.

## Further Documentation

- [Docker verification guide](docs/DOCKER-VERIFICATION.md)
- [Order Service documentation](order-service/README.md)
- [Cart Service documentation](cart-service/README.md)
- [Insomnia Order Service collection](insomnia/Order-Service-Insomnia.json)
- [Project repository](https://github.com/satzcd/enterprise001)
