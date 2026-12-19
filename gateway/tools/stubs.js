// tools/stubs.js
// Product-service dan review-service palsu dengan data tetap, untuk berlatih dan menguji
// tanpa MySQL dan MongoDB. Bentuk jawabannya sama dengan service asli.
//
// node tools/stubs.js (product di 3000, review di 3002)

import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { createLogger } from '../logger.js';

const PRODUCTS = [
  { id: 1, name: 'Earbud Bluetooth TWS', description: 'Earbud nirkabel dengan casing pengisi daya', price: '299000.00', stock: 30 },
  { id: 2, name: 'Power Bank 10000 mAh', description: 'Pengisian cepat dengan port USB-C', price: '199000.00', stock: 12 },
  { id: 3, name: 'Mouse Wireless Ergonomis', description: 'Mouse nirkabel nyaman untuk penggunaan sehari-hari', price: '149000.00', stock: 50 },
];

const REVIEWS = {
  1: [
    { id: 'r1', product_id: 1, user_id: 1, rating: 5, comment: 'Suara jernih dan nyaman dipakai', created_at: '2026-11-01T08:00:00Z' },
    { id: 'r2', product_id: 1, user_id: 2, rating: 4, comment: 'Baterai cukup awet', created_at: '2026-11-02T08:00:00Z' },
  ],
  2: [
    { id: 'r3', product_id: 2, user_id: 2, rating: 5, comment: 'Pengisian cepat dan praktis dibawa', created_at: '2026-11-03T08:00:00Z' },
  ],
  3: [],
};

const summarize = (list) => ({
  average_rating: list.length
    ? list.reduce((sum, item) => sum + item.rating, 0) / list.length
    : 0,
  total_reviews: list.length,
});

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function logged(name, handler, verbose) {
  if (!verbose) return handler;
  const log = createLogger({ service: name });
  return (req, res) => {
    const started = performance.now();
    res.on('close', () => {
      log[req.url === '/health' ? 'debug' : 'info']('request selesai', {
        requestId: req.headers['x-request-id'],
        method: req.method,
        path: req.url,
        status: res.statusCode,
        ms: Math.round(performance.now() - started),
      });
    });
    handler(req, res);
  };
}

function productService(req, res) {
  const { pathname } = new URL(req.url, 'http://stub');

  if (req.method === 'GET' && pathname === '/health') {
    return sendJson(res, 200, { status: 'ok', service: 'product-service' });
  }

  if (req.method !== 'GET') {
    return sendJson(res, 405, { message: 'Method tidak didukung stub' });
  }

  if (pathname === '/products') {
    return sendJson(res, 200, { message: 'Berhasil', data: PRODUCTS });
  }

  const found = /^\/products\/(\d+)$/.exec(pathname);
  if (!found) {
    return sendJson(res, 404, { message: 'Rute tidak ditemukan' });
  }

  const product = PRODUCTS.find((item) => item.id === Number(found[1]));
  if (!product) {
    return sendJson(res, 404, { message: 'Produk tidak ditemukan' });
  }

  return sendJson(res, 200, { message: 'Berhasil', data: product });
}

function reviewService(req, res) {
  const { pathname } = new URL(req.url, 'http://stub');

  if (req.method === 'GET' && pathname === '/health') {
    return sendJson(res, 200, { status: 'ok', service: 'review-service' });
  }

  const found = /^\/reviews\/product\/(\d+)$/.exec(pathname);

  if (req.method !== 'GET' || !found) {
    return sendJson(res, 404, { message: 'Rute tidak ditemukan' });
  }

  const list = REVIEWS[found[1]] ?? [];
  return sendJson(res, 200, {
    message: 'Berhasil',
    data: {
      summary: summarize(list),
      reviews: list,
    },
  });
}

function listen(server, port, name) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      reject(new Error(`Could not start ${name} stub on port ${port}: ${error.message}`, { cause: error }));
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };

    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port);
  });
}

function stopServer(server) {
  if (!server.listening) return Promise.resolve();

  server.closeAllConnections();
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

export async function startStubs({ productPort = 3000, reviewPort = 3002, verbose = true } = {}) {
  const servers = [
    { name: 'product', server: http.createServer(logged('product', productService, verbose)), port: productPort },
    { name: 'review', server: http.createServer(logged('review', reviewService, verbose)), port: reviewPort },
  ];

  const results = await Promise.allSettled(
    servers.map(({ server, port, name }) => listen(server, port, name))
  );
  const failure = results.find((result) => result.status === 'rejected');

  if (failure) {
    await Promise.all(servers.map(({ server }) => stopServer(server)));
    throw failure.reason;
  }

  return {
    stop: () => Promise.all(servers.map(({ server }) => stopServer(server))),
  };
}

async function stubsAlreadyRunning(productPort, reviewPort) {
  const [productResponse, reviewResponse] = await Promise.all([
    fetch(`http://127.0.0.1:${productPort}/products`, {
      signal: AbortSignal.timeout(1000),
    }),
    fetch(`http://127.0.0.1:${reviewPort}/reviews/product/1`, {
      signal: AbortSignal.timeout(1000),
    }),
  ]);
  if (!productResponse.ok || !reviewResponse.ok) return false;

  const [productResult, reviewResult] = await Promise.all([
    productResponse.json(),
    reviewResponse.json(),
  ]);

  return productResult.data?.[0]?.name === PRODUCTS[0].name
    && reviewResult.data?.reviews?.[0]?.id === 'r1';
}

const isMainModule = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  const productPort = Number(process.env.PRODUCT_PORT ?? 3000);
  const reviewPort = Number(process.env.REVIEW_PORT ?? 3002);

  startStubs({ productPort, reviewPort })
    .then(() => {
      console.log(`Stub product di :${productPort}, stub review di :${reviewPort}`);
    })
    .catch(async (error) => {
      if (error.cause?.code === 'EADDRINUSE') {
        try {
          if (await stubsAlreadyRunning(productPort, reviewPort)) {
            console.log(`Stub product di :${productPort} dan stub review di :${reviewPort} sudah berjalan.`);
            return;
          }
        } catch (probeError) {
          console.error(`Gagal memeriksa stub yang sudah berjalan: ${probeError.message}`);
        }
      }

      console.error(`Stub gagal dijalankan: ${error.message}`);
      process.exitCode = 1;
    });
}