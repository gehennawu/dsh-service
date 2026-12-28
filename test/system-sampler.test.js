import test from 'node:test'
import assert from 'node:assert/strict'
import { createSystemSampler } from '../system-sampler.js'

const MB = 1024 ** 2
function fixture(platform, command) {
  let at = 0, reads = 0
  const calls = []
  const controller = new AbortController()
  const sample = createSystemSampler({ platform, now: () => at, signal: controller.signal,
    read: async () => { reads++; throw Error('ENOENT') },
    osApi: {
      cpus: () => Array.from({ length: 2 }, () => ({ times: { user: at / 4, sys: 0, idle: at * 0.75, nice: 0, irq: 0 } })),
      freemem: () => 4 * MB, totalmem: () => 16 * MB, loadavg: () => [1, 2, 3], uptime: () => 60,
    },
    run: async (file, args, options) => {
      calls.push({ file, args, options })
      return { stdout: await command(file) }
    },
  })
  return { sample, calls, controller, reads: () => reads, tick: ms => { at += ms } }
}

test('Windows CPU does not count interrupt time within kernel time twice', async () => {
  let at = 0
  const sample = createSystemSampler({ platform: 'win32', now: () => at, run: async () => ({ stdout: '[]' }),
    osApi: { cpus: () => [{ times: { user: 0, nice: 0, sys: at / 4, irq: at / 10, idle: at * 0.75 } }] } })
  await sample()
  at = 1000
  assert.equal((await sample()).cpuPercent, 25)
})

test('Windows: sum page files, suppress fake load, share requests and expire cache', async () => {
  const f = fixture('win32', () => '[{"AllocatedBaseSize":100,"CurrentUsage":12},{"AllocatedBaseSize":50,"CurrentUsage":8}]')
  const [a, b] = await Promise.all([f.sample(), f.sample()])
  assert.equal(a, b)
  assert.equal(a.cpuPercent, null)
  assert.equal(a.cores, 2)
  assert.equal(a.usedBytes, 12 * MB)
  assert.equal(a.pageFile, true)
  assert.equal(a.swapTotalBytes, 150 * MB)
  assert.equal(a.swapUsedBytes, 20 * MB)
  assert.equal(a.load, null)
  assert.equal(f.reads(), 0)
  assert.match(f.calls[0].file, /\\powershell.exe$/i)
  assert.match(f.calls[0].args.at(-1), /Win32_PageFileUsage/)
  assert.equal(f.calls[0].options.signal, f.controller.signal)
  assert.equal(f.calls[0].options.shell, false)
  assert.equal(f.calls[0].options.timeout, 2500)
  f.tick(10000)
  assert.equal((await f.sample()).cpuPercent, 25)
  assert.equal(f.calls.length, 1)
  f.tick(31000)
  assert.equal((await f.sample()).cpuPercent, null)
  assert.equal(f.calls.length, 2)
})

test('macOS: use actual VM page size, refresh memory independently from swap', async () => {
  const f = fixture('darwin', file => file === '/usr/bin/vm_stat'
    ? 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 64.\nPages inactive: 128.\nPages purgeable: 30.'
    : 'total = 1.00G  used = 12.50M  free = 1011.50M  (encrypted)')
  const a = await f.sample()
  assert.equal(a.availableBytes, 3 * MB)
  assert.equal(a.memoryEstimated, true)
  assert.equal(a.swapTotalBytes, 1024 * MB)
  assert.equal(a.swapUsedBytes, 12.5 * MB)
  assert.deepEqual(a.load, [1, 2, 3])
  assert.equal(f.reads(), 0)
  f.tick(10000)
  assert.equal((await f.sample()).cpuPercent, 25)
  assert.deepEqual(f.calls.map(c => c.file), ['/usr/bin/vm_stat', '/usr/sbin/sysctl', '/usr/bin/vm_stat'])
})

test('missing procfs, malformed output and failed commands preserve basic readings', async () => {
  for (const platform of ['linux', 'darwin', 'win32', 'freebsd']) {
    for (const command of [() => 'invalid', () => { throw Error('timeout') }]) {
      const f = fixture(platform, command)
      const a = await f.sample()
      assert.equal(a.swapTotalBytes, null)
      assert.equal(a.usedBytes, 12 * MB)
      f.tick(10000)
      assert.equal((await f.sample()).cpuPercent, 25)
      assert.equal(f.calls.length, platform === 'darwin' ? 3 : platform === 'win32' ? 1 : 0)
    }
  }
  assert.equal((await fixture('win32', () => '[]').sample()).swapTotalBytes, 0)
})

test('macOS swap accepts exact supported units and rejects malformed values', async () => {
  const cases = [
    ['total = 3072.00M  used = 1797.75M  free = 1274.25M  (encrypted)\n', [3072 * MB, Math.round(1797.75 * MB)]],
    ['total = 2.50G  used = 512.00K  free = 2.50G', [Math.round(2.5 * 1024 ** 3), 512 * 1024]],
    ['total = 1.5t  used = 256b  free = 1.5t', [Math.round(1.5 * 1024 ** 4), 256]],
    ['total = 0.00M  used = 0.00M  free = 0.00M', [0, 0]],
    ['', [null, null]],
    ['garbage output', [null, null]],
    ['total = 100.00M  used = 200.00M  free = 0.00M', [null, null]],
    ['total = 100.00M', [null, null]],
    ['total = -10.00M  used = 0.00M', [null, null]],
    ['total = 100MB  used = 10MB', [null, null]],
    ['total = 99999999999999T  used = 1T', [null, null]],
  ]
  for (const [output, expected] of cases) {
    const f = fixture('darwin', file => file === '/usr/bin/vm_stat' ? '' : output)
    const result = await f.sample()
    assert.deepEqual([result.swapTotalBytes, result.swapUsedBytes], expected, output)
  }
})

test('non-Linux CPU guards raw counters and restarts its baseline after bad samples', async () => {
  const valid = (user, idle) => [{ times: { user, nice: 0, sys: 0, idle, irq: 0 } }]
  const invalidSamples = [
    () => null,
    () => [],
    () => { throw new Error('cpus failed') },
    () => [{ times: { user: -1, nice: 0, sys: 0, idle: 100, irq: 0 } }],
    () => [{ times: { user: 10, nice: 0, sys: 1.5, idle: 90, irq: 0 } }],
    () => [{ times: { user: 10, nice: 0, sys: 0, idle: 90 } }],
    () => [{}],
    () => [
      { times: { user: Number.MAX_SAFE_INTEGER, nice: 0, sys: 0, idle: 0, irq: 0 } },
      { times: { user: 1, nice: 0, sys: 0, idle: 0, irq: 0 } },
    ],
  ]
  for (const platform of ['darwin', 'win32']) {
    for (const invalid of invalidSamples) {
      let at = 0
      let cpus = () => valid(100, 300)
      const sample = createSystemSampler({
        platform, now: () => at, read: async () => '',
        run: async file => ({ stdout: platform === 'darwin'
          ? file === '/usr/bin/vm_stat'
            ? 'page size of 16384 bytes\nPages free: 64.\nPages inactive: 128.'
            : 'total = 1.00G  used = 12.50M'
          : 'invalid' }),
        osApi: {
          cpus: () => cpus(),
          totalmem: () => 16 * MB, freemem: () => 4 * MB,
          loadavg: () => [1, 2, 3], uptime: () => 60,
        },
      })
      const expectedUsed = (platform === 'darwin' ? 13 : 12) * MB
      const first = await sample()
      assert.equal(first.cpuPercent, null)
      assert.equal(first.cores, 1)
      assert.equal(first.usedBytes, expectedUsed)

      at = 10000
      cpus = () => valid(150, 450)
      assert.equal((await sample()).cpuPercent, 25, platform)

      at = 20000
      cpus = invalid
      const bad = await sample()
      assert.equal(bad.cpuPercent, null, platform)
      assert.equal(bad.cores, null, platform)
      assert.equal(bad.usedBytes, expectedUsed, platform)
      assert.deepEqual(bad.load, platform === 'win32' ? null : [1, 2, 3], platform)

      at = 30000
      cpus = () => valid(200, 600)
      assert.equal((await sample()).cpuPercent, null, platform)
      at = 40000
      cpus = () => valid(250, 750)
      assert.equal((await sample()).cpuPercent, 25, platform)
    }
  }
})

test('node:os failures degrade independently and recover on later samples', async () => {
  let at = 0
  let broken = true
  const sample = createSystemSampler({
    platform: 'darwin', now: () => at, read: async () => '',
    run: async file => ({ stdout: file === '/usr/bin/vm_stat' ? 'not vm_stat' : 'not swapusage' }),
    osApi: {
      cpus() { if (broken) throw new Error('cpus failed'); return [{ times: { user: 100, nice: 0, sys: 0, idle: 300, irq: 0 } }] },
      totalmem() { if (broken) throw new Error('totalmem failed'); return 16 * MB },
      freemem() { if (broken) throw new Error('freemem failed'); return 4 * MB },
      loadavg() { if (broken) throw new Error('loadavg failed'); return [1, 2, 3] },
      uptime() { if (broken) throw new Error('uptime failed'); return 60 },
    },
  })
  const failed = await sample()
  assert.equal(failed.cpuPercent, null)
  assert.equal(failed.cores, null)
  assert.equal(failed.totalBytes, null)
  assert.equal(failed.availableBytes, null)
  assert.equal(failed.usedBytes, null)
  assert.equal(failed.load, null)
  assert.equal(failed.uptimeSeconds, null)
  assert.equal(failed.swapTotalBytes, null)
  assert.equal(failed.memoryEstimated, true)

  at = 10000
  broken = false
  const recovered = await sample()
  assert.equal(recovered.cpuPercent, null)
  assert.equal(recovered.cores, 1)
  assert.equal(recovered.totalBytes, 16 * MB)
  assert.equal(recovered.availableBytes, 4 * MB)
  assert.equal(recovered.usedBytes, 12 * MB)
  assert.deepEqual(recovered.load, [1, 2, 3])
  assert.equal(recovered.uptimeSeconds, 60)
})

test('failed swap lookup remains unavailable until its retry cache expires', async () => {
  let fail = true
  let calls = 0
  const f = fixture('win32', () => {
    calls++
    if (fail) throw new Error('query failed')
    return '[{"AllocatedBaseSize":100,"CurrentUsage":10}]'
  })
  assert.equal((await f.sample()).swapTotalBytes, null)
  assert.equal(calls, 1)
  f.tick(29000)
  assert.equal((await f.sample()).swapTotalBytes, null)
  assert.equal(calls, 1)
  fail = false
  f.tick(1000)
  const recovered = await f.sample()
  assert.equal(calls, 2)
  assert.equal(recovered.swapTotalBytes, 100 * MB)
  assert.equal(recovered.swapUsedBytes, 10 * MB)
})
