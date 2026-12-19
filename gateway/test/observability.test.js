import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createLogger, sanitize } from '../logger.js'
import { getContext, propagationHeaders, requestContext } from '../context.js'
import { createRegistry, quantile, routeLabel } from '../metrics.js'
import { createBreaker, retry } from '../resilience.js'
import { evaluate, windowOf } from '../tools/monitor.js'

describe('logger, context, and metrics', () => {
  it('logger: writes one JSON line with timestamp, level, message, and base fields', () => {
    const lines = []
    const logger = createLogger({ service: 'gateway' }, { level: 'debug', write: (line) => lines.push(line) })
    logger.info('ready', { port: 8080 })

    assert.equal(lines.length, 1)
    assert.deepEqual(JSON.parse(lines[0]), {
      time: JSON.parse(lines[0]).time,
      level: 'info',
      msg: 'ready',
      service: 'gateway',
      port: 8080,
    })
    assert.ok(Number.isFinite(Date.parse(JSON.parse(lines[0]).time)))
  })

  it('logger: does not write entries below the configured level', () => {
    const lines = []
    const logger = createLogger({}, { level: 'warn', write: (line) => lines.push(line) })
    logger.debug('debug')
    logger.info('info')
    logger.warn('warn')

    assert.equal(lines.length, 1)
    assert.equal(JSON.parse(lines[0]).msg, 'warn')
  })

  it('logger: hides fields whose names indicate secrets', () => {
    const result = sanitize({
      password: 'pass-value',
      authorization: 'bearer-value',
      accessToken: 'token-value',
      client_secret: 'secret-value',
      cookie: 'cookie-value',
      apiKey: 'key-value',
      userId: 7,
    })

    assert.deepEqual(result, {
      password: '[disembunyikan]',
      authorization: '[disembunyikan]',
      accessToken: '[disembunyikan]',
      client_secret: '[disembunyikan]',
      cookie: '[disembunyikan]',
      apiKey: '[disembunyikan]',
      userId: 7,
    })
  })

  it('logger: serializes Error values with name, message, and code', () => {
    const lines = []
    const logger = createLogger({}, { write: (line) => lines.push(line) })
    logger.error('failed', { error: Object.assign(new TypeError('bad input'), { code: 'E_INPUT' }) })

    assert.deepEqual(JSON.parse(lines[0]).error, {
      name: 'TypeError',
      message: 'bad input',
      code: 'E_INPUT',
    })
  })

  it('logger: lets child loggers add and override base fields while keeping the parent level', () => {
    const lines = []
    const parent = createLogger({ service: 'gateway' }, { level: 'warn', write: (line) => lines.push(line) })
    const child = parent.child({ service: 'product', region: 'local' })
    child.info('ignored')
    child.error('failed')

    assert.equal(lines.length, 1)
    assert.deepEqual(
      { service: JSON.parse(lines[0]).service, region: JSON.parse(lines[0]).region },
      { service: 'product', region: 'local' },
    )
  })

  it('logger: does not mutate the fields object while sanitizing it', () => {
    const fields = { password: 'private', count: 2 }

    sanitize(fields)

    assert.deepEqual(fields, { password: 'private', count: 2 })
  })
  const invoke = (incoming) => {
    const req = { get: () => incoming }
    let responseId
    let context
    requestContext(req, { set: (_name, value) => (responseId = value) }, () => {
      context = getContext()
    })
    return { req, responseId, context }
  }

  it('context: keeps a well-formed incoming request ID and returns it in the response', () => {
    const result = invoke('client-request_001')
    assert.equal(result.req.id, 'client-request_001')
    assert.equal(result.responseId, 'client-request_001')
    assert.equal(result.context.requestId, 'client-request_001')
  })

  it('context: replaces an ID that is shorter than the minimum length', () => {
    const result = invoke('short')
    assert.notEqual(result.req.id, 'short')
    assert.equal(result.responseId, result.req.id)
  })

  it('context: replaces IDs containing characters outside the accepted set', () => {
    const result = invoke('invalid\nheader')
    assert.notEqual(result.req.id, 'invalid\nheader')
    assert.match(result.req.id, /^[A-Za-z0-9._-]{8,64}$/)
  })

  it('context: generates a UUID when the client does not provide an ID', () => {
    const result = invoke(undefined)
    assert.match(result.req.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    assert.equal(result.responseId, result.req.id)
  })

  it('context: preserves context after await and keeps concurrent requests separate', async () => {
    const run = (requestId, delay) =>
      new Promise((resolve) => {
        requestContext(
          { get: () => requestId },
          { set: () => {} },
          () => {
            setTimeout(() => resolve({
              contextId: getContext().requestId,
              headerId: propagationHeaders()['X-Request-Id'],
            }), delay)
          },
        )
      })

    assert.deepEqual(await Promise.all([
      run('parallel-request-01', 10),
      run('parallel-request-02', 1),
    ]), [
      { contextId: 'parallel-request-01', headerId: 'parallel-request-01' },
      { contextId: 'parallel-request-02', headerId: 'parallel-request-02' },
    ])
    assert.deepEqual(propagationHeaders(), {})
  })
  it('metrics: counts counter values independently for each label set', () => {
    const registry = createRegistry()
    const counter = registry.counter('requests_total', 'Requests')
    counter.inc({ route: '/a' })
    counter.inc({ route: '/a' })
    counter.inc({ route: '/b' })

    assert.deepEqual(counter.entries().map(({ labels, value }) => [labels.route, value]), [
      ['/a', 2],
      ['/b', 1],
    ])
  })

  it('metrics: treats label sets with different key order as the same series', () => {
    const counter = createRegistry().counter('requests_total', 'Requests')
    counter.inc({ method: 'GET', route: '/a' })
    counter.inc({ route: '/a', method: 'GET' })

    assert.equal(counter.entries().length, 1)
    assert.equal(counter.entries()[0].value, 2)
  })

  it('metrics: supports incrementing, decrementing, and setting gauges', () => {
    const gauge = createRegistry().gauge('inflight', 'In-flight requests')
    gauge.inc(3)
    gauge.dec()
    assert.equal(gauge.entries()[0].value, 2)
    gauge.set(7)
    assert.equal(gauge.entries()[0].value, 7)
  })

  it('metrics: reports cumulative histogram buckets and the observed sum and count', () => {
    const histogram = createRegistry().histogram('duration', 'Duration', [1, 2])
    histogram.observe({ route: '/a' }, 0.5)
    histogram.observe({ route: '/a' }, 1.5)
    histogram.observe({ route: '/a' }, 2)

    assert.deepEqual(histogram.entries()[0], {
      labels: { route: '/a' },
      buckets: [
        { le: 1, count: 1 },
        { le: 2, count: 3 },
        { le: Infinity, count: 3 },
      ],
      sum: 4,
      count: 3,
    })
  })

  it('metrics: puts observations above the largest finite bound into the +Inf bucket', () => {
    const histogram = createRegistry().histogram('duration', 'Duration', [1, 2])
    histogram.observe({}, 3)

    assert.deepEqual(histogram.entries()[0].buckets, [
      { le: 1, count: 0 },
      { le: 2, count: 0 },
      { le: Infinity, count: 1 },
    ])
  })

  it('metrics: escapes special characters in label values when rendering Prometheus text', () => {
    const registry = createRegistry()
    registry.counter('requests_total', 'Requests').inc({ note: 'quote" line\n slash\\' })

    assert.match(registry.render(), /note="quote\\" line\\n slash\\\\"/)
  })

  it('metrics: computes a quantile by interpolation and returns null for an empty histogram', () => {
    const buckets = [
      { le: 0.1, count: 2 },
      { le: 1, count: 10 },
      { le: Infinity, count: 12 },
    ]
    assert.ok(Math.abs(quantile(0.75, buckets) - 0.8875) < 1e-10)
    assert.equal(quantile(0.95, []), null)
    assert.equal(routeLabel('/products/42'), '/products/:id')
    assert.equal(routeLabel('/made-up-path'), 'other')
  })
})

describe('resilience hooks and monitor', () => {
  it('resilience: does not call onRetry when the first attempt succeeds', async () => {
    const events = []
    await retry(async () => 'ok', {
      retries: 2,
      baseMs: 1,
      capMs: 2,
      onRetry: (event) => events.push(event),
    })

    assert.deepEqual(events, [])
  })

  it('resilience: reports a Retry-After delay and original error through onRetry', async () => {
    const events = []
    const error = Object.assign(new Error('busy'), { retryAfterMs: 40 })
    let calls = 0
    await retry(async () => {
      if (calls++ === 0) throw error
      return 'ok'
    }, {
      retries: 1,
      baseMs: 1,
      capMs: 2,
      wait: async () => {},
      onRetry: (event) => events.push(event),
    })

    assert.equal(events.length, 1)
    assert.equal(events[0].error, error)
    assert.equal(events[0].delayMs, 40)
  })

  it('resilience: only reports actual circuit state changes at the failure threshold', () => {
    const transitions = []
    const breaker = createBreaker({
      name: 'product-service',
      failureThreshold: 2,
      onStateChange: (event) => transitions.push(event),
    })
    breaker.recordFailure()
    breaker.recordSuccess()
    breaker.recordFailure()
    breaker.recordFailure()
    breaker.recordFailure()

    assert.deepEqual(transitions, [
      { name: 'product-service', from: 'closed', to: 'open' },
    ])
  })
  const makeStats = (total, errors, counts) => ({
    requests: { total, serverErrors: errors },
    latency: {
      buckets: [
        { le: '0.1', count: counts[0] },
        { le: '1', count: counts[1] },
        { le: '+Inf', count: counts[2] },
      ],
    },
  })

  it('monitor: uses only the interval delta when slow requests follow many fast requests', () => {
    const previous = makeStats(100, 0, [100, 100, 100])
    const current = makeStats(110, 4, [100, 110, 110])
    const window = windowOf(previous, current, 5)

    assert.equal(window.requests, 10)
    assert.equal(window.serverErrors, 4)
    assert.equal(window.perSecond, 2)
    assert.ok(window.p95Ms > 500, `p95 ${window.p95Ms}`)
  })

  it('monitor: warns for service health, breaker, HTTP errors, and latency independently', () => {
    const warnings = evaluate({
      gateway: {
        up: true,
        circuits: [{ name: 'review-service', state: 'half-open' }],
      },
      services: [{ name: 'review-service', up: false }],
      window: { requests: 10, errorRate: 0.2, p95Ms: 1500 },
    })

    assert.deepEqual(warnings, [
      'review-service tidak menjawab /health',
      'circuit breaker review-service sedang half-open',
      '20.0% request berakhir 5xx (batas 5%)',
      'p95 1500 ms (batas 1000 ms)',
    ])
  })
})

describe('gateway observability end to end', () => {
  const gatewayDir = fileURLToPath(new URL('../', import.meta.url))
  const seen = { product: [] }
  const servers = []
  let gateway
  let gatewayUrl
  let child
  let rawOutput = ''

  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }

  const start = (server) =>
    new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve(server.address().port))
    })

  const stop = (server) =>
    new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
      server.closeAllConnections()
    })

  const waitForGateway = async () => {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`Gateway exited with code ${child.exitCode}`)
      try {
        if ((await fetch(`${gatewayUrl}/health`)).ok) return
      } catch {}
      await sleep(50)
    }
    throw new Error('Gateway did not become ready')
  }

  const login = async (username = 'admin', password = 'rahasia123') => {
    const response = await fetch(`${gatewayUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    return response.ok ? (await response.json()).data.token : undefined
  }

  before(async () => {
    const productServer = createServer((req, res) => {
      seen.product.push({ url: req.url, requestId: req.headers['x-request-id'] })
      if (req.url === '/health') return json(res, 200, { status: 'ok' })
      if (req.url === '/products/1') {
        return json(res, 200, { message: 'ok', data: { id: 1, name: 'test product' } })
      }
      return json(res, 404, { message: 'not found' })
    })
    const otherService = () =>
      createServer((req, res) =>
        json(res, req.url === '/health' ? 200 : 404, { status: 'ok' }),
      )
    const productPort = await start(productServer)
    const extraServers = [otherService(), otherService(), otherService()]
    const otherPorts = await Promise.all(extraServers.map(start))
    servers.push(productServer, ...extraServers)
    const portProbe = createServer()
    gateway = await start(portProbe)
    await stop(portProbe)
    gatewayUrl = `http://127.0.0.1:${gateway}`

    child = spawn(process.execPath, ['index.js'], {
      cwd: gatewayDir,
      env: {
        ...process.env,
        PORT: String(gateway),
        JWT_SECRET: 'observability-test-secret-only-1234567890',
        PRODUCT_URL: `http://127.0.0.1:${productPort}`,
        REVIEW_URL: `http://127.0.0.1:${otherPorts[0]}`,
        CART_URL: `http://127.0.0.1:${otherPorts[1]}`,
        ORDER_URL: `http://127.0.0.1:${otherPorts[2]}`,
        LOGIN_LIMIT: '100',
        LOG_LEVEL: 'debug',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', (chunk) => (rawOutput += chunk))
    child.stderr.on('data', (chunk) => (rawOutput += chunk))
    await waitForGateway()
  })

  after(async () => {
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve))
      child.kill()
      await Promise.race([exited, sleep(2000)])
      if (child.exitCode === null) child.kill('SIGKILL')
    }
    await Promise.all(servers.map(stop))
  })

  it('returns, logs, and forwards the client request ID through the proxy', async () => {
    const requestId = 'obs-proxy-request-01'
    const response = await fetch(`${gatewayUrl}/products/1`, {
      headers: { 'X-Request-Id': requestId },
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('x-request-id'), requestId)
    assert.deepEqual(seen.product.find((item) => item.requestId === requestId), {
      url: '/products/1',
      requestId,
    })
    await sleep(20)
    const access = rawOutput
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try { return JSON.parse(line) } catch { return null }
      })
      .find((entry) => entry?.requestId === requestId && entry.msg === 'request selesai')
    assert.equal(access.path, '/products/1')
    assert.equal(access.status, 200)
    assert.equal(access.service, 'gateway')
    assert.equal(typeof access.ms, 'number')
  })

  it('keeps concurrent request IDs separate and replaces an invalid client ID', async () => {
    const ids = ['obs-parallel-request-01', 'obs-parallel-request-02']
    const responses = await Promise.all(ids.map((requestId) =>
      fetch(`${gatewayUrl}/products/1`, { headers: { 'X-Request-Id': requestId } }),
    ))
    assert.deepEqual(responses.map((response) => response.headers.get('x-request-id')), ids)
    assert.deepEqual(
      seen.product.filter((item) => ids.includes(item.requestId)).map((item) => item.requestId).sort(),
      [...ids].sort(),
    )

    const invalid = await fetch(`${gatewayUrl}/products/1`, {
      headers: { 'X-Request-Id': 'bad' },
    })
    assert.match(invalid.headers.get('x-request-id'), /^[0-9a-f-]{36}$/i)
    assert.notEqual(invalid.headers.get('x-request-id'), 'bad')
  })

  it('does not log passwords or tokens and groups unknown paths as other', async () => {
    const password = 'password-yang-salah-123'
    assert.equal(await login('budi', password), undefined)
    const token = await login('budi')
    assert.ok(token)
    await fetch(`${gatewayUrl}/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
    const unknownPath = `/unknown-observability-${Date.now()}`
    assert.equal((await fetch(`${gatewayUrl}${unknownPath}`)).status, 404)
    const adminToken = await login()
    const metrics = await fetch(`${gatewayUrl}/metrics`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    const text = await metrics.text()
    await sleep(20)

    assert.ok(rawOutput.includes('login gagal'))
    assert.ok(rawOutput.includes('login berhasil'))
    assert.ok(!rawOutput.includes(password))
    assert.ok(!rawOutput.includes(token))
    assert.match(text, /route="other"[^}]*status="404"/)
    assert.ok(!text.includes('unknown-observability'))
  })
})
