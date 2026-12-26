import assert from 'node:assert/strict'
import test from 'node:test'

import {
  USAGE_SYNC_FAILURE_THRESHOLD_DEFAULT,
  USAGE_SYNC_FAILURE_THRESHOLD_MAX,
  USAGE_SYNC_FAILURE_THRESHOLD_MIN,
  createUsageSyncFailureMonitor,
  normalizeUsageSyncThreshold,
} from '../overview-usage.js'

const indexOf = (...ids) => ({
  updatedAt: 1,
  sessions: Object.fromEntries(ids.map((id) => [id, { revision: 'r1' }])),
})

const snapshotsOf = (...ids) => ids.map((id) => ({ header: { id }, revision: 'r1' }))

function failedAttempt(tracker, beforeIndex, snapshots, withSnapshots = true) {
  const attempt = tracker.begin(beforeIndex)
  if (withSnapshots) attempt.observeSnapshots(snapshots)
  attempt.fail()
}

function successfulAttempt(tracker, beforeIndex, snapshots, afterIndex, withSnapshots = true) {
  const attempt = tracker.begin(beforeIndex)
  if (withSnapshots) attempt.observeSnapshots(snapshots)
  attempt.finish(afterIndex)
}

test('usage sync threshold accepts integers from 1 through 10 and safely defaults otherwise', () => {
  assert.equal(normalizeUsageSyncThreshold(), USAGE_SYNC_FAILURE_THRESHOLD_DEFAULT)
  assert.equal(USAGE_SYNC_FAILURE_THRESHOLD_MIN, 1)
  assert.equal(USAGE_SYNC_FAILURE_THRESHOLD_MAX, 10)
  for (let value = 1; value <= 10; value += 1) assert.equal(normalizeUsageSyncThreshold(value), value)
  assert.equal(normalizeUsageSyncThreshold(0), 1)
  assert.equal(normalizeUsageSyncThreshold(-5), 1)
  assert.equal(normalizeUsageSyncThreshold(11), 10)
  assert.equal(normalizeUsageSyncThreshold(99), 10)
  assert.equal(normalizeUsageSyncThreshold(2.5), 3)
  assert.equal(normalizeUsageSyncThreshold('5'), 3)
  assert.equal(normalizeUsageSyncThreshold(null), 3)
  assert.equal(normalizeUsageSyncThreshold(Number.NaN), 3)
  assert.equal(normalizeUsageSyncThreshold(undefined, 6), 6)
  assert.equal(normalizeUsageSyncThreshold(undefined, 42), 10)
  assert.equal(normalizeUsageSyncThreshold('bad', 0), 1)
})

test('new-session sync failures alert after the configured consecutive threshold and clear on success', () => {
  const tracker = createUsageSyncFailureMonitor()
  const before = indexOf('old')
  const withNew = snapshotsOf('old', 'new')

  failedAttempt(tracker, before, withNew)
  assert.equal(tracker.inspect(3), null)
  failedAttempt(tracker, before, withNew)
  assert.equal(tracker.inspect(3), null)
  failedAttempt(tracker, before, withNew)

  assert.deepEqual(tracker.inspect(3), {
    consecutiveFailures: 3,
    pendingNewSessions: 1,
    threshold: 3,
  })
  assert.equal(tracker.inspect(4), null)
  assert.equal(tracker.inspect(1).consecutiveFailures, 3)
  assert.equal(tracker.inspect(10), null)
  for (let round = 0; round < 7; round += 1) failedAttempt(tracker, before, withNew)
  assert.deepEqual(tracker.inspect(10), {
    consecutiveFailures: 10,
    pendingNewSessions: 1,
    threshold: 10,
  })

  successfulAttempt(tracker, before, withNew, indexOf('old', 'new'))
  assert.equal(tracker.inspect(1), null, 'a successful sync clears the warning immediately')

  // A new streak starts from zero after recovery.
  failedAttempt(tracker, indexOf('old', 'new'), snapshotsOf('old', 'new', 'newer'))
  assert.equal(tracker.inspect(1).consecutiveFailures, 1)
  assert.equal(tracker.inspect(3), null)
})

test('failure rounds without new sessions never alert or build a streak', () => {
  const tracker = createUsageSyncFailureMonitor()
  const before = indexOf('old')
  for (let round = 0; round < 5; round += 1) {
    failedAttempt(tracker, before, snapshotsOf('old'))
    assert.equal(tracker.inspect(1), null)
  }
  // A new session appearing after those unrelated failures needs its own full streak.
  failedAttempt(tracker, before, snapshotsOf('old', 'new'))
  assert.equal(tracker.inspect(1).consecutiveFailures, 1)

  // Once new sessions disappear, further failures do not retain old evidence.
  failedAttempt(tracker, before, snapshotsOf('old'))
  assert.equal(tracker.inspect(1), null)
  failedAttempt(tracker, before, snapshotsOf('old', 'new'))
  assert.equal(tracker.inspect(2), null)
})

test('a successful refresh that still omits an observed new session counts as a real failure', () => {
  const tracker = createUsageSyncFailureMonitor()
  const before = indexOf('old')
  const snapshots = snapshotsOf('old', 'fresh-a', 'fresh-b')
  const partial = indexOf('old', 'fresh-a')

  successfulAttempt(tracker, before, snapshots, partial)
  assert.equal(tracker.inspect(1).consecutiveFailures, 1)
  assert.equal(tracker.inspect(1).pendingNewSessions, 1)
  successfulAttempt(tracker, before, snapshots, partial)
  successfulAttempt(tracker, before, snapshots, partial)
  assert.deepEqual(tracker.inspect(3), {
    consecutiveFailures: 3,
    pendingNewSessions: 1,
    threshold: 3,
  })

  // The old session is irrelevant; only new sessions still missing count.
  successfulAttempt(tracker, before, snapshots, indexOf('old', 'fresh-a', 'fresh-b'))
  assert.equal(tracker.inspect(1), null)

  // A pre-existing session disappearing from the returned index is outside
  // the new-session alert; it must not look like a pending new session.
  successfulAttempt(tracker, before, snapshotsOf('old', 'new'), indexOf('new'))
  assert.equal(tracker.inspect(1), null)
})

test('a failure before snapshots can continue a previously proven pending-session streak', () => {
  const tracker = createUsageSyncFailureMonitor()
  const before = indexOf('old')

  // No evidence yet: a global failure without snapshots must not guess at new sessions.
  failedAttempt(tracker, before, null, false)
  assert.equal(tracker.inspect(1), null)

  failedAttempt(tracker, before, snapshotsOf('old', 'new'))
  failedAttempt(tracker, before, null, false)
  assert.equal(tracker.inspect(1).consecutiveFailures, 2)
  failedAttempt(tracker, before, null, false)
  assert.deepEqual(tracker.inspect(3), {
    consecutiveFailures: 3,
    pendingNewSessions: 1,
    threshold: 3,
  })

  // A successful run clears even if it could not supply snapshot metadata.
  successfulAttempt(tracker, before, null, indexOf('old', 'new'), false)
  assert.equal(tracker.inspect(1), null)
  failedAttempt(tracker, before, null, false)
  assert.equal(tracker.inspect(1), null, 'the earlier evidence was cleared')
})

test('global failures resume counting only while a previous observed pending session remains', () => {
  const tracker = createUsageSyncFailureMonitor()
  const before = indexOf('old')
  failedAttempt(tracker, before, snapshotsOf('old', 'new'), false)
  assert.equal(tracker.inspect(1), null, 'a first failure without snapshots has no new-session proof')

  failedAttempt(tracker, before, snapshotsOf('old', 'new'))
  assert.equal(tracker.inspect(1).consecutiveFailures, 1)
  failedAttempt(tracker, before, null, false)
  assert.equal(tracker.inspect(1).consecutiveFailures, 2)
  // Listing works again and proves there is no new session anymore.
  failedAttempt(tracker, before, snapshotsOf('old'))
  assert.equal(tracker.inspect(1), null)
  failedAttempt(tracker, before, null, false)
  assert.equal(tracker.inspect(1), null)
})

test('malformed snapshots and duplicate session ids are handled without false counts', () => {
  const tracker = createUsageSyncFailureMonitor()
  const before = indexOf('old')
  const malformed = [null, 'bad', { header: null }, { header: {} }, { header: { id: '' } }, { header: { id: 9 } }]
  failedAttempt(tracker, before, malformed)
  assert.equal(tracker.inspect(1), null)

  failedAttempt(tracker, before, [
    ...snapshotsOf('old', 'new'),
    { header: { id: 'new' } },
    { header: { id: 'old' } },
  ])
  assert.deepEqual(tracker.inspect(1), {
    consecutiveFailures: 1,
    pendingNewSessions: 1,
    threshold: 1,
  })

  // Invalid replacement snapshots do not erase an earlier observed pending ID in the same attempt.
  const attempt = tracker.begin(before)
  attempt.observeSnapshots(snapshotsOf('old', 'new'))
  attempt.observeSnapshots(null)
  attempt.fail()
  assert.equal(tracker.inspect(1).consecutiveFailures, 2)
  assert.equal(tracker.inspect(1).pendingNewSessions, 1)
})

test('settled attempts are idempotent and stale overlapping attempts cannot overwrite state', () => {
  const tracker = createUsageSyncFailureMonitor()
  const before = indexOf('old')
  const snapshots = snapshotsOf('old', 'new')

  const attempt = tracker.begin(before)
  attempt.observeSnapshots(snapshots)
  attempt.fail()
  attempt.finish(indexOf('old', 'new'))
  attempt.fail()
  assert.deepEqual(tracker.inspect(1), {
    consecutiveFailures: 1,
    pendingNewSessions: 1,
    threshold: 1,
  })

  const older = tracker.begin(before)
  const newer = tracker.begin(before)
  older.observeSnapshots(snapshots)
  older.fail()
  assert.equal(tracker.inspect(1).consecutiveFailures, 1, 'the stale attempt was ignored')
  newer.observeSnapshots(snapshots)
  newer.finish(indexOf('old', 'new'))
  assert.equal(tracker.inspect(1), null)
})

test('invalid indexes fail open and dispose removes all warnings and ignores late outcomes', () => {
  const tracker = createUsageSyncFailureMonitor()
  for (const invalid of [null, {}, { sessions: null }, { sessions: [] }]) {
    const attempt = tracker.begin(invalid)
    attempt.observeSnapshots(snapshotsOf('new'))
    attempt.fail()
    assert.equal(tracker.inspect(1), null)
  }

  const before = indexOf('old')
  const live = tracker.begin(before)
  live.observeSnapshots(snapshotsOf('old', 'new'))
  live.fail()
  assert.ok(tracker.inspect(1))
  tracker.dispose()
  assert.equal(tracker.inspect(1), null)
  live.finish(indexOf('old', 'new'))
  const late = tracker.begin(before)
  late.fail()
  assert.equal(tracker.inspect(1), null)
  assert.deepEqual(tracker.inspect(1), null)
})

test('a success with no snapshots or with no indexed sessions clears an existing alert', () => {
  const tracker = createUsageSyncFailureMonitor()
  const before = indexOf()
  failedAttempt(tracker, before, snapshotsOf('new'))
  assert.equal(tracker.inspect(1).consecutiveFailures, 1)
  successfulAttempt(tracker, before, snapshotsOf('new'), indexOf('new'))
  assert.equal(tracker.inspect(1), null)

  failedAttempt(tracker, before, snapshotsOf('new'))
  assert.equal(tracker.inspect(1).consecutiveFailures, 1)
  const attempt = tracker.begin(before)
  attempt.finish(indexOf('new')) // no observeSnapshots in this successful run
  assert.equal(tracker.inspect(1), null)
})
