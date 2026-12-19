import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CircuitOpenError, UpstreamError } from '../failures.js'
import { backoffDelay, createBreaker, retry } from '../resilience.js'
import { isRetryable } from '../upstream.js'

describe('backoffDelay', () => {
  it('returns zero when random is zero', () => {
    assert.equal(backoffDelay(0, { baseMs: 50, capMs: 500 }, () => 0), 0)
  })

  it('uses the random fraction of the exponential ceiling', () => {
    assert.equal(backoffDelay(2, { baseMs: 50, capMs: 500 }, () => 0.5), 100)
  })

  it('caps the exponential ceiling', () => {
    assert.equal(backoffDelay(5, { baseMs: 50, capMs: 300 }, () => 0.99), 297)
  })

  it('never returns the ceiling itself', () => {
    assert.ok(backoffDelay(1, { baseMs: 50, capMs: 500 }, () => 0.999) < 100)
  })
})

describe('retry', () => {
  const base = {
    retries: 2,
    baseMs: 50,
    capMs: 500,
    random: () => 0.5,
    wait: async () => {},
  }

  it('returns a successful first attempt without waiting', async () => {
    let calls = 0
    const result = await retry(async () => ++calls, base)
    assert.equal(result, 1)
    assert.equal(calls, 1)
  })

  it('retries failures and returns the first successful result', async () => {
    let calls = 0
    const result = await retry(async () => {
      if (++calls < 3) throw new Error('temporary')
      return 'ok'
    }, base)
    assert.equal(result, 'ok')
    assert.equal(calls, 3)
  })

  it('does not exceed the configured retry count', async () => {
    let calls = 0
    await assert.rejects(retry(async () => {
      calls++
      throw new Error('failed')
    }, base), /failed/)
    assert.equal(calls, 3)
  })

  it('does not retry errors rejected by shouldRetry', async () => {
    let calls = 0
    await assert.rejects(retry(async () => {
      calls++
      throw new Error('permanent')
    }, { ...base, shouldRetry: () => false }), /permanent/)
    assert.equal(calls, 1)
  })

  it('waits the exponential delay between attempts', async () => {
    const waits = []
    let calls = 0
    await retry(async () => {
      if (++calls < 3) throw new Error('temporary')
      return 'ok'
    }, { ...base, wait: async (ms) => waits.push(ms) })
    assert.deepEqual(waits, [25, 50])
  })

  it('reports each retry with its attempt, delay, and error', async () => {
    const retries = []
    let calls = 0
    await retry(async () => {
      if (++calls < 3) throw new Error(`failure ${calls}`)
      return 'ok'
    }, {
      ...base,
      onRetry: (event) => retries.push(event),
    })
    assert.deepEqual(retries.map(({ attempt, delayMs, error }) => ({
      attempt,
      delayMs,
      message: error.message,
    })), [
      { attempt: 0, delayMs: 25, message: 'failure 1' },
      { attempt: 1, delayMs: 50, message: 'failure 2' },
    ])
  })

  it('honors a longer Retry-After value', async () => {
    const waits = []
    let calls = 0
    await retry(async () => {
      if (++calls === 1) throw Object.assign(new Error('busy'), { retryAfterMs: 120 })
      return 'ok'
    }, { ...base, wait: async (ms) => waits.push(ms) })
    assert.deepEqual(waits, [120])
  })

  it('does not wait when Retry-After consumes the remaining budget', async () => {
    let clock = 0
    const waits = []
    let calls = 0
    await assert.rejects(retry(async () => {
      calls++
      throw Object.assign(new Error('busy'), { retryAfterMs: 40 })
    }, {
      ...base,
      retries: 1,
      budgetMs: 40,
      now: () => clock,
      wait: async (ms) => {
        waits.push(ms)
        clock += ms
      },
    }), /busy/)
    assert.equal(calls, 1)
    assert.deepEqual(waits, [])
  })

  it('stops early when the remaining budget is too small for the delay', async () => {
    let clock = 0
    const waits = []
    let calls = 0
    await assert.rejects(retry(async () => {
      calls++
      throw new Error('failed')
    }, {
      ...base,
      budgetMs: 40,
      random: () => 0.99,
      now: () => clock,
      wait: async (ms) => {
        waits.push(ms)
        clock += ms
      },
    }), /failed/)
    assert.equal(calls, 1)
    assert.deepEqual(waits, [])
  })

  it('passes the attempt number and remaining budget to the task', async () => {
    const args = []
    await retry(async (context) => {
      args.push(context)
      return 'ok'
    }, { ...base, budgetMs: 100, now: () => 10 })
    assert.deepEqual(args, [{ attempt: 0, remainingMs: 100 }])
  })

  it('does not retry after the retry budget has been used', async () => {
    let calls = 0
    let clock = 0
    const waits = []
    await assert.rejects(retry(async () => {
      calls++
      clock = 100
      throw new Error('late failure')
    }, {
      ...base,
      budgetMs: 100,
      now: () => clock,
      wait: async (ms) => waits.push(ms),
    }), /late failure/)
    assert.equal(calls, 1)
    assert.deepEqual(waits, [])
  })
})

describe('createBreaker', () => {
  it('reports state transitions with their previous and next states', () => {
    let clock = 0
    const transitions = []
    const breaker = createBreaker({
      name: 'catalog',
      failureThreshold: 1,
      resetMs: 10,
      now: () => clock,
      onStateChange: (event) => transitions.push(event),
    })

    breaker.recordFailure()
    clock = 10
    assert.equal(breaker.tryAcquire(), true)
    breaker.recordSuccess()

    assert.deepEqual(transitions, [
      { name: 'catalog', from: 'closed', to: 'open' },
      { name: 'catalog', from: 'open', to: 'half-open' },
      { name: 'catalog', from: 'half-open', to: 'closed' },
    ])
  })

  it('stays closed until the failure threshold is reached', () => {
    const breaker = createBreaker({ name: 'catalog', failureThreshold: 2 })
    breaker.recordFailure()
    assert.equal(breaker.snapshot().state, 'closed')
    assert.equal(breaker.snapshot().failures, 1)
    breaker.recordFailure()
    assert.equal(breaker.snapshot().state, 'open')
  })

  it('rejects requests while open without invoking the task', async () => {
    const breaker = createBreaker({ name: 'catalog', failureThreshold: 1 })
    breaker.recordFailure()
    let calls = 0
    await assert.rejects(breaker.execute(async () => calls++), CircuitOpenError)
    assert.equal(calls, 0)
  })

  it('reports the time remaining before a half-open probe', () => {
    let clock = 10
    const breaker = createBreaker({
      name: 'catalog',
      failureThreshold: 1,
      resetMs: 100,
      now: () => clock,
    })
    breaker.recordFailure()
    assert.equal(breaker.snapshot().retryAfterMs, 100)
    clock = 60
    assert.equal(breaker.snapshot().retryAfterMs, 50)
  })

  it('allows one probe after the reset interval', () => {
    let clock = 0
    const breaker = createBreaker({
      name: 'catalog',
      failureThreshold: 1,
      resetMs: 100,
      now: () => clock,
    })
    breaker.recordFailure()
    assert.equal(breaker.tryAcquire(), false)
    clock = 100
    assert.equal(breaker.tryAcquire(), true)
    assert.equal(breaker.snapshot().state, 'half-open')
  })

  it('allows only one concurrent half-open probe', () => {
    let clock = 0
    const breaker = createBreaker({
      name: 'catalog',
      failureThreshold: 1,
      resetMs: 10,
      now: () => clock,
    })
    breaker.recordFailure()
    clock = 10
    assert.equal(breaker.tryAcquire(), true)
    assert.equal(breaker.tryAcquire(), false)
  })

  it('closes after a successful half-open probe', async () => {
    let clock = 0
    const breaker = createBreaker({
      name: 'catalog',
      failureThreshold: 1,
      resetMs: 10,
      now: () => clock,
    })
    breaker.recordFailure()
    clock = 10
    await breaker.execute(async () => 'ok')
    assert.deepEqual(breaker.snapshot(), {
      name: 'catalog',
      state: 'closed',
      failures: 0,
      retryAfterMs: 0,
    })
  })

  it('reopens after a failed half-open probe', async () => {
    let clock = 0
    const breaker = createBreaker({
      name: 'catalog',
      failureThreshold: 1,
      resetMs: 10,
      now: () => clock,
    })
    breaker.recordFailure()
    clock = 10
    await assert.rejects(breaker.execute(async () => {
      throw new Error('still unavailable')
    }), /still unavailable/)
    assert.equal(breaker.snapshot().state, 'open')
  })

  it('clears the failure count on success', async () => {
    const breaker = createBreaker({ name: 'catalog', failureThreshold: 2 })
    breaker.recordFailure()
    await breaker.execute(async () => 'ok')
    assert.equal(breaker.snapshot().failures, 0)
  })

  it('does not count errors that the service-failure predicate excludes', async () => {
    const breaker = createBreaker({
      name: 'catalog',
      failureThreshold: 1,
      isFailure: () => false,
    })
    await assert.rejects(breaker.execute(async () => {
      throw new Error('not a service failure')
    }), /not a service failure/)
    assert.equal(breaker.snapshot().state, 'closed')
  })

  it('releases the half-open probe slot when a request is abandoned', () => {
    let clock = 0
    const breaker = createBreaker({
      name: 'catalog',
      failureThreshold: 1,
      resetMs: 10,
      now: () => clock,
    })
    breaker.recordFailure()
    clock = 10
    assert.equal(breaker.tryAcquire(), true)
    breaker.release()
    assert.equal(breaker.tryAcquire(), true)
  })

  it('does not let a late success close an already-open breaker', async () => {
    let finish
    const breaker = createBreaker({ name: 'catalog', failureThreshold: 1 })
    const pending = breaker.execute(() => new Promise((resolve) => {
      finish = resolve
    }))
    breaker.recordFailure()
    finish('late success')
    await pending
    assert.equal(breaker.snapshot().state, 'open')
  })
})

describe('isRetryable', () => {
  it('retries network failures and temporary HTTP statuses', () => {
    for (const status of [0, 408, 429, 502, 503, 504]) {
      assert.equal(isRetryable(new UpstreamError('temporary', { status })), true)
    }
  })

  it('does not retry permanent client errors or HTTP 500', () => {
    for (const status of [400, 401, 403, 404, 500]) {
      assert.equal(isRetryable(new UpstreamError('permanent', { status })), false)
    }
  })

  it('does not retry arbitrary errors', () => {
    assert.equal(isRetryable(new Error('not an upstream error')), false)
  })
})