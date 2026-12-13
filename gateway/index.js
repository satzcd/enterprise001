import cors from 'cors'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import { fixRequestBody } from 'http-proxy-middleware'
import { authenticate, login, rejectUnauthenticated } from './auth.js'
import { catalog } from './catalog.js'
import { config } from './config.js'
import { sendFailure } from './failures.js'
import { authorize } from './policy.js'
import { serviceProxy } from './proxy.js'
import { upstreams } from './upstream.js'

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

// Semua request lainnya: baca token, lalu periksa aturan akses.
app.use(authenticate)
app.use(authorize)

// Keadaan semua circuit breaker, khusus admin (aturannya ada di policy.js).
app.get('/health/circuits', (req, res) => {
  res.json({
    message: 'Berhasil',
    data: Object.values(upstreams).map((upstream) => upstream.breaker.snapshot()),
  });
});

// Endpoint gabungan yang dikerjakan gateway sendiri.
app.use(catalog)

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

function forwardIdentity(proxyReq, req) {
  // Jika gateway sudah membaca body untuk pemeriksaan akses, kirim ulang ke service.
  fixRequestBody(proxyReq, req)
}

// Path di sebelah kiri diteruskan ke service di sebelah kanan (lihat config.js).
const routes = {
  '/products': 'product',
  '/carts': 'cart',
  '/reviews': 'review',
  '/orders': 'order',
}

for (const [path, service] of Object.entries(routes)) {
  app.use(serviceProxy({ path, service, forwardIdentity }))
}

app.use((error, req, res, next) => {
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Body request harus berupa JSON yang valid' })
  }

  if (sendFailure(res, error)) return

  console.error(error)
  res.status(500).json({ message: 'Terjadi kesalahan di gateway' })
})

const server = app.listen(config.port, () => {
  console.log(`Gateway di http://localhost:${config.port}`)
})

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(
      `Port ${config.port} sudah digunakan. Hentikan layanan yang memakai port tersebut atau jalankan dengan PORT=8081.`
    )
  } else {
    console.error(`Gateway gagal berjalan: ${error.message}`)
  }
  process.exitCode = 1
})