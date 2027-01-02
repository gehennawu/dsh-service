import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createHost, waitFor } from './helpers/host-test-helpers.js'

const SKILL_ALPHA = '---\nname: alpha\ndescription: "Alpha skill"\n---\n\nAlpha body.\n'
const SKILL_BETA = '---\nname: beta\ndescription: "Beta skill"\n---\n\nBeta body.\n'
const SKILL_GAMMA = '---\nname: gamma\ndescription: "Gamma skill"\n---\n\nGamma body.\n'
const SKILL_DELTA = '---\nname: delta\ndescription: "Delta skill"\n---\n\nDelta body.\n'
const VALID_REPLACEMENT = '---\nname: outside\ndescription: "Outside skill"\n---\n\nOutside body.\n'

function withAgentsHome(agentsHome, run) {
  const previous = process.env.DSH_AGENTS_HOME
  process.env.DSH_AGENTS_HOME = agentsHome
  return Promise.resolve()
    .then(run)
    .finally(() => {
      if (previous === undefined) delete process.env.DSH_AGENTS_HOME
      else process.env.DSH_AGENTS_HOME = previous
    })
}

async function createFixture(t, { gatedFirst = false, allSkills = false } = {}) {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-skill-recheck-home-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-skill-recheck-ws-'))
  const agentsHome = await mkdtemp(join(tmpdir(), 'dsh-service-skill-recheck-agents-'))
  t.after(() => Promise.all([
    rm(dshHome, { recursive: true, force: true }),
    rm(workspace, { recursive: true, force: true }),
    rm(agentsHome, { recursive: true, force: true }),
  ]))
  await mkdir(join(workspace, '.dsh', 'skills', 'alpha'), { recursive: true })
  await mkdir(join(agentsHome, 'skills'), { recursive: true })
  const matches = {
    alpha: join(workspace, '.dsh', 'skills', 'alpha', 'SKILL.md'),
    beta: join(agentsHome, 'skills', 'beta.md'),
    gamma: join(agentsHome, 'skills', 'gamma.md'),
    delta: join(agentsHome, 'skills', 'delta.md'),
  }
  await writeFile(matches.alpha, SKILL_ALPHA)
  await writeFile(matches.beta, SKILL_BETA)
  if (allSkills) {
    await writeFile(matches.gamma, SKILL_GAMMA)
    await writeFile(matches.delta, SKILL_DELTA)
  }
  const state = { streamCalls: [], gate: null, release: null }
  if (gatedFirst) state.gate = new Promise((resolve) => { state.release = resolve })
  const llm = {
    listProviders: () => [{ id: 'prov', name: 'Provider' }],
    listModels: async () => [{ id: 'm1', name: 'Model One' }],
    stream(options) {
      state.streamCalls.push(options)
      const text = '{"description":"Draft ' + String(state.streamCalls.length) + '","whenToUse":""}'
      if (state.gate !== null && state.streamCalls.length === 1) {
        return (async function* generate() {
          await state.gate
          yield { type: 'text-delta', index: 0, text }
        })()
      }
      return (async function* generate() {
        yield { type: 'text-delta', index: 0, text }
      })()
    },
  }
  const host = createHost({
    services: {
      workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] },
      llm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'prov', model: 'm1' }) },
    },
    env: { DSH_HOME: dshHome },
  })
  t.after(() => {
    state.release?.()
    host.dispose()
  })
  return { dshHome, workspace, agentsHome, matches, state, handler: host.handler }
}

async function waitForSettled(handler) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const status = (await handler('skills-batch-status', {})).value
    if (status.phase !== 'running') return status
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('batch did not settle')
}

test('skills-batch-run rejects a queued plan whose skill content changed before the run', async (t) => {
  const { dshHome, agentsHome, matches, state, handler } = await createFixture(t)
  await withAgentsHome(agentsHome, async () => {
    const planned = await handler('skills-batch-plan', { provider: 'prov', model: 'm1' })
    assert.equal(planned.ok, true)
    assert.deepEqual(planned.value.candidates.map((item) => item.name), ['alpha', 'beta'])
    // 计划确认后、运行前分支切换/同步写入改了技能文件（仍是合法 SKILL.md）。
    await writeFile(matches.beta, SKILL_BETA.replace('Beta body.', 'Beta body changed.'))
    const started = await handler('skills-batch-run', { planId: planned.value.planId })
    assert.equal(started.ok, true)
    const status = await waitForSettled(handler)
    assert.equal(status.phase, 'done')
    assert.equal(status.done, 1)
    assert.deepEqual(status.failures, [{ name: 'beta', reason: 'entry-changed' }])
    // 只有未变化的 alpha 被送进模型，beta 的新内容绝不外发。
    assert.equal(state.streamCalls.length, 1)
    assert.match(state.streamCalls[0].messages[0].content[0].text, /Alpha body/)
    assert.doesNotMatch(state.streamCalls[0].messages[0].content[0].text, /Beta body/)
    const index = JSON.parse(await readFile(join(dshHome, 'dsh-service-skills-index.json'), 'utf8'))
    assert.equal(Object.keys(index.entries).length, 1)
    assert.match(Object.keys(index.entries)[0], /alpha/)
  })
})

test('batch run revalidates realpath, file identity and size limit before sending each item', async (t) => {
  const { workspace, agentsHome, matches, state, handler } = await createFixture(t, { gatedFirst: true, allSkills: true })
  await withAgentsHome(agentsHome, async () => {
    const planned = await handler('skills-batch-plan', { provider: 'prov', model: 'm1' })
    assert.equal(planned.ok, true)
    assert.deepEqual(planned.value.candidates.map((item) => item.name), ['alpha', 'beta', 'delta', 'gamma'])
    const started = await handler('skills-batch-run', { planId: planned.value.planId })
    assert.equal(started.ok, true)
    // 等首批条目穿过运行起始扫描并进入模型调用，再对后续条目做四类变更。
    await waitFor(() => state.streamCalls.length === 1)
    // beta 换成指向合法技能文件的软链：realpath 与文件身份都不再匹配计划。
    const outside = join(workspace, 'outside.md')
    await writeFile(outside, VALID_REPLACEMENT)
    await rm(matches.beta)
    await symlink(outside, matches.beta)
    // gamma 以同内容原子替换：摘要相同但 inode 身份变化，必须被文件身份校验拦下。
    const temp = matches.gamma + '.tmp'
    await writeFile(temp, SKILL_GAMMA)
    await rename(temp, matches.gamma)
    // delta 膨胀超过 512KB 上限：限长读取前就应拒绝，绝不把巨量内容读入并发送。
    await writeFile(matches.delta, SKILL_DELTA + 'x'.repeat(512 * 1024))
    state.release()
    const status = await waitForSettled(handler)
    assert.equal(status.phase, 'done')
    assert.equal(status.done, 1)
    assert.deepEqual(status.failures.map((failure) => failure.name).sort(), ['beta', 'delta', 'gamma'])
    assert.ok(status.failures.every((failure) => failure.reason === 'entry-changed'))
    assert.equal(state.streamCalls.length, 1)
    assert.match(state.streamCalls[0].messages[0].content[0].text, /Alpha body/)
  })
})
