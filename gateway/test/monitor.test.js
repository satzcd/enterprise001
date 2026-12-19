import assert from 'node:assert/strict'
import http from 'node:http'
import { describe, it } from 'node:test'
import { collect, evaluate, limits, windowOf } from '../tools/monitor.js'

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

const stats = (total, serverErrors, bucketCounts) => ({
  requests: { total, serverErrors },
  latency: {
    buckets: [
      { le: '0.1', count: bucketCounts[0] },
      { le: '1', count: bucketCounts[1] },
      { le: '+Inf', count: bucketCounts[2] },
    ],
  },
})

describe('windowOf', () => {
  it('computes request and latency deltas for the sample interval', () => {
    const previous = stats(1000, 10, [800, 990, 1000])
    const current = stats(1020, 12, [810, 1010, 1020])

    assert.deepEqual(windowOf(previous, current, 10), {
      requests: 20,
      serverErrors: 2,
      perSecond: 2,
      errorRate: 0.1,
      p95Ms: 910,
    })
  })

  it('starts fresh when the request counter decreases after a restart', () => {
    assert.deepEqual(windowOf(stats(100, 8, [90, 99, 100]), stats(3, 1, [1, 3, 3]), 5), {
      requests: 3,
      serverErrors: 1,
      perSecond: null,
      errorRate: 1 / 3,
      p95Ms: 932,
    })
  })
})

describe('evaluate', () => {
  const healthy = {
    gateway: { up: true, circuits: [{ name: 'product-service', state: 'closed' }] },
    services: [{ name: 'product-service', up: true }],
    window: { requests: 10, errorRate: 0, p95Ms: 100 },
  }

  it('warns for unavailable gateway, services, and non-closed circuits', () => {
    assert.deepEqual(evaluate({ ...healthy, gateway: { up: false, circuits: [] } }), [
      'gateway tidak bisa dihubungi atau menolak akun pemantau',
    ])
    assert.deepEqual(evaluate({
      ...healthy,
      services: [{ name: 'review-service', up: false }],
      gateway: { up: true, circuits: [{ name: 'product-service', state: 'open' }] },
    }), [
      'review-service tidak menjawab /health',
      'circuit breaker product-service sedang open',
    ])
  })

  it('applies request minimum and strict warning thresholds', () => {
    assert.deepEqual(evaluate({
      ...healthy,
      window: { requests: limits.minRequests - 1, errorRate: 1, p95Ms: limits.p95Ms },
    }), [])
    assert.deepEqual(evaluate({
      ...healthy,
      window: { requests: limits.minRequests, errorRate: 0.051, p95Ms: 1001 },
    }), [
      '5.1% request berakhir 5xx (batas 5%)',
      'p95 1001 ms (batas 1000 ms)',
    ])
  })

  it('uses the health path configured for each service', async () => {
    const requestedPaths = []
    const server = http.createServer((req, res) => {
      requestedPaths.push(req.url)
      res.writeHead(req.url === '/up' ? 200 : 404)
      res.end()
    })
    await listen(server)
    const address = server.address()

    try {
      const reading = await collect({
        gatewayUrl: 'http://gateway.invalid',
        services: [{ name: 'cart-service', url: `http://127.0.0.1:${address.port}`, healthPath: '/up' }],
        getJson: async (path) => path === '/health/circuits'
          ? { data: [] }
          : {
              data: {
                requests: { total: 0, serverErrors: 0 },
                latency: { buckets: [{ le: '0.1', count: 0 }, { le: '1', count: 0 }, { le: '+Inf', count: 0 }] },
              },
            },
      })

      assert.deepEqual(requestedPaths, ['/up'])
      assert.deepEqual(reading.services.map(({ name, healthPath, up }) => ({ name, healthPath, up })), [
        { name: 'cart-service', healthPath: '/up', up: true },
      ])
      assert.deepEqual(evaluate(reading), [])
    } finally {
      await close(server)
    }
  })
})
