import assert from 'node:assert/strict'
import test from 'node:test'
import { createScanCoordinator } from '../scan-coordinator.js'
import { createCleanupRoutes } from '../cleanup-routes.js'
import { createStrictContext } from './strict-context.js'

test('扫描共享单槽、超时和条目预算，元数据缓存只在本轮有效', async () => {
  let timeout, reads = 0
  const coordinator = createScanCoordinator({ limit: 2, cacheLimit: 1,
    timer: { timeout(fn, ms) { timeout = { fn, ms }; return () => { timeout = null } } },
    readStat: async () => ({ isFile: () => true, number: ++reads }),
  })
  const manual = coordinator.acquire('system')
  assert.equal(timeout.ms, 300000)
  assert.equal(coordinator.acquire('project'), null)
  assert.equal(await manual.stat('a'), await manual.stat('a'))
  assert.notEqual(await manual.stat('b'), await manual.stat('b'))
  await manual.step()
  await manual.step()
  await assert.rejects(manual.step(), /scan-limit/)
  assert.equal(coordinator.busy, true)
  manual.release()
  assert.equal(timeout, null)
  const scheduled = coordinator.acquire('scheduled')
  assert.equal((await scheduled.stat('a')).number, 4)
  assert.equal(timeout.ms, 600000)
  timeout.fn()
  await assert.rejects(scheduled.step(), /scan-timeout/)
  scheduled.release()
  assert.equal(coordinator.busy, false)
})

test('系统取消绑定运行标识，取消、超时、漏扫均不替换原报告', async () => {
  let expire, dispose, mode = 'ok'
  const coordinator = createScanCoordinator({ timer: { timeout(fn) { expire = fn; return () => {} } } })
  const entered = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const routes = createCleanupRoutes({ coordinator, rpcFailure: e => ({ ok: false, error: e.message }),
    ctx: createStrictContext({ properties: { effect(fn) { dispose = fn() } } }),
    spaceCleanup: { async scan(budget) {
      if (mode === 'wait') { entered.resolve(); await finish.promise }
      if (mode === 'timeout') expire()
      return { system: { bytes: 10, incomplete: mode === 'partial' }, items: [] }
    } },
  })
  const call = (endpoint, args) => routes['cleanup-' + endpoint].handle(args)
  const first = (await call('scan')).value
  const project = coordinator.acquire('project')
  assert.equal((await call('scan')).error, 'scan-busy')
  project.release()
  mode = 'wait'
  const request = call('scan')
  await entered.promise
  const { latest, running } = (await call('history')).value
  assert.equal(latest.scanId, first.scanId)
  assert.equal(running.background, false)
  assert.deepEqual((await call('scan-version')).value.running, running)
  assert.equal((await call('scan-cancel', { scanId: latest.scanId })).ok, false)
  assert.equal((await call('scan-cancel', { scanId: running.id })).ok, true)
  assert.equal(coordinator.busy, true)
  finish.resolve()
  assert.equal((await request).error, 'scan-cancelled')
  mode = 'timeout'
  assert.equal((await call('scan')).error, 'scan-timeout')
  mode = 'partial'
  assert.equal((await call('scan')).error, 'scan-incomplete')
  const saved = (await call('history')).value
  assert.equal(saved.latest.scanId, first.scanId)
  assert.deepEqual(saved.history, [])
  assert.equal(saved.running, null)
  dispose()
})
