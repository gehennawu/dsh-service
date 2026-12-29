import assert from 'node:assert/strict'
import test from 'node:test'

import { sourceDiff, SOURCE_DIFF_MAX_CHARS } from '../scripts/dsh-source-diff.mjs'

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function comparePayload(overrides = {}) {
  return { status: 'ahead', ahead_by: 5, behind_by: 0, total_commits: 5, files: [], ...overrides }
}

function treePayload(entries, truncated = false) {
  return {
    sha: 'unused',
    tree: [...entries].map(([path, sha]) => ({ path, mode: '100644', type: 'blob', sha })),
    truncated,
  }
}

function routesFetch(routes, seen = []) {
  return async (url, init) => {
    seen.push({ url, init })
    for (const [marker, makeResponse] of routes) {
      if (url.includes(marker)) return makeResponse(url, init)
    }
    throw new Error(`Unexpected URL in test: ${url}`)
  }
}

function pairTrees(baseEntries, targetEntries = baseEntries, { baseTruncated = false, targetTruncated = false } = {}) {
  return [
    ['/git/trees/dsh-v0.4.0-alpha.3?recursive=1', () => jsonResponse(treePayload(baseEntries, baseTruncated))],
    ['/git/trees/dsh-v0.4.0-rc.1?recursive=1', () => jsonResponse(treePayload(targetEntries, targetTruncated))],
  ]
}

const sampleFiles = [
  { filename: 'packages/core/scope/src/index.ts', status: 'modified', additions: 12, deletions: 3 },
  { filename: 'packages/api/gateway/src/server.ts', status: 'modified', additions: 5, deletions: 8 },
  { filename: 'packages/subagent/src/router.ts', status: 'added', additions: 30, deletions: 0 },
  { filename: 'packages/client/ui-slots/src/slots.ts', status: 'modified', additions: 4, deletions: 1 },
  { filename: 'packages/session/session-persistence/src/store.ts', status: 'removed', additions: 0, deletions: 20 },
  { filename: 'packages/boot/app-boot/src/main.ts', status: 'modified', additions: 2, deletions: 2 },
  { filename: 'package.json', status: 'modified', additions: 3, deletions: 3 },
  { filename: 'docs/upgrade-guide.md', status: 'added', additions: 80, deletions: 0 },
  { filename: 'packages/client/ui-layout/tests/layout.spec.ts', status: 'modified', additions: 1, deletions: 1 },
  { filename: 'packages/client/ui-chat/package.json', status: 'modified', additions: 1, deletions: 1 },
]

test('sourceDiff renders compact categorized impacts, statistics, guides, and tag-correct links', async () => {
  const requests = []
  const output = await sourceDiff('0.4.0-alpha.3', '0.4.0-rc.1', {
    token: 'test-secret-token',
    fetchImpl: routesFetch([['/compare/', () => jsonResponse(comparePayload({ files: sampleFiles }))]], requests),
  })

  assert.equal(requests.length, 1)
  assert.equal(
    requests[0].url,
    'https://api.github.com/repos/deepseek-ai/deepseek-harness/compare/dsh-v0.4.0-alpha.3...dsh-v0.4.0-rc.1',
  )
  assert.equal(requests[0].init.headers.Authorization, 'Bearer test-secret-token')
  assert.equal(requests[0].init.headers.Accept, 'application/vnd.github+json')
  assert.ok(requests[0].init.signal instanceof AbortSignal)
  assert.ok(output.includes('`0.4.0-alpha.3` → `0.4.0-rc.1`'))
  assert.ok(output.includes('5 个提交'))
  assert.ok(output.includes('识别 10 个变更文件'))
  assert.ok(output.includes('目标领先基线'))
  assert.ok(output.includes('插件加载与依赖注入（1）'))
  assert.ok(output.includes('Cordis 服务注入'))
  assert.ok(output.includes('RPC、鉴权与通信（1）'))
  assert.ok(output.includes('子代理、模型路由与工具（1）'))
  assert.ok(output.includes('Web UI 契约与布局（1）'))
  assert.ok(output.includes('会话、持久化与备份（1）'))
  assert.ok(output.includes('启动、终端与维护（1）'))
  assert.ok(output.includes('升级指南候选（1）'))
  assert.ok(output.includes('docs/upgrade-guide.md'))
  assert.ok(output.includes('低信号文件：1 个'))
  assert.ok(output.includes('包清单 1 个'))
  assert.ok(
    output.includes(
      'https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/packages/client/ui-slots/src/slots.ts',
    ),
  )
  assert.ok(
    output.includes(
      'https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.3/packages/session/session-persistence/src/store.ts',
    ),
  )
  assert.ok(!output.includes('blob/dsh-v0.4.0-rc.1/packages/session/session-persistence/src/store.ts'))
  assert.ok(output.includes('https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.4.0-alpha.3...dsh-v0.4.0-rc.1'))
  assert.ok(!output.includes('截断'))
  assert.ok(!output.includes('test-secret-token'))
  assert.ok(output.length < 5000)
})

test('sourceDiff works without a token and never emits an Authorization header', async () => {
  let captured
  const previousGithubToken = process.env.GITHUB_TOKEN
  const previousGhToken = process.env.GH_TOKEN
  process.env.GITHUB_TOKEN = ''
  process.env.GH_TOKEN = ''
  try {
    await sourceDiff('0.4.0-rc.1', '0.4.0-rc.2', {
      fetchImpl: async (_url, init) => {
        captured = init
        return jsonResponse(comparePayload({ total_commits: 1 }))
      },
    })
    assert.equal(captured.headers.Authorization, undefined)
    assert.equal(captured.headers['User-Agent'], 'dsh-service-source-diff')
  } finally {
    if (previousGithubToken === undefined) delete process.env.GITHUB_TOKEN
    else process.env.GITHUB_TOKEN = previousGithubToken
    if (previousGhToken === undefined) delete process.env.GH_TOKEN
    else process.env.GH_TOKEN = previousGhToken
  }
})

test('sourceDiff completes truncated compare paths from two complete recursive trees', async () => {
  const compareFiles = Array.from({ length: 299 }, (_, index) => ({
    filename: `packages/example/pkg-${index}/package.json`,
    status: 'modified',
    additions: 1,
    deletions: 1,
  }))
  compareFiles.push({
    filename: 'packages/client/ui-layout/src/new-name.ts',
    previous_filename: 'packages/client/ui-layout/src/old-name.ts',
    status: 'renamed',
    additions: 2,
    deletions: 1,
  })
  const baseEntries = new Map(compareFiles.map((file) => [file.previous_filename ?? file.filename, 'base-sha']))
  const targetEntries = new Map(compareFiles.map((file) => [file.filename, 'target-sha']))
  const changes = {
    'packages/client/ui-slots/src/slots.ts': ['base-slot', 'target-slot'],
    'packages/client/ui-layout/tests/new.spec.ts': ['base-test', 'target-test'],
    'packages/sandbox/sandbox-policy/src/rule.ts': ['base-policy', 'target-policy'],
  }
  for (const [filename, [baseSha, targetSha]] of Object.entries(changes)) {
    baseEntries.set(filename, baseSha)
    targetEntries.set(filename, targetSha)
  }
  baseEntries.set('packages/session/session-persistence/src/old-store.ts', 'deleted-sha')
  targetEntries.set('packages/api/gateway/src/added-route.ts', 'added-sha')
  targetEntries.set('apps/web/src/NewView.tsx', 'web-sha')
  targetEntries.set('docs/upgrade-guide-rc1.md', 'guide-sha')

  const requests = []
  const output = await sourceDiff('0.4.0-alpha.3', '0.4.0-rc.1', {
    fetchImpl: routesFetch(
      [
        ['/compare/', () => jsonResponse(comparePayload({ files: compareFiles }))],
        ...pairTrees(baseEntries, targetEntries),
      ],
      requests,
    ),
  })

  assert.equal(requests.length, 3)
  assert.equal(
    requests[1].url,
    'https://api.github.com/repos/deepseek-ai/deepseek-harness/git/trees/dsh-v0.4.0-alpha.3?recursive=1',
  )
  assert.equal(
    requests[2].url,
    'https://api.github.com/repos/deepseek-ai/deepseek-harness/git/trees/dsh-v0.4.0-rc.1?recursive=1',
  )
  assert.ok(output.includes('识别 307 个变更文件'))
  assert.ok(output.includes('compare 截断（返回 300 条）'))
  assert.ok(output.includes('两端 git trees 完整'))
  assert.ok(output.includes('compare 之外 +7'))
  assert.ok(output.includes('包清单 299 个'))
  assert.ok(output.includes('Web UI 契约与布局（3）'))
  assert.ok(output.includes('RPC、鉴权与通信（1）'))
  assert.ok(output.includes('启动、终端与维护（1）'))
  assert.ok(output.includes('升级指南候选（1）'))
  assert.ok(output.includes('packages/api/gateway/src/added-route.ts'))
  assert.ok(output.includes('blob/dsh-v0.4.0-rc.1/packages/api/gateway/src/added-route.ts'))
  assert.ok(
    output.includes(
      'blob/dsh-v0.4.0-alpha.3/packages/session/session-persistence/src/old-store.ts',
    ),
  )
  assert.ok(!output.includes('old-name.ts'))
  assert.ok(!output.includes('关键源码可能未被 compare 返回'))
  assert.ok(!output.includes('仅覆盖 compare'))
  assert.ok(output.length <= SOURCE_DIFF_MAX_CHARS)
  assert.ok(output.length < 5000)
})

test('sourceDiff keeps the partial warning when either recursive tree is truncated', async () => {
  const compareFiles = Array.from({ length: 300 }, (_, index) => ({
    filename: `packages/example/pkg-${index}/package.json`,
    status: 'modified',
    additions: 1,
    deletions: 1,
  }))
  const baseEntries = new Map([
    ['packages/api/gateway/src/changed.ts', 'base-sha'],
    ['packages/api/gateway/src/only-base.ts', 'only-base-sha'],
  ])
  const targetEntries = new Map([
    ['packages/api/gateway/src/changed.ts', 'target-sha'],
    ['packages/api/gateway/src/only-target.ts', 'only-target-sha'],
  ])
  const output = await sourceDiff('0.4.0-alpha.3', '0.4.0-rc.1', {
    fetchImpl: routesFetch([
      ['/compare/', () => jsonResponse(comparePayload({ files: compareFiles }))],
      ...pairTrees(baseEntries, targetEntries, { targetTruncated: true }),
    ]),
  })

  assert.ok(output.includes('识别 301 个变更文件'))
  assert.ok(output.includes('至少一端 git trees 也被截断'))
  assert.ok(output.includes('仅补全两端均存在且 SHA 不同的路径（+1）'))
  assert.ok(output.includes('新增/删除仍不可靠，结论不完整'))
  assert.ok(output.includes('packages/api/gateway/src/changed.ts'))
  assert.ok(!output.includes('only-target.ts'))
  assert.ok(!output.includes('only-base.ts'))
  assert.ok(output.length < 5000)
})

test('sourceDiff triggers tree completion for an explicit truncated response below 300 files', async () => {
  const files = sampleFiles.slice(0, 2)
  const entries = new Map(files.map((file) => [file.filename, 'changed-sha']))
  const requests = []
  const output = await sourceDiff('0.4.0-alpha.3', '0.4.0-rc.1', {
    fetchImpl: routesFetch(
      [
        ['/compare/', () => jsonResponse(comparePayload({ files, truncated: true }))],
        ...pairTrees(entries),
      ],
      requests,
    ),
  })
  assert.equal(requests.length, 3)
  assert.ok(output.includes('compare 截断（返回 2 条）'))
  assert.ok(output.includes('两端 git trees 完整'))
  assert.ok(output.includes('识别 2 个变更文件'))
})

test('sourceDiff preserves compare results and warning when tree completion fails', async () => {
  const compareFiles = Array.from({ length: 300 }, (_, index) => ({
    filename: `packages/example/pkg-${index}/package.json`,
    status: 'modified',
    additions: 1,
    deletions: 1,
  }))
  const output = await sourceDiff('0.4.0-alpha.3', '0.4.0-rc.1', {
    fetchImpl: routesFetch([
      ['/compare/', () => jsonResponse(comparePayload({ files: compareFiles }))],
      ['/git/trees/dsh-v0.4.0-alpha.3?recursive=1', () => jsonResponse({ message: 'rate limited' }, 403)],
      ['/git/trees/dsh-v0.4.0-rc.1?recursive=1', () => jsonResponse(treePayload(new Map()))],
    ]),
  })
  assert.ok(output.includes('识别 300 个变更文件'))
  assert.ok(output.includes('git trees 补全失败'))
  assert.ok(output.includes('基线树：HTTP 403（限流或权限）'))
  assert.ok(output.includes('仅覆盖 compare 返回清单'))
  assert.ok(output.includes('包清单占 300 / 300 条'))
  assert.ok(output.includes('关键源码可能未被 compare 返回'))
  assert.ok(!output.includes('rate limited'))
  assert.ok(output.length < 5000)
})

test('sourceDiff converts tree transport and malformed-tree failures into an explicit warning', async () => {
  const compareFiles = Array.from({ length: 300 }, (_, index) => ({
    filename: `packages/client/ui-layout/src/file-${index}.ts`,
    status: 'modified',
    additions: 1,
    deletions: 1,
  }))
  for (const [targetResponse, expected] of [
    [() => { throw new Error('tree network error') }, '目标树：tree network error'],
    [() => jsonResponse({ status: 'bad' }), '目标树：响应缺少 tree 数组'],
    [() => jsonResponse({ tree: [{ path: 42 }] }), '目标树：响应含无效树条目'],
  ]) {
    const output = await sourceDiff('0.4.0-alpha.3', '0.4.0-rc.1', {
      fetchImpl: routesFetch([
        ['/compare/', () => jsonResponse(comparePayload({ files: compareFiles }))],
        ['/git/trees/dsh-v0.4.0-alpha.3?recursive=1', () => jsonResponse(treePayload(new Map()))],
        ['/git/trees/dsh-v0.4.0-rc.1?recursive=1', targetResponse],
      ]),
    })
    assert.ok(output.includes('git trees 补全失败'))
    assert.ok(output.includes(expected))
    assert.ok(output.includes('仅覆盖 compare 返回清单'))
    assert.ok(output.includes('Web UI 契约与布局（300）'))
  }
})

test('sourceDiff enforces the display limit and preserves the compare link', async () => {
  const files = Array.from({ length: 300 }, (_, index) => ({
    filename: `packages/core/agent-loop/src/${'x'.repeat(80)}-${index}.ts`,
    status: 'modified',
    additions: 100000 + index,
    deletions: 200000 + index,
  }))
  const baseEntries = new Map(files.map((file) => [file.filename, 'base']))
  const targetEntries = new Map(files.map((file) => [file.filename, 'target']))
  const output = await sourceDiff('0.4.0-alpha.3', '0.4.0-rc.1', {
    fetchImpl: routesFetch([
      ['/compare/', () => jsonResponse(comparePayload({ total_commits: 300, files }))],
      ...pairTrees(baseEntries, targetEntries),
    ]),
  })
  assert.ok(output.length <= SOURCE_DIFF_MAX_CHARS)
  assert.ok(output.length < 5000)

  const short = await sourceDiff('0.4.0-alpha.3', '0.4.0-rc.1', {
    maxChars: 1000,
    fetchImpl: routesFetch([
      ['/compare/', () => jsonResponse(comparePayload({ files: sampleFiles }))],
    ]),
  })
  assert.ok(short.length <= 1000)
  assert.ok(short.includes('展示长度限制截断'))
  assert.ok(short.includes('GitHub 比较'))
})

test('sourceDiff rejects non-semver inputs without sending a request', async () => {
  let called = false
  const fetchImpl = async () => {
    called = true
    return jsonResponse({})
  }
  for (const [baseline, version] of [
    ['0.4.0/../../other', '0.4.0-rc.2'],
    ['0.4.0-rc.1', '0.4.0-rc.2?x=1'],
    ['', '0.4.0-rc.2'],
    ['0.4.0-rc.1', null],
    ['0.04.0-rc.1', '0.4.0-rc.2'],
  ]) {
    const output = await sourceDiff(baseline, version, { fetchImpl })
    assert.ok(output.includes('DSH 上游源码差异预检失败'))
    assert.ok(output.includes('SemVer'))
  }
  assert.equal(called, false)
})

test('sourceDiff reports identical versions without requesting compare', async () => {
  let called = false
  const output = await sourceDiff('v0.4.0-rc.1', '0.4.0-rc.1', {
    fetchImpl: async () => {
      called = true
      return jsonResponse({})
    },
  })
  assert.equal(called, false)
  assert.ok(output.includes('无需比较源码'))
  assert.ok(output.length < 5000)
})

test('sourceDiff converts compare HTTP failures to bounded Markdown without leaking a token', async () => {
  for (const [status, expected] of [
    [404, 'tag 不存在'],
    [403, '限流或无权限'],
    [429, '限流或无权限'],
    [500, 'HTTP 500'],
  ]) {
    const output = await sourceDiff('0.4.0-rc.1', '0.4.0-rc.2', {
      token: 'secret-value-123',
      fetchImpl: async () => ({ ok: false, status, json: async () => ({ message: 'secret-value-123' }) }),
    })
    assert.ok(output.includes('预检失败'))
    assert.ok(output.includes(expected))
    assert.ok(output.includes('未完成源码比较'))
    assert.ok(output.includes('GitHub 源码比较'))
    assert.ok(!output.includes('secret-value-123'))
    assert.ok(output.length < 5000)
  }
})

test('sourceDiff converts compare network and malformed response failures to Markdown', async () => {
  const network = await sourceDiff('0.4.0-rc.1', '0.4.0-rc.2', {
    token: 'network-secret',
    fetchImpl: async () => {
      throw new Error('boom network-secret')
    },
  })
  assert.ok(network.includes('请求 GitHub compare 失败'))
  assert.ok(network.includes('<REDACTED>'))
  assert.ok(!network.includes('network-secret'))

  const abort = await sourceDiff('0.4.0-rc.1', '0.4.0-rc.2', {
    fetchImpl: async () => {
      const error = new Error('aborted')
      error.name = 'AbortError'
      throw error
    },
  })
  assert.ok(abort.includes('请求超时或被取消'))

  const badJson = await sourceDiff('0.4.0-rc.1', '0.4.0-rc.2', {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('bad json')
      },
    }),
  })
  assert.ok(badJson.includes('无法解析的 JSON'))

  const malformed = await sourceDiff('0.4.0-rc.1', '0.4.0-rc.2', {
    fetchImpl: async () => jsonResponse({ status: 'ahead' }),
  })
  assert.ok(malformed.includes('缺少 files 数组'))
})

test('sourceDiff warns about non-linear compare results and handles malformed files', async () => {
  const diverged = await sourceDiff('0.4.0-rc.1', '0.4.0-rc.2', {
    fetchImpl: async () => jsonResponse(comparePayload({ status: 'diverged', files: [] })),
  })
  assert.ok(diverged.includes('并非基线之后的线性领先版本'))
  assert.ok(diverged.includes('未发现可报告的路径差异'))
  assert.ok(diverged.includes('历史分叉'))

  const weird = await sourceDiff('0.4.0-rc.1', '0.4.0-rc.2', {
    fetchImpl: async () =>
      jsonResponse(comparePayload({ files: [null, { filename: 5 }, { filename: 'unknown.txt', status: 'renamed' }] })),
  })
  assert.ok(weird.includes('识别 1 个变更文件'))
  assert.ok(weird.includes('重命名 1'))
})

test('sourceDiff converts unexpected report-building errors into Markdown without leaking a token', async () => {
  const output = await sourceDiff('0.4.0-rc.1', '0.4.0-rc.2', {
    token: 'fallback-secret',
    fetchImpl: async () =>
      jsonResponse(
        comparePayload({
          files: [{ filename: 'packages/client/ui-layout/src/lone-\uD800.ts', status: 'modified', additions: 1, deletions: 0 }],
        }),
      ),
  })
  assert.ok(output.includes('DSH 上游源码差异预检失败'))
  assert.ok(output.includes('生成源码差异报告失败'))
  assert.ok(output.includes('GitHub 源码比较'))
  assert.ok(!output.includes('fallback-secret'))
  assert.ok(output.length < 5000)
})
