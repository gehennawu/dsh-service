import assert from 'node:assert/strict'
import test from 'node:test'
import { createHostContext } from './host-context-fixture.js'

function createFixture() {
  const services = new Map()
  const injectors = []
  const disposers = []
  const target = {
    get(service) {
      return services.get(service)
    },
    effect(setup) {
      const dispose = setup()
      if (typeof dispose === 'function') disposers.push(dispose)
      return typeof dispose === 'function' ? dispose : () => {}
    },
  }
  const ctx = createHostContext({
    target,
    inject: ['connection'],
    injectors,
    disposers,
    hasService: (name) => services.has(name),
    readService: (name) => services.get(name),
  })
  const provide = (name, value) => {
    services.set(name, value)
    for (const entry of [...injectors].reverse()) entry.run()
  }
  const withdraw = (name) => {
    services.delete(name)
    for (const entry of [...injectors].reverse()) {
      if (entry.names.includes(name)) entry.stop()
    }
  }
  return { ctx, services, injectors, disposers, provide, withdraw }
}

test('strict context rejects undeclared service properties but keeps injected reads and get() available', () => {
  const { ctx, services, provide, withdraw } = createFixture()
  const connection = { id: 'connection' }
  const settings = { id: 'settings' }
  provide('connection', connection)
  provide('settings', settings)

  assert.equal(ctx.connection, connection)
  assert.equal(ctx.get('settings'), settings)
  assert.throws(() => ctx.settings, (error) => {
    assert.equal(error.message, 'cannot get property "settings" without inject')
    return true
  })
  assert.throws(() => ctx.llm, /without inject/)

  withdraw('connection')
  assert.throws(() => ctx.connection, /cannot get required service "connection" in inactive context/)
})

test('inject scopes wait for declared services, hide undeclared ones, and reactivate without duplicates', () => {
  const { ctx, provide, withdraw } = createFixture()
  const connection = { id: 'connection' }
  const llm = { id: 'llm' }
  const settings = { id: 'settings' }
  provide('connection', connection)
  provide('settings', settings)
  let runs = 0
  let disposals = 0
  let scopeSeen

  ctx.inject(['llm'], (scope) => {
    runs += 1
    scopeSeen = scope
    assert.equal(scope.llm, llm)
    assert.equal(scope.connection, connection)
    assert.equal(scope.get('settings'), settings)
    assert.throws(() => scope.settings, /without inject/)
    scope.effect(() => () => { disposals += 1 })
    return () => { disposals += 1 }
  })

  assert.equal(runs, 0, 'the callback must wait for the declared service')
  provide('llm', llm)
  assert.equal(runs, 1)
  assert.equal(disposals, 0)

  withdraw('llm')
  assert.equal(disposals, 2, 'both scope.effect and the callback disposer run on withdrawal')
  assert.throws(() => scopeSeen.llm, /inactive context/)

  provide('llm', llm)
  assert.equal(runs, 2)
  assert.equal(disposals, 2)
})

test('nested inject scopes inherit allowed names and are discarded with their parent', () => {
  const { ctx, provide, withdraw } = createFixture()
  provide('connection', { id: 'connection' })
  const llm = { id: 'llm' }
  const subagents = { id: 'subagents' }
  let parentRuns = 0
  let childRuns = 0
  let childDisposals = 0
  let childScope

  ctx.inject(['llm'], (scope) => {
    parentRuns += 1
    scope.inject(['subagents'], (child) => {
      childRuns += 1
      childScope = child
      assert.equal(child.subagents, subagents)
      assert.equal(child.llm, llm)
      child.effect(() => () => { childDisposals += 1 })
    })
  })

  provide('llm', llm)
  assert.equal(parentRuns, 1)
  assert.equal(childRuns, 0, 'nested scope waits for its own dependency')
  provide('subagents', subagents)
  assert.equal(childRuns, 1)

  withdraw('llm')
  assert.equal(childDisposals, 1, 'withdrawing the parent service disposes nested scopes')
  assert.throws(() => childScope.subagents, /inactive context/)

  provide('llm', llm)
  assert.equal(parentRuns, 2)
  assert.equal(childRuns, 2, 'the recreated parent scope injects once')
  assert.equal(childDisposals, 1)
})
