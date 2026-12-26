import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  MEMORY_PRESSURE_DEFAULTS,
  MEMORY_PRESSURE_MAX_SAMPLE_GAP_MS,
  createMemoryPressureMonitor,
  readCgroupMemory,
} from '../overview-memory.js'

const MIB = 1024 * 1024
const GIB = 1024 * MIB

async function fixtureRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-overview-memory-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function writeCgroupFiles(dir, files) {
  await mkdir(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(dir, name), String(content))
  }
}

async function readFixture(options) {
  const root = await fixtureRoot(options.t)
  const cgroupRoot = join(root, 'cgroup')
  const dir = options.subdir === undefined ? cgroupRoot : join(cgroupRoot, options.subdir)
  await writeCgroupFiles(dir, options.files)
  const procCgroupPath = join(root, 'proc-cgroup')
  await writeFile(procCgroupPath, options.proc ?? '0::/\n')
  return readCgroupMemory({
    platform: options.platform ?? 'linux',
    cgroupRoot,
    procCgroupPath,
  })
}

test('v2 reading subtracts inactive file cache and rejects unlimited limits', async (t) => {
  const reading = await readFixture({
    t,
    files: {
      'memory.max': GIB,
      'memory.current': 900 * MIB,
      'memory.stat': 'anon 100\ninactive_file 0\n',
    },
  })
  assert.deepEqual(reading, {
    source: 'cgroup-v2',
    usedBytes: 900 * MIB,
    limitBytes: GIB,
  })

  const withCache = await readFixture({
    t,
    files: {
      'memory.max': GIB,
      'memory.current': 900 * MIB,
      'memory.stat': 'anon 100\ninactive_file 300000000\n',
    },
  })
  assert.equal(withCache.usedBytes, 900 * MIB - 300000000, 'inactive cache is not memory pressure')

  const unlimited = await readFixture({
    t,
    files: { 'memory.max': 'max', 'memory.current': 900 * MIB },
  })
  assert.equal(unlimited, null)

  const missingStat = await readFixture({
    t,
    files: { 'memory.max': GIB, 'memory.current': 900 * MIB },
  })
  assert.equal(missingStat.usedBytes, 900 * MIB, 'a missing stat is still usable cgroup accounting')
})

test('v1 reading prefers total_inactive_file and rejects the unlimited sentinel', async (t) => {
  const files = {
    'memory.limit_in_bytes': 512 * MIB,
    'memory.usage_in_bytes': 500 * MIB,
    'memory.stat': 'inactive_file 52428800\ntotal_inactive_file 104857600\n',
  }
  const root = await fixtureRoot(t)
  const cgroupRoot = join(root, 'cgroup')
  const nested = join(cgroupRoot, 'memory', 'docker', 'abc')
  await writeCgroupFiles(nested, files)
  const procCgroupPath = join(root, 'proc-cgroup')
  await writeFile(procCgroupPath, '5:memory:/docker/abc\n')
  const reading = await readCgroupMemory({ platform: 'linux', cgroupRoot, procCgroupPath })
  assert.deepEqual(reading, {
    source: 'cgroup-v1',
    usedBytes: 500 * MIB - 104857600,
    limitBytes: 512 * MIB,
  })

  const sentinel = await readFixture({
    t,
    subdir: 'memory',
    proc: '5:memory:/\n',
    files: {
      'memory.limit_in_bytes': '9223372036854771712',
      'memory.usage_in_bytes': 100 * MIB,
    },
  })
  assert.equal(sentinel, null)
})

test('v2 nested membership is honored and missing nested files fall back to the mount root', async (t) => {
  const root = await fixtureRoot(t)
  const cgroupRoot = join(root, 'cgroup')
  await writeCgroupFiles(join(cgroupRoot, 'nested'), {
    'memory.max': 256 * MIB,
    'memory.current': 200 * MIB,
  })
  const procCgroupPath = join(root, 'proc-cgroup')
  await writeFile(procCgroupPath, '0::/nested\n')
  const nested = await readCgroupMemory({ platform: 'linux', cgroupRoot, procCgroupPath })
  assert.equal(nested.limitBytes, 256 * MIB)
  assert.equal(nested.usedBytes, 200 * MIB)

  await rm(join(cgroupRoot, 'nested'), { recursive: true })
  await writeCgroupFiles(cgroupRoot, {
    'memory.max': 128 * MIB,
    'memory.current': 64 * MIB,
  })
  const fallback = await readCgroupMemory({ platform: 'linux', cgroupRoot, procCgroupPath })
  assert.equal(fallback.limitBytes, 128 * MIB)
  assert.equal(fallback.usedBytes, 64 * MIB)
})

test('non-Linux, missing files, zero limits and malformed accounting are unknown rather than pressure', async (t) => {
  const files = { 'memory.max': GIB, 'memory.current': 900 * MIB }
  assert.equal(await readFixture({ t, platform: 'win32', files }), null)
  assert.equal(await readFixture({ t, files: {} }), null)
  assert.equal(await readFixture({ t, files: { 'memory.max': 0, 'memory.current': 0 } }), null)
  assert.equal(await readFixture({ t, files: { 'memory.max': 'not-a-number', 'memory.current': 1 } }), null)
  assert.equal(await readFixture({ t, files: { 'memory.max': GIB, 'memory.current': -1 } }), null)
})

test('default policy alerts after five continuous minutes and clears when pressure drops', async () => {
  let clock = 1_000_000
  let reading = { source: 'cgroup-v2', usedBytes: 90, limitBytes: 100 }
  const monitor = createMemoryPressureMonitor({
    readMemory: async () => reading,
    now: () => clock,
  })
  const first = await monitor.sample()
  assert.equal(first.thresholdPercent, MEMORY_PRESSURE_DEFAULTS.thresholdPercent)
  assert.equal(first.durationMinutes, MEMORY_PRESSURE_DEFAULTS.durationMinutes)
  assert.equal(first.aboveThreshold, true)
  assert.equal(first.sustained, false)
  assert.equal(first.highSince, clock)
  for (let i = 1; i <= 9; i += 1) {
    clock += 30_000
    const result = await monitor.sample()
    assert.equal(result.sustained, false, `must stay below the sustained threshold at ${i * 30}s`)
  }
  clock += 30_000
  const sustained = await monitor.sample()
  assert.equal(sustained.highForMs, 300_000)
  assert.equal(sustained.sustained, true)
  assert.equal(sustained.highSince, first.highSince)

  reading = { source: 'cgroup-v2', usedBytes: 80, limitBytes: 100 }
  clock += 30_000
  const recovered = await monitor.sample()
  assert.equal(recovered.aboveThreshold, false)
  assert.equal(recovered.sustained, false)
  assert.equal(recovered.highSince, null)
  assert.equal(recovered.highForMs, 0)

  reading = { source: 'cgroup-v2', usedBytes: 90, limitBytes: 100 }
  clock += 30_000
  const restarted = await monitor.sample()
  assert.equal(restarted.sustained, false)
  assert.equal(restarted.highSince, clock)
})

test('a sampling gap or read failure restarts the continuous window', async () => {
  let clock = 0
  let reading = { source: 'cgroup-v2', usedBytes: 90, limitBytes: 100 }
  const monitor = createMemoryPressureMonitor({
    readMemory: async () => reading,
    now: () => clock,
  })
  const config = { thresholdPercent: 85, durationMinutes: 1 }
  await monitor.sample(config)
  clock = 30_000
  await monitor.sample(config)

  // A gap larger than the configured maximum proves nothing about the omitted interval.
  clock = 90_000
  const afterGap = await monitor.sample(config)
  assert.equal(afterGap.sustained, false)
  assert.equal(afterGap.highSince, clock)
  assert.equal(afterGap.highForMs, 0)
  clock = 120_000
  assert.equal((await monitor.sample(config)).sustained, false)
  clock = 150_000
  assert.equal((await monitor.sample(config)).sustained, true)

  clock = 180_000
  reading = null
  assert.equal(await monitor.sample(config), null)
  reading = { source: 'cgroup-v2', usedBytes: 90, limitBytes: 100 }
  clock = 210_000
  const afterFailure = await monitor.sample(config)
  assert.equal(afterFailure.sustained, false)
  assert.equal(afterFailure.highSince, clock)

  reading = { source: 'cgroup-v2', usedBytes: 90, limitBytes: 100 }
  const throwing = createMemoryPressureMonitor({
    readMemory: async () => { throw new Error('cgroup inaccessible') },
    now: () => 0,
  })
  assert.equal(await throwing.sample(config), null)
  assert.equal(MEMORY_PRESSURE_MAX_SAMPLE_GAP_MS, 45_000)
})

test('custom threshold, exact boundary and policy changes are reflected in results', async () => {
  let clock = 0
  let reading = { source: 'cgroup-v2', usedBytes: 75, limitBytes: 100 }
  const monitor = createMemoryPressureMonitor({
    readMemory: async () => reading,
    now: () => clock,
  })
  const config = { thresholdPercent: 75, durationMinutes: 1 }
  const exact = await monitor.sample(config)
  assert.equal(exact.thresholdPercent, 75)
  assert.equal(exact.durationMinutes, 1)
  assert.equal(exact.usagePercent, 75)
  assert.equal(exact.aboveThreshold, true, 'the configured threshold is inclusive')
  clock = 30_000
  await monitor.sample(config)
  clock = 60_000
  assert.equal((await monitor.sample(config)).sustained, true)

  // Lowering the threshold while already high starts a fresh window, rather
  // than crediting samples taken under the previous policy.
  const changed = await monitor.sample({ thresholdPercent: 60, durationMinutes: 1 })
  assert.equal(changed.thresholdPercent, 60)
  assert.equal(changed.highSince, clock)
  assert.equal(changed.sustained, false)
  clock = 90_000
  assert.equal((await monitor.sample({ thresholdPercent: 60, durationMinutes: 1 })).sustained, false)
  clock = 120_000
  assert.equal((await monitor.sample({ thresholdPercent: 60, durationMinutes: 1 })).sustained, true)

  reading = { source: 'cgroup-v2', usedBytes: 60, limitBytes: 100 }
  const clamped = await monitor.sample({ thresholdPercent: 200, durationMinutes: 10_000 })
  assert.equal(clamped.thresholdPercent, 100)
  assert.equal(clamped.durationMinutes, 1440)
  assert.equal(clamped.aboveThreshold, false)
})
