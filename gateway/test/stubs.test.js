import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import net from 'node:net'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { startStubs } from '../tools/stubs.js'

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, resolve)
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

it('reports a port conflict and closes any stub it started', async () => {
  const productPortProbe = net.createServer()
  await listen(productPortProbe, 0)
  const productPort = productPortProbe.address().port
  await close(productPortProbe)

  const occupied = net.createServer()
  await listen(occupied, 0)
  const reviewPort = occupied.address().port

  let stubs
  try {
    try {
      stubs = await startStubs({ productPort, reviewPort })
      assert.fail('Expected the review stub to fail on an occupied port')
    } catch (error) {
      assert.match(error.message, /Could not start review stub on port .*EADDRINUSE/)
    }

    const probe = net.createServer()
    await listen(probe, productPort)
    await close(probe)
  } finally {
    await stubs?.stop()
    await close(occupied)
  }
})

it('treats a second launch as already running when both endpoints match', async () => {
  const productPortProbe = net.createServer()
  await listen(productPortProbe, 0)
  const productPort = productPortProbe.address().port
  await close(productPortProbe)

  const reviewPortProbe = net.createServer()
  await listen(reviewPortProbe, 0)
  const reviewPort = reviewPortProbe.address().port
  await close(reviewPortProbe)

  const stubs = await startStubs({ productPort, reviewPort })

  try {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('../tools/stubs.js', import.meta.url))],
      {
        env: {
          ...process.env,
          PRODUCT_PORT: String(productPort),
          REVIEW_PORT: String(reviewPort),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    )
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { output += chunk })
    child.stderr.on('data', (chunk) => { output += chunk })

    const exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', resolve)
    })

    assert.equal(exitCode, 0)
    assert.match(output, /sudah berjalan/)
  } finally {
    await stubs.stop()
  }
})

it('serves health endpoints for both service stubs', async () => {
  const productPortProbe = net.createServer()
  await listen(productPortProbe, 0)
  const productPort = productPortProbe.address().port
  await close(productPortProbe)

  const reviewPortProbe = net.createServer()
  await listen(reviewPortProbe, 0)
  const reviewPort = reviewPortProbe.address().port
  await close(reviewPortProbe)

  const stubs = await startStubs({ productPort, reviewPort })

  try {
    const [product, review] = await Promise.all([
      fetch(`http://127.0.0.1:${productPort}/health`),
      fetch(`http://127.0.0.1:${reviewPort}/health`),
    ])
    assert.equal(product.status, 200)
    assert.deepEqual(await product.json(), { status: 'ok', service: 'product-service' })
    assert.equal(review.status, 200)
    assert.deepEqual(await review.json(), { status: 'ok', service: 'review-service' })
  } finally {
    await stubs.stop()
  }
})
