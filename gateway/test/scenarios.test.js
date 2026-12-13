import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createChaos } from '../tools/chaos.js'
import { startStubs } from '../tools/stubs.js'

const gatewayDir = fileURLToPath(new URL('../', import.meta.url))
const gatewayPort = 18080
const gatewayUrl = `http://127.0.0.1:${gatewayPort}`
const productChaosPort = 4100
const reviewChaosPort = 4102

async function waitForGateway(child) {
  const deadline = Date.now() + 5000
  let lastError

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Gateway exited with code ${child.exitCode}`)
    }

    try {
      const response = await fetch(`${gatewayUrl}/health`)
      if (response.ok) return
    } catch (error) {
      lastError = error
    }

    await sleep(50)
  }

  throw new Error(`Gateway did not become ready: ${lastError?.message ?? 'timeout'}`)
}

async function withGateway(run) {
  const stubs = await startStubs({ productPort: 4000, reviewPort: 4002 })
  const productChaos = createChaos({
    target: 'http://127.0.0.1:4000',
    port: productChaosPort,
  })
  const reviewChaos = createChaos({
    target: 'http://127.0.0.1:4002',
    port: reviewChaosPort,
  })
  let child

  try {
    await Promise.all([productChaos.start(), reviewChaos.start()])
    child = spawn(process.execPath, ['index.js'], {
      cwd: gatewayDir,
      env: {
        ...process.env,
        PORT: String(gatewayPort),
        JWT_SECRET: 'test-secret-only',
        PRODUCT_URL: `http://127.0.0.1:${productChaosPort}`,
        REVIEW_URL: `http://127.0.0.1:${reviewChaosPort}`,
        CART_URL: 'http://127.0.0.1:4001',
        ORDER_URL: 'http://127.0.0.1:4003',
        PROXY_TIMEOUT_MS: '500',
        UPSTREAM_TIMEOUT_MS: '250',
        UPSTREAM_RETRIES: '1',
        RETRY_BASE_MS: '5',
        RETRY_CAP_MS: '10',
        UPSTREAM_BUDGET_MS: '800',
        STALE_MAX_MS: '60000',
        BREAKER_THRESHOLD: '3',
        BREAKER_RESET_MS: '700',
      },
      stdio: 'ignore',
    })
    await waitForGateway(child)

    const api = {
      request: async (method, path, body, headers = {}) => {
        const response = await fetch(`${gatewayUrl}${path}`, {
          method,
          headers: {
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...headers,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
        const text = await response.text()
        return {
          status: response.status,
          headers: response.headers,
          body: text ? JSON.parse(text) : null,
        }
      },
      get: (path, headers) => api.request('GET', path, undefined, headers),
      login: async (username, password = 'rahasia123') => {
        const response = await api.request('POST', '/auth/login', { username, password })
        assert.equal(response.status, 200)
        return response.body.data.token
      },
    }

    await run(api, { productChaos, reviewChaos })
  } finally {
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve))
      child.kill()
      await Promise.race([exited, sleep(2000)])
      if (child.exitCode === null) child.kill('SIGKILL')
    }
    await Promise.all([
      productChaos.stop(),
      reviewChaos.stop(),
      stubs.stop(),
    ])
  }
}

describe('gateway process', () => {
  it('starts and reports healthy', () => withGateway(async (api) => {
    const response = await api.get('/health')
    assert.equal(response.status, 200)
    assert.equal(response.body.status, 'ok')
  }))

  it('proxies a public product request to the stub', () => withGateway(async (api) => {
    const response = await api.get('/products/1')
    assert.equal(response.status, 200)
    assert.equal(response.body.data.name, 'Earbud Bluetooth TWS')
  }))

  it('preserves query strings when proxying', () => withGateway(async (api) => {
    const response = await api.get('/products/1?source=test')
    assert.equal(response.status, 200)
    assert.equal(response.body.data.id, 1)
  }))

  it('returns a gateway 404 for an unknown route', () => withGateway(async (api) => {
    const response = await api.get('/not-a-route')
    assert.equal(response.status, 404)
  }))

  it('returns 502 when the upstream connection is dropped', () => withGateway(async (api, { productChaos }) => {
    productChaos.set({ mode: 'drop' })
    const response = await api.get('/products/1')
    assert.equal(response.status, 502)
    assert.match(response.body.message, /product-service sedang bermasalah/)
  }))
})

describe('proxy circuit breaker', () => {
  it('returns 504 when a service exceeds the proxy timeout', () => withGateway(async (api, { productChaos }) => {
    productChaos.set({ mode: 'slow', delayMs: 900 })
    const response = await api.get('/products/1')
    assert.equal(response.status, 504)
    assert.match(response.body.message, /terlalu lama menjawab/)
  }))

  it('opens after three consecutive failures and stops touching the service', () =>
    withGateway(async (api, { productChaos }) => {
      productChaos.set({ mode: 'drop' })
      for (let index = 0; index < 3; index++) {
        assert.equal((await api.get('/products/1')).status, 502)
      }
      assert.equal(productChaos.hits(), 3)

      const response = await api.get('/products/1')
      assert.equal(response.status, 503)
      assert.ok(Number(response.headers.get('retry-after')) >= 1)
      assert.match(response.body.message, /sedang tidak tersedia/)

      for (let index = 0; index < 5; index++) {
        await api.get('/products/1')
      }
      assert.equal(productChaos.hits(), 3)
    }))

  it('allows one request through after the reset interval', () =>
    withGateway(async (api, { productChaos }) => {
      productChaos.set({ mode: 'drop' })
      for (let index = 0; index < 3; index++) {
        assert.equal((await api.get('/products/1')).status, 502)
      }
      assert.equal((await api.get('/products/1')).status, 503)

      productChaos.set({ mode: 'ok' })
      await sleep(750)
      const response = await api.get('/products/1')
      assert.equal(response.status, 200)
      assert.equal(response.body.data.id, 1)
      assert.equal(productChaos.hits(), 1)
    }))
})

describe('catalog aggregation', () => {
  it('combines products with review summaries', () => withGateway(async (api) => {
    const response = await api.get('/catalog')
    assert.equal(response.status, 200)
    assert.equal(response.body.data[0].rating.average_rating, 4.5)
    assert.deepEqual(response.body.meta, { stale: false, degraded: [] })
  }))

  it('returns products with null ratings when review service is down', () =>
    withGateway(async (api, { reviewChaos }) => {
      reviewChaos.set({ mode: 'drop' })
      const response = await api.get('/catalog')
      assert.equal(response.status, 200)
      assert.equal(response.body.data[0].rating, null)
      assert.deepEqual(response.body.meta.degraded, ['review-service'])
    }))

  it('serves the last good product list as stale data during an outage', () =>
    withGateway(async (api, { productChaos }) => {
      const healthy = await api.get('/catalog')
      assert.equal(healthy.status, 200)
      productChaos.set({ mode: 'drop' })

      const response = await api.get('/catalog')
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('x-cache'), 'stale')
      assert.equal(response.body.meta.stale, true)
      assert.equal(response.body.data.length, healthy.body.data.length)
    }))

  it('returns an upstream error when no stale product list exists', () =>
    withGateway(async (api, { productChaos }) => {
      productChaos.set({ mode: 'drop' })
      const response = await api.get('/catalog')
      assert.equal(response.status, 502)
      assert.match(response.body.message, /product-service sedang bermasalah/)
    }))
})

describe('gateway authentication and circuit status', () => {
  it('rejects circuit status access without authentication', () => withGateway(async (api) => {
    const response = await api.get('/health/circuits')
    assert.equal(response.status, 401)
  }))

  it('denies circuit status access to a customer', () =>
    withGateway(async (api) => {
      const token = await api.login('budi')
      const response = await api.get('/health/circuits', { Authorization: `Bearer ${token}` })
      assert.equal(response.status, 403)
    }))

  it('allows an admin to inspect the circuit snapshots', () =>
    withGateway(async (api) => {
      const token = await api.login('admin')
      const response = await api.get('/health/circuits', { Authorization: `Bearer ${token}` })
      assert.equal(response.status, 200)
      assert.ok(Array.isArray(response.body.data))
      assert.ok(response.body.data.some((circuit) => circuit.name === 'product-service'))
    }))
})