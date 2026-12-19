import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createChaos } from '../tools/chaos.js'
import { startStubs } from '../tools/stubs.js'

const gatewayDir = fileURLToPath(new URL('../', import.meta.url))

async function freePort() {
  const server = createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
  return port
}

async function waitForGateway(child, gatewayUrl) {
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
  const [gatewayPort, productPort, reviewPort, productChaosPort, reviewChaosPort] =
    await Promise.all([freePort(), freePort(), freePort(), freePort(), freePort()])
  const gatewayUrl = `http://127.0.0.1:${gatewayPort}`
  const stubs = await startStubs({ productPort, reviewPort })
  const productChaos = createChaos({
    target: `http://127.0.0.1:${productPort}`,
    port: productChaosPort,
  })
  const reviewChaos = createChaos({
    target: `http://127.0.0.1:${reviewPort}`,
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
    await waitForGateway(child, gatewayUrl)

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
      raw: (path, headers) => fetch(`${gatewayUrl}${path}`, { headers }),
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
  it('records normalized HTTP routes and cumulative duration buckets', () =>
    withGateway(async (api) => {
      assert.equal((await api.get('/products/1')).status, 200)
      assert.equal((await api.get('/not-a-route')).status, 404)
      assert.equal((await api.get('/health')).status, 200)

      const token = await api.login('admin')
      const response = await api.raw('/metrics', { Authorization: `Bearer ${token}` })
      const body = await response.text()
      assert.match(
        body,
        /^gateway_http_requests_total\{method="GET",route="\/products\/:id",status="200"\} 1$/m,
      )
      assert.match(
        body,
        /^gateway_http_requests_total\{method="GET",route="other",status="404"\} 1$/m,
      )
      assert.match(
        body,
        /^gateway_http_request_duration_seconds_bucket\{route="\/products\/:id",le="\+Inf"\} 1$/m,
      )
      assert.match(
        body,
        /^gateway_http_request_duration_seconds_count\{route="\/products\/:id"\} 1$/m,
      )
      assert.doesNotMatch(body, /route="\/health"/)
    }))

  it('counts upstream attempts and retries in Prometheus metrics', () =>
    withGateway(async (api, { productChaos }) => {
      productChaos.set({ mode: 'failFirst', count: 1 })
      assert.equal((await api.get('/catalog')).status, 200)

      const token = await api.login('admin')
      const response = await api.raw('/metrics', { Authorization: `Bearer ${token}` })
      assert.equal(response.status, 200)
      const body = await response.text()
      assert.match(
        body,
        /^gateway_upstream_requests_total\{upstream="product-service",outcome="error"\} 1$/m,
      )
      assert.match(
        body,
        /^gateway_upstream_requests_total\{upstream="product-service",outcome="ok"\} 1$/m,
      )
      assert.match(
        body,
        /^gateway_upstream_requests_total\{upstream="review-service",outcome="ok"\} 3$/m,
      )
      assert.match(
        body,
        /^gateway_upstream_retries_total\{upstream="product-service"\} 1$/m,
      )
    }))

  it('restricts Prometheus metrics to admins', () => withGateway(async (api) => {
    const unauthenticated = await api.get('/metrics')
    assert.equal(unauthenticated.status, 401)

    const customerToken = await api.login('budi')
    const customerResponse = await api.get('/metrics', {
      Authorization: `Bearer ${customerToken}`,
    })
    assert.equal(customerResponse.status, 403)

    const adminToken = await api.login('admin')
    const adminResponse = await api.raw('/metrics', { Authorization: `Bearer ${adminToken}` })
    assert.equal(adminResponse.status, 200)
    assert.match(
      adminResponse.headers.get('content-type'),
      /^text\/plain; version=0\.0\.4; charset=utf-8/,
    )
    const body = await adminResponse.text()
    assert.match(body, /# TYPE gateway_http_requests_total counter/)
    assert.match(body, /# TYPE gateway_uptime_seconds gauge/)
  }))

  it('serves JSON gateway statistics only to admins', () => withGateway(async (api) => {
    assert.equal((await api.get('/products/1')).status, 200)

    assert.equal((await api.get('/health/stats')).status, 401)
    const customerToken = await api.login('budi')
    assert.equal((await api.get('/health/stats', {
      Authorization: `Bearer ${customerToken}`,
    })).status, 403)

    const adminToken = await api.login('admin')
    const response = await api.get('/health/stats', {
      Authorization: `Bearer ${adminToken}`,
    })
    assert.equal(response.status, 200)
    assert.equal(response.body.message, 'Berhasil')
    assert.equal(response.body.data.requests.total, 3)
    assert.ok(response.body.data.routes.some((route) => route.route === '/products/:id'))
    assert.ok(Array.isArray(response.body.data.latency.buckets))
  }))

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