
import express from 'express';
import cors from 'cors';
import { createProxyMiddleware } from 'http-proxy-middleware';

const app = express();

app.use(cors());

const serviceUrls = {
  products:
    process.env.PRODUCT_URL ||
    process.env.PRODUCT_SERVICE_URL ||
    'http://localhost:3000',
  carts:
    process.env.CART_URL ||
    process.env.CART_SERVICE_URL ||
    'http://localhost:3001',
  reviews:
    process.env.REVIEW_URL ||
    process.env.REVIEW_SERVICE_URL ||
    'http://localhost:3002',
  orders: process.env.ORDER_URL || process.env.ORDER_SERVICE_URL || 'http://localhost:3003',
};

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'gateway' });
});

app.get('/catalog', async (_req, res) => {
  let productResponse;
  try {
    productResponse = await fetch(`${serviceUrls.products}/products`);
  } catch (error) {
    return res.status(503).json({
      message: 'Product service tidak dapat dihubungi, coba lagi nanti',
      error: error.message,
    });
  }

  if (!productResponse.ok) {
    return res.status(502).json({
      message: 'Product service mengembalikan error',
      status: productResponse.status,
    });
  }

  let productResult;
  try {
    productResult = await productResponse.json();
  } catch (error) {
    return res.status(502).json({
      message: 'Product service returned an invalid response',
      error: error.message,
    });
  }

  if (
    !productResult ||
    typeof productResult !== 'object' ||
    !Array.isArray(productResult.data) ||
    productResult.data.some(
      (product) => !product || typeof product !== 'object' || Array.isArray(product)
    )
  ) {
    return res.status(502).json({
      message: 'Product service returned an invalid product list',
    });
  }

  const products = await Promise.all(
    productResult.data.map(async (product) => {
      if (product.id === undefined || product.id === null) {
        console.warn('Product has no id; catalog rating will be unavailable');
        return { ...product, rating: null };
      }

      try {
        const reviewResponse = await fetch(
          `${serviceUrls.reviews}/reviews/product/${product.id}`
        );
        if (!reviewResponse.ok) {
          throw new Error(`Review service returned status ${reviewResponse.status}`);
        }

        const reviewResult = await reviewResponse.json();
        if (
          typeof reviewResult.average_rating !== 'number' ||
          typeof reviewResult.total_reviews !== 'number'
        ) {
          throw new Error('Review service returned an invalid rating summary');
        }

        return {
          ...product,
          rating: {
            average_rating: reviewResult.average_rating,
            total_reviews: reviewResult.total_reviews,
          },
        };
      } catch (error) {
        console.warn(`Could not load reviews for product ${product.id}: ${error.message}`);
        return { ...product, rating: null };
      }
    })
  );

  res.json({ data: products });
});

const routes = {
  '/products': serviceUrls.products,
  '/carts': serviceUrls.carts,
  '/reviews': serviceUrls.reviews,
  '/orders': serviceUrls.orders,
};

for (const [path, target] of Object.entries(routes)) {
  app.use(
    createProxyMiddleware({
      target,
      changeOrigin: true,
      pathFilter: path,
    })
  );
}

const port = Number(process.env.PORT || 8080);
const server = app.listen(port, '0.0.0.0', () => {
  console.log(`Gateway berjalan di http://localhost:${port}`);
});

server.on('error', (error) => {
  console.error(`Gateway gagal berjalan: ${error.message}`);
  process.exitCode = 1;
});
