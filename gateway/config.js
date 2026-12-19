// config.js
// Semua angka pengaturan ada di satu tempat, dan bisa diubah lewat environment variable.

function readNumberEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;

  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export const config = {
  // Catatan paling rendah yang ditulis: debug, info, warn, atau error.
  logLevel: process.env.LOG_LEVEL ?? 'info',
  port: readNumberEnv('PORT', 8080),

  // Alamat service. Kuncinya dipakai oleh proxy, breaker, dan pesan error.
  services: {
    product: {
      name: 'product-service',
      url: process.env.PRODUCT_URL ?? 'http://localhost:3200',
    },
    cart: {
      name: 'cart-service',
      url: process.env.CART_URL ?? 'http://localhost:3201',
      healthPath: '/up',
    },
    review: {
      name: 'review-service',
      url: process.env.REVIEW_URL ?? 'http://localhost:3202',
    },
    order: {
      name: 'order-service',
      url: process.env.ORDER_URL ?? 'http://localhost:3203',
    },
  },

  // Batas diam saat request diteruskan apa adanya oleh proxy (ms).
  proxyTimeoutMs: readNumberEnv('PROXY_TIMEOUT_MS', 3000),

  // Batas dan jeda untuk panggilan service internal.
  upstreamTimeoutMs: readNumberEnv('UPSTREAM_TIMEOUT_MS', 3000),
  retries: readNumberEnv('UPSTREAM_RETRIES', 2),
  retryBaseMs: readNumberEnv('RETRY_BASE_MS', 100),
  retryCapMs: readNumberEnv('RETRY_CAP_MS', 1000),
  budgetMs: readNumberEnv('UPSTREAM_BUDGET_MS', 10000),
  staleMaxMs: readNumberEnv('STALE_MAX_MS', 60_000),
  breakerThreshold: readNumberEnv('BREAKER_THRESHOLD', 5),
  breakerResetMs: readNumberEnv('BREAKER_RESET_MS', 10_000),
};