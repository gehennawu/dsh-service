// Container memory-pressure detection for the overview.
//
// Only Linux cgroup v1/v2 memory accounting is used. When a cgroup does not
// expose a finite, trustworthy memory limit (for example `max` or the v1
// unlimited sentinel), this module reports "unknown" instead of inventing a
// pressure reading from process RSS.

import { readFile as fsReadFile } from 'node:fs/promises'
import path from 'node:path'

export const MEMORY_PRESSURE_DEFAULTS = Object.freeze({
  thresholdPercent: 85,
  durationMinutes: 5,
})
export const MEMORY_PRESSURE_MIN_PERCENT = 1
export const MEMORY_PRESSURE_MAX_PERCENT = 100
export const MEMORY_PRESSURE_MAX_MINUTES = 1440
// Health polls about every 30 seconds. One missed poll breaks the continuity
// proof; jitter below this threshold does not.
export const MEMORY_PRESSURE_MAX_SAMPLE_GAP_MS = 45 * 1000

const MAX_RELIABLE_BYTES = BigInt(Number.MAX_SAFE_INTEGER)

function numeric(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function normalizeThreshold(value, fallback) {
  const parsed = numeric(value)
  if (parsed === null) return fallback
  return Math.min(MEMORY_PRESSURE_MAX_PERCENT, Math.max(MEMORY_PRESSURE_MIN_PERCENT, parsed))
}

function normalizeDuration(value, fallback) {
  const parsed = numeric(value)
  if (parsed === null || parsed <= 0) return fallback
  return Math.min(MEMORY_PRESSURE_MAX_MINUTES, parsed)
}

function parseByteText(raw, allowZero) {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!/^\d+$/.test(text)) return null
  let value
  try {
    value = BigInt(text)
  } catch (_) {
    return null
  }
  if (value < 0n || (!allowZero && value === 0n) || value > MAX_RELIABLE_BYTES) return null
  return Number(value)
}

// v2 uses the literal "max"; v1 commonly exposes a huge unified-limit sentinel.
function parseLimitText(raw) {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (text === '' || text === 'max') return null
  return parseByteText(text, false)
}

function parseStatValue(raw, keys) {
  if (typeof raw !== 'string') return null
  const values = new Map()
  for (const line of raw.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/)
    if (fields.length < 2) continue
    if (values.has(fields[0])) continue
    const value = parseByteText(fields[1], true)
    if (value !== null) values.set(fields[0], value)
  }
  for (const key of keys) {
    if (values.has(key)) return values.get(key)
  }
  return null
}

function parseProcCgroup(raw) {
  let v2Path = null
  let v1Path = null
  if (typeof raw !== 'string') return { v2Path, v1Path }
  for (const line of raw.split(/\r?\n/)) {
    const fields = line.split(':')
    if (fields.length < 3) continue
    const hierarchy = fields[0]
    const controllers = fields[1]
    const cgroupPath = fields.slice(2).join(':')
    if (hierarchy === '0' && controllers === '') {
      if (v2Path === null) v2Path = cgroupPath
    } else if (controllers.split(',').includes('memory')) {
      if (v1Path === null) v1Path = cgroupPath
    }
  }
  return { v2Path, v1Path }
}

function safeJoin(root, cgroupPath) {
  if (typeof cgroupPath !== 'string' || !cgroupPath.startsWith('/') || cgroupPath.includes('\0')) return null
  const segments = cgroupPath.split('/').filter((segment) => segment !== '')
  if (segments.some((segment) => segment === '.' || segment === '..')) return null
  return segments.length === 0 ? root : path.posix.join(root, ...segments)
}

function buildCandidates(root, procText) {
  const { v2Path, v1Path } = parseProcCgroup(procText)
  const candidates = []
  const add = (source, dir) => {
    if (typeof dir !== 'string' || dir === '') return
    if (!candidates.some((candidate) => candidate.source === source && candidate.dir === dir)) {
      candidates.push({ source, dir })
    }
  }
  if (v2Path !== null) {
    const joined = safeJoin(root, v2Path)
    add('cgroup-v2', joined)
    add('cgroup-v2', root)
  }
  const v1Root = path.posix.join(root, 'memory')
  if (v1Path !== null) {
    const joined = safeJoin(v1Root, v1Path)
    add('cgroup-v1', joined)
    add('cgroup-v1', v1Root)
  }
  // Missing/unreadable /proc/self/cgroup: probe the conventional mount roots.
  add('cgroup-v2', root)
  add('cgroup-v1', v1Root)
  return candidates
}

async function readText(read, file) {
  try {
    const value = await read(file, 'utf8')
    return typeof value === 'string' ? value : null
  } catch (_) {
    return null
  }
}

function workingSet(rawUsage, inactiveFile) {
  if (inactiveFile === null) return rawUsage
  return rawUsage > inactiveFile ? rawUsage - inactiveFile : 0
}

async function readV2(read, dir) {
  const maxText = await readText(read, path.posix.join(dir, 'memory.max'))
  const currentText = await readText(read, path.posix.join(dir, 'memory.current'))
  if (maxText === null || currentText === null) return { kind: 'missing' }
  const limitBytes = parseLimitText(maxText)
  if (limitBytes === null) return { kind: 'unreliable' }
  const rawUsage = parseByteText(currentText, true)
  if (rawUsage === null) return { kind: 'unreliable' }
  const statText = await readText(read, path.posix.join(dir, 'memory.stat'))
  const inactiveFile = parseStatValue(statText, ['inactive_file'])
  return {
    kind: 'ok',
    value: {
      source: 'cgroup-v2',
      usedBytes: workingSet(rawUsage, inactiveFile),
      limitBytes,
    },
  }
}

async function readV1(read, dir) {
  const limitText = await readText(read, path.posix.join(dir, 'memory.limit_in_bytes'))
  const usageText = await readText(read, path.posix.join(dir, 'memory.usage_in_bytes'))
  if (limitText === null || usageText === null) return { kind: 'missing' }
  const limitBytes = parseLimitText(limitText)
  if (limitBytes === null) return { kind: 'unreliable' }
  const rawUsage = parseByteText(usageText, true)
  if (rawUsage === null) return { kind: 'unreliable' }
  const statText = await readText(read, path.posix.join(dir, 'memory.stat'))
  const inactiveFile = parseStatValue(statText, ['total_inactive_file', 'inactive_file'])
  return {
    kind: 'ok',
    value: {
      source: 'cgroup-v1',
      usedBytes: workingSet(rawUsage, inactiveFile),
      limitBytes,
    },
  }
}

/**
 * Read the process's cgroup memory accounting. Returns null when not running
 * on Linux, when no cgroup file could be read, or when the limit is not
 * trustworthy (unlimited/v1 sentinel/invalid). The working set excludes
 * inactive file cache, matching common container memory accounting.
 *
 * @param {object} [options]
 * @param {string} [options.platform]
 * @param {string} [options.cgroupRoot] - Cgroup mount root, default /sys/fs/cgroup.
 * @param {string} [options.procCgroupPath] - Membership file, default /proc/self/cgroup.
 * @param {(file: string, encoding: string) => Promise<string>} [options.readFile]
 * @returns {Promise<{source: 'cgroup-v1' | 'cgroup-v2', usedBytes: number, limitBytes: number} | null>}
 */
export async function readCgroupMemory(options = {}) {
  const platform = options.platform ?? process.platform
  if (platform !== 'linux') return null
  const root = typeof options.cgroupRoot === 'string' && options.cgroupRoot !== ''
    ? options.cgroupRoot
    : '/sys/fs/cgroup'
  const procCgroupPath = typeof options.procCgroupPath === 'string' && options.procCgroupPath !== ''
    ? options.procCgroupPath
    : '/proc/self/cgroup'
  const read = typeof options.readFile === 'function' ? options.readFile : fsReadFile
  const procText = await readText(read, procCgroupPath) ?? ''
  for (const candidate of buildCandidates(root, procText)) {
    let result
    try {
      result = candidate.source === 'cgroup-v2'
        ? await readV2(read, candidate.dir)
        : await readV1(read, candidate.dir)
    } catch (_) {
      result = { kind: 'missing' }
    }
    if (result.kind === 'ok') return result.value
    if (result.kind === 'unreliable') return null
  }
  return null
}

function normalizeReading(reading) {
  if (reading === null || typeof reading !== 'object') return null
  const usedBytes = numeric(reading.usedBytes)
  const limitBytes = numeric(reading.limitBytes)
  if (usedBytes === null || limitBytes === null) return null
  if (usedBytes < 0 || limitBytes <= 0 || usedBytes > Number.MAX_SAFE_INTEGER || limitBytes > Number.MAX_SAFE_INTEGER) return null
  const source = reading.source === 'cgroup-v1' || reading.source === 'cgroup-v2' ? reading.source : null
  return { usedBytes, limitBytes, source }
}

/**
 * Create an on-demand sampler. It never creates timers: the caller invokes
 * `sample()` from health polling. `thresholdPercent` and `durationMinutes`
 * (or the factory defaults) are returned in every result so the UI can show
 * and customize the configured policy.
 *
 * @param {object} [options]
 * @param {() => Promise<{source?: string, usedBytes: number, limitBytes: number} | null>} [options.readMemory]
 * @param {object} [options.readOptions] - Passed to readCgroupMemory when readMemory is omitted.
 * @param {() => number} [options.now]
 * @param {number} [options.maxSampleGapMs]
 * @param {number} [options.thresholdPercent]
 * @param {number} [options.durationMinutes]
 */
export function createMemoryPressureMonitor(options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now
  const maxSampleGapMs = Number.isFinite(options.maxSampleGapMs) && options.maxSampleGapMs > 0
    ? options.maxSampleGapMs
    : MEMORY_PRESSURE_MAX_SAMPLE_GAP_MS
  const defaultThreshold = normalizeThreshold(options.thresholdPercent, MEMORY_PRESSURE_DEFAULTS.thresholdPercent)
  const defaultDuration = normalizeDuration(options.durationMinutes, MEMORY_PRESSURE_DEFAULTS.durationMinutes)
  const read = typeof options.readMemory === 'function'
    ? options.readMemory
    : () => readCgroupMemory(options.readOptions)

  let activeThreshold = defaultThreshold
  let activeDuration = defaultDuration
  let lastAt = null
  let highSince = null
  let lastResult = null

  const reset = () => {
    lastAt = null
    highSince = null
    lastResult = null
  }

  const sample = async (config = {}) => {
    const thresholdPercent = normalizeThreshold(
      config.thresholdPercent === undefined ? activeThreshold : config.thresholdPercent,
      activeThreshold,
    )
    const durationMinutes = normalizeDuration(
      config.durationMinutes === undefined ? activeDuration : config.durationMinutes,
      activeDuration,
    )
    const at = now()
    if (!Number.isFinite(at)) {
      reset()
      return null
    }

    let reading
    try {
      reading = normalizeReading(await read())
    } catch (_) {
      reading = null
    }
    if (reading === null) {
      reset()
      return null
    }

    const policyChanged = thresholdPercent !== activeThreshold || durationMinutes !== activeDuration
    if (policyChanged) {
      activeThreshold = thresholdPercent
      activeDuration = durationMinutes
      highSince = null
    }

    const gapBroken = lastAt === null || at < lastAt || at - lastAt > maxSampleGapMs
    const usagePercent = (reading.usedBytes / reading.limitBytes) * 100
    const aboveThreshold = usagePercent >= thresholdPercent
    if (!aboveThreshold) {
      highSince = null
    } else if (policyChanged || gapBroken || highSince === null) {
      highSince = at
    }
    lastAt = at

    const highForMs = aboveThreshold && highSince !== null ? Math.max(0, at - highSince) : 0
    const sustained = aboveThreshold && highForMs >= durationMinutes * 60 * 1000
    lastResult = {
      sampledAt: at,
      source: reading.source,
      usedBytes: reading.usedBytes,
      limitBytes: reading.limitBytes,
      usagePercent,
      thresholdPercent,
      durationMinutes,
      aboveThreshold,
      sustained,
      highSince: aboveThreshold ? highSince : null,
      highForMs,
    }
    return lastResult
  }

  return {
    sample,
    snapshot: () => lastResult,
    reset,
  }
}
