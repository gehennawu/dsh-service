import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

import { runtimeSmoke } from '../scripts/dsh-runtime-smoke.mjs'

const VERSION = '0.4.0-rc.1'

function makeFake({ mode = 'success', version = VERSION } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-runtime-smoke-test-'))
  const markerDir = join(root, 'markers')
  const prefix = join(root, 'prefix')
  const binDir = join(prefix, 'bin')
  mkdirSync(markerDir, { recursive: true })
  mkdirSync(binDir, { recursive: true })
  const script = `#!/usr/bin/env node
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const markerDir = ${JSON.stringify(markerDir)}
const postsPath = path.join(markerDir, 'posts.jsonl')
const version = ${JSON.stringify(version)}
const mode = ${JSON.stringify(mode)}
const args = process.argv.slice(2)
const save = (name, extra) => fs.writeFileSync(path.join(markerDir, name + '.json'), JSON.stringify({
  args,
  cwd: process.cwd(),
  home: process.env.HOME,
  dshHome: process.env.DSH_HOME,
  hasProfile: Object.prototype.hasOwnProperty.call(process.env, 'DSH_PROFILE'),
  ...extra,
}))
if (args[0] === '--version') {
  save('version')
  if (mode === 'mismatch') {
    process.stdout.write('wrong-version SECRET_TOKEN\\n')
    process.exit(0)
  }
  process.stdout.write(version + '\\n')
  process.exit(0)
}
if (args.includes('--dump-config')) {
  save('init')
  process.stdout.write('ok\\n')
  process.exit(0)
}
if (args[0] === 'plugin') {
  save('install')
  if (mode === 'install-fail') {
    process.stderr.write('registry SECRET_TOKEN\\n')
    process.exit(1)
  }
  process.stdout.write('installed\\n')
  process.exit(0)
}
if (args.includes('--no-open')) {
  save('web', { pid: process.pid })
  if (mode === 'web-fail') process.exit(1)
  const cookie = 'dsh-auth-smoke=test-cookie'
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const auth = (req.headers.cookie || '').includes(cookie)
    if (req.method === 'GET' && url.pathname === '/' && url.searchParams.get('token') === 'test-token') {
      res.writeHead(303, { 'Set-Cookie': cookie + '; HttpOnly; Path=/' })
      res.end()
      return
    }
    if (req.method === 'GET' && url.pathname === '/' && auth) {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<!doctype html><html><body><script>window.__DSH_BOOT__={}</script></body></html>')
      return
    }
    if (req.method === 'POST' && url.pathname === '/dsh-service/version') {
      let raw = ''
      req.on('data', (chunk) => { raw += chunk })
      req.on('end', () => {
        fs.appendFileSync(postsPath, JSON.stringify({ authenticated: auth, raw }) + '\\n')
        if (!auth) {
          if (mode === 'unauth-200') {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end('SECRET_TOKEN')
          } else {
            res.writeHead(mode === 'unauth-403' ? 403 : 401)
            res.end()
          }
          return
        }
        let body = null
        try { body = JSON.parse(raw) } catch (_) {}
        if (mode === 'auth-fail') {
          res.writeHead(500)
          res.end('SECRET_TOKEN')
          return
        }
        if (mode === 'rpc-fail' || !body || body.method !== 'version') {
          res.writeHead(404)
          res.end('SECRET_TOKEN')
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          type: 'server-response',
          rpcId: body.rpcId,
          result: { ok: true, value: { current: version, pluginVersion: 'test' } },
        }))
      })
      return
    }
    res.writeHead(404)
    res.end()
  })
  server.listen(0, '127.0.0.1', () => {
    process.stdout.write('dsh web: http://127.0.0.1:' + server.address().port + '/?token=test-token\\n')
  })
  return
}
process.exit(1)
`
  writeFileSync(join(binDir, 'dsh'), script, { mode: 0o755 })
  return { root, prefix, markerDir }
}

function marker(fake, name) {
  return JSON.parse(readFileSync(join(fake.markerDir, `${name}.json`), 'utf8'))
}

test('browser probe runs after authentication and before teardown, without exposing credentials on error', async t => {
  const fake = makeFake()
  t.after(() => rmSync(fake.root, { recursive: true, force: true }))
  let verified = false
  const report = await runtimeSmoke({ prefix: fake.prefix, version: VERSION, checkBrowser: async ({ origin, cookie }) => {
    const res = await fetch(`${origin}/`, { headers: { Cookie: cookie } })
    verified = res.ok && (await res.text()).includes('__DSH_BOOT__')
    throw new Error(`sensitive ${cookie}`)
  } })
  assert.equal(verified, true)
  assert.equal(report.ok, true, 'RPC status is independent of browser status')
  assert.equal(report.browser.ok, false)
  assert.equal(Object.hasOwn(report, 'fileWrite'), false)
  assert.doesNotMatch(JSON.stringify(report), /sensitive|test-cookie/)
  assert.throws(() => process.kill(marker(fake, 'web').pid, 0), { code: 'ESRCH' })
})

test('runtimeSmoke starts an isolated web, validates the page shell and read-only version RPC', async (t) => {
  const fake = makeFake()
  t.after(() => rmSync(fake.root, { recursive: true, force: true }))
  const priorProfile = process.env.DSH_PROFILE
  process.env.DSH_PROFILE = 'must-not-leak'
  let report
  try {
    report = await runtimeSmoke({ prefix: fake.prefix, version: VERSION })
  } finally {
    if (priorProfile === undefined) delete process.env.DSH_PROFILE
    else process.env.DSH_PROFILE = priorProfile
  }

  assert.equal(report.ok, true, report.detail)
  assert.deepEqual(Object.keys(report).sort(), ['auth', 'detail', 'ok'])
  assert.deepEqual(report.auth, { unauthorizedStatus: 401, authenticatedStatus: 200 })
  assert.match(report.detail, /版本 RPC 通过/)
  const posts = readFileSync(join(fake.markerDir, 'posts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.deepEqual(posts.map((post) => post.authenticated), [false, true])
  assert.equal(posts[0].raw, posts[1].raw)

  const cli = marker(fake, 'version')
  const init = marker(fake, 'init')
  const install = marker(fake, 'install')
  const web = marker(fake, 'web')
  assert.notEqual(cli.home, process.env.HOME)
  assert.equal(cli.hasProfile, false)
  assert.equal(cli.dshHome, join(cli.home, '.dsh'))
  assert.equal(init.home, cli.home)
  assert.equal(install.home, cli.home)
  assert.equal(web.home, cli.home)
  assert.equal(resolve(init.cwd), resolve(cli.home, '..'))
  assert.ok(install.args.includes(`link:${resolve(import.meta.dirname, '..')}`))
  assert.ok(web.args.includes('--no-open'))
  assert.equal(existsSync(cli.home), false)
  assert.equal(existsSync(init.cwd), false)
  assert.throws(() => process.kill(web.pid, 0), { code: 'ESRCH' })
})

test('runtimeSmoke reports CLI version mismatch without exposing command output or leaving temp state', async (t) => {
  const fake = makeFake({ mode: 'mismatch' })
  t.after(() => rmSync(fake.root, { recursive: true, force: true }))
  const report = await runtimeSmoke({ prefix: fake.prefix, version: VERSION })
  assert.equal(report.ok, false)
  assert.deepEqual(report.auth, { unauthorizedStatus: null, authenticatedStatus: null })
  assert.match(report.detail, /版本不匹配/)
  assert.ok(!report.detail.includes('SECRET_TOKEN'))
  assert.ok(!report.detail.includes(fake.root))
  const cli = marker(fake, 'version')
  assert.equal(existsSync(cli.home), false)
})

test('runtimeSmoke treats plugin installation failure as a failure and removes the isolated profile', async (t) => {
  const fake = makeFake({ mode: 'install-fail' })
  t.after(() => rmSync(fake.root, { recursive: true, force: true }))
  const report = await runtimeSmoke({ prefix: fake.prefix, version: VERSION })
  assert.equal(report.ok, false)
  assert.deepEqual(report.auth, { unauthorizedStatus: null, authenticatedStatus: null })
  assert.match(report.detail, /插件挂载失败/)
  assert.ok(!report.detail.includes('SECRET_TOKEN'))
  const init = marker(fake, 'init')
  assert.equal(existsSync(init.home), false)
  assert.equal(existsSync(init.cwd), false)
})

test('runtimeSmoke fails when the authenticated plugin RPC is denied and terminates the web child', async (t) => {
  const fake = makeFake({ mode: 'rpc-fail' })
  t.after(() => rmSync(fake.root, { recursive: true, force: true }))
  const report = await runtimeSmoke({ prefix: fake.prefix, version: VERSION })
  assert.equal(report.ok, false)
  assert.deepEqual(report.auth, { unauthorizedStatus: 401, authenticatedStatus: 404 })
  assert.match(report.detail, /RPC 预检失败/)
  assert.ok(!report.detail.includes('SECRET_TOKEN'))
  const web = marker(fake, 'web')
  assert.throws(() => process.kill(web.pid, 0), { code: 'ESRCH' })
  assert.equal(existsSync(web.home), false)
})

for (const [mode, unauthorizedStatus] of [['unauth-200', 200], ['unauth-403', 403]]) {
  test(`runtimeSmoke rejects anonymous RPC status ${unauthorizedStatus} before authenticating`, async (t) => {
    const fake = makeFake({ mode })
    t.after(() => rmSync(fake.root, { recursive: true, force: true }))
    const report = await runtimeSmoke({ prefix: fake.prefix, version: VERSION })
    assert.equal(report.ok, false)
    assert.deepEqual(report.auth, { unauthorizedStatus, authenticatedStatus: null })
    assert.match(report.detail, /匿名 RPC 未按预期返回 401/)
    assert.ok(!report.detail.includes('SECRET_TOKEN'))
    const posts = readFileSync(join(fake.markerDir, 'posts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    assert.deepEqual(posts.map((post) => post.authenticated), [false])
    const web = marker(fake, 'web')
    assert.throws(() => process.kill(web.pid, 0), { code: 'ESRCH' })
    assert.equal(existsSync(web.home), false)
  })
}

test('runtimeSmoke reports authenticated RPC denial without exposing response contents', async (t) => {
  const fake = makeFake({ mode: 'auth-fail' })
  t.after(() => rmSync(fake.root, { recursive: true, force: true }))
  const report = await runtimeSmoke({ prefix: fake.prefix, version: VERSION })
  assert.equal(report.ok, false)
  assert.deepEqual(report.auth, { unauthorizedStatus: 401, authenticatedStatus: 500 })
  assert.match(report.detail, /认证后只读 RPC/)
  assert.ok(!report.detail.includes('SECRET_TOKEN'))
  const posts = readFileSync(join(fake.markerDir, 'posts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.deepEqual(posts.map((post) => post.authenticated), [false, true])
  assert.equal(posts[0].raw, posts[1].raw)
  const web = marker(fake, 'web')
  assert.throws(() => process.kill(web.pid, 0), { code: 'ESRCH' })
  assert.equal(existsSync(web.home), false)
})

test('runtimeSmoke identifies historical CLI versions that cannot be smoke-tested as unsupported', async (t) => {
  for (const version of ['0.1.1-rc.2', '0.1.5-rc.2']) {
    const fake = makeFake({ version, mode: 'web-fail' })
    t.after(() => rmSync(fake.root, { recursive: true, force: true }))
    const report = await runtimeSmoke({ prefix: fake.prefix, version })
    assert.deepEqual(report, {
      ok: false,
      unsupported: true,
      detail: '旧版 Web 未取得认证入口，无法验证插件 RPC；请复核宿主依赖和启动日志。',
      auth: { unauthorizedStatus: null, authenticatedStatus: null },
    })
    const cli = marker(fake, 'version')
    assert.deepEqual(marker(fake, 'init').args, ['--profile', 'web', '--dump-config'])
    assert.ok(marker(fake, 'web').args.includes('web'))
    assert.equal(existsSync(cli.home), false)
  }
})

test('runtimeSmoke rejects missing arguments before launching a process', async () => {
  const report = await runtimeSmoke({ prefix: '', version: VERSION })
  assert.deepEqual(report, {
    ok: false,
    detail: '参数无效：需要安装前缀和精确版本号。',
    auth: { unauthorizedStatus: null, authenticatedStatus: null },
  })
})
