import cors from 'cors'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import { createProxyMiddleware, fixRequestBody } from 'http-proxy-middleware'
import { authenticate, login, rejectUnauthenticated } from './auth.js'
import { authorize } from './policy.js'

const PORT = Number(process.env.PORT ?? 8080)
const PRODUCT_URL =
  process.env.PRODUCT_URL || process.env.PRODUCT_SERVICE_URL || 'http://localhost:3000'
const CART_URL =
  process.env.CART_URL || process.env.CART_SERVICE_URL || 'http://localhost:3001'
const REVIEW_URL =
  process.env.REVIEW_URL || process.env.REVIEW_SERVICE_URL || 'http://localhost:3002'
const ORDER_URL =
  process.env.ORDER_URL || process.env.ORDER_SERVICE_URL || 'http://localhost:3003'

const app = express()
app.use(cors())

// Login dan profil dijawab oleh gateway sendiri, bukan diteruskan ke service.
const loginLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: Number(process.env.LOGIN_LIMIT ?? 10),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Terlalu banyak percobaan login, coba lagi sebentar lagi' },
})

app.post('/auth/login', loginLimiter, express.json(), login)
app.get('/auth/me', authenticate, (req, res) => {
  if (!req.user) return rejectUnauthenticated(req, res)
  res.json({ message: 'Berhasil mengambil profil', data: req.user })
})

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'gateway' })
})

app.get('/catalog', async (_req, res) => {
  let productResponse
  try {
    productResponse = await fetch(`${PRODUCT_URL}/products`)
  } catch (error) {
    return res.status(503).json({
      message: 'Product service tidak dapat dihubungi, coba lagi nanti',
      error: error.message,
    })
  }

  if (!productResponse.ok) {
    return res.status(502).json({
      message: 'Product service mengembalikan error',
      status: productResponse.status,
    })
  }

  let productResult
  try {
    productResult = await productResponse.json()
  } catch (error) {
    return res.status(502).json({
      message: 'Product service returned an invalid response',
      error: error.message,
    })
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
    })
  }

  const products = await Promise.all(
    productResult.data.map(async (product) => {
      if (product.id === undefined || product.id === null) {
        console.warn('Product has no id; catalog rating will be unavailable')
        return { ...product, rating: null }
      }

      try {
        const reviewResponse = await fetch(
          `${REVIEW_URL}/reviews/product/${product.id}`
        )
        if (!reviewResponse.ok) {
          throw new Error(`Review service returned status ${reviewResponse.status}`)
        }

        const reviewResult = await reviewResponse.json()
        if (
          typeof reviewResult.average_rating !== 'number' ||
          typeof reviewResult.total_reviews !== 'number'
        ) {
          throw new Error('Review service returned an invalid rating summary')
        }

        return {
          ...product,
          rating: {
            average_rating: reviewResult.average_rating,
            total_reviews: reviewResult.total_reviews,
          },
        }
      } catch (error) {
        console.warn(`Could not load reviews for product ${product.id}: ${error.message}`)
        return { ...product, rating: null }
      }
    })
  )

  res.json({ data: products })
})

// Semua request lainnya: baca token, lalu periksa aturan akses.
app.use(authenticate)
app.use(authorize)

app.use((req, _res, next) => {
  delete req.headers.authorization
  delete req.headers['x-user-id']
  delete req.headers['x-user-role']

  if (req.user) {
    req.headers['x-user-id'] = String(req.user.id)
    req.headers['x-user-role'] = req.user.role
  }

  next()
})

function forwardParsedBody(proxyReq, req) {
  // Jika gateway sudah membaca body untuk pemeriksaan akses, kirim ulang ke service.
  fixRequestBody(proxyReq, req)
}

const routes = {
  '/products': PRODUCT_URL,
  '/carts': CART_URL,
  '/reviews': REVIEW_URL,
  '/orders': ORDER_URL,
}

for (const [path, target] of Object.entries(routes)) {
  app.use(
    createProxyMiddleware({
      target,
      changeOrigin: true,
      pathFilter: path,
      on: { proxyReq: forwardParsedBody },
    }),
  )
}

app.use((error, req, res, next) => {
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Body request harus berupa JSON yang valid' })
  }

  console.error(error)
  res.status(500).json({ message: 'Terjadi kesalahan di gateway' })
})

const server = app.listen(PORT, () => {
  console.log(`Gateway di http://localhost:${PORT}`)
})

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(
      `Port ${PORT} sudah digunakan. Hentikan layanan yang memakai port tersebut atau jalankan dengan PORT=8081.`
    )
  } else {
    console.error(`Gateway gagal berjalan: ${error.message}`)
  }
  process.exitCode = 1
})