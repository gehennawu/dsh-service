/**
 * 在隔离的 HOME/profile 中启动一个临时 DSH Web，验证 CLI、插件加载、
 * Web 外壳和只读版本 RPC。只用于冒烟预检，不替代真实浏览器的客户端回归。
 */
import { spawn } from 'node:child_process'
import { accessSync, constants, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PROFILE = 'smoke'
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const CLI_TIMEOUT_MS = 45_000
const INSTALL_TIMEOUT_MS = 90_000
const WEB_START_TIMEOUT_MS = 45_000
const HTTP_TIMEOUT_MS = 10_000
const MAX_STDOUT_BYTES = 64 * 1024
// 旧版用临时 HOME 下的内置 web profile；每次仍实际尝试启动，避免永久跳过。
export const legacyProfile = version => ['0.1.1-rc.2', '0.1.5-rc.2'].includes(version)

const authState = (unauthorizedStatus = null, authenticatedStatus = null) => ({
  unauthorizedStatus,
  authenticatedStatus,
})
const result = (ok, detail, auth = authState()) => ({ ok, detail, auth })
const unsupportedResult = (detail) => ({ ok: false, unsupported: true, detail, auth: authState() })

function isolatedEnvironment(work, home) {
  // Only pass process essentials, never Actions credentials, API keys or the active profile.
  const env = { PATH: process.env.PATH, LANG: 'C.UTF-8' }
  const cache = join(work, 'cache')
  const config = join(work, 'config')
  const data = join(work, 'data')
  const state = join(work, 'state')
  const temp = join(work, 'tmp')
  for (const directory of [cache, config, data, state, temp]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
  }
  return Object.assign(env, {
    HOME: home,
    DSH_HOME: join(home, '.dsh'),
    TMPDIR: temp,
    XDG_CACHE_HOME: cache,
    XDG_CONFIG_HOME: config,
    XDG_DATA_HOME: data,
    XDG_STATE_HOME: state,
    npm_config_cache: join(cache, 'npm'),
    NO_UPDATE_NOTIFIER: '1',
    npm_config_update_notifier: 'false',
    CI: '1',
  })
}

function signalGroup(child, signal) {
  if (!child?.pid) return
  try {
    // Each child is detached, so this reaches descendants spawned by pnpm/DSH.
    process.kill(-child.pid, signal)
  } catch (_) {
    try { child.kill(signal) } catch (_) {}
  }
}

function waitForExit(child, timeoutMs) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise((resolveWait) => {
    let done = false
    const finish = (exited) => {
      if (done) return
      done = true
      clearTimeout(timer)
      child.off('exit', onExit)
      child.off('error', onExit)
      resolveWait(exited)
    }
    const onExit = () => finish(true)
    const timer = setTimeout(() => finish(false), timeoutMs)
    child.once('exit', onExit)
    child.once('error', onExit)
  })
}

async function terminateChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  signalGroup(child, 'SIGTERM')
  if (await waitForExit(child, 1500)) return
  signalGroup(child, 'SIGKILL')
  await waitForExit(child, 1500)
}

function runCommand(bin, args, { env, cwd, timeoutMs, capture = false }) {
  return new Promise((resolveRun) => {
    let child
    let timer
    let finished = false
    let stdout = ''
    const finish = (ok) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      resolveRun({ ok, stdout })
    }
    try {
      child = spawn(bin, args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true,
      })
    } catch (_) {
      resolveRun({ ok: false, stdout: '' })
      return
    }
    if (capture) {
      child.stdout.on('data', (chunk) => {
        if (stdout.length < MAX_STDOUT_BYTES) stdout += chunk.toString('utf8').slice(0, MAX_STDOUT_BYTES - stdout.length)
      })
    } else {
      child.stdout.resume()
    }
    // 失败原因对外只给固定摘要；这里仍消费 stderr，避免管道阻塞。
    child.stderr.resume()
    child.once('error', () => finish(false))
    child.once('exit', (code) => finish(code === 0))
    timer = setTimeout(() => {
      void terminateChild(child).finally(() => finish(false))
    }, timeoutMs)
  })
}

function waitForWebUrl(child, timeoutMs) {
  return new Promise((resolveUrl) => {
    let output = ''
    let done = false
    const finish = (url) => {
      if (done) return
      done = true
      clearTimeout(timer)
      child.stdout.off('data', onData)
      child.off('exit', onExit)
      child.off('error', onExit)
      child.stdout.resume()
      resolveUrl(url)
    }
    const onData = (chunk) => {
      if (output.length < MAX_STDOUT_BYTES) output += chunk.toString('utf8').slice(0, MAX_STDOUT_BYTES - output.length)
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/?\?token=[A-Za-z0-9_-]+/)
      if (!match) return
      try {
        const url = new URL(match[0])
        const token = url.searchParams.get('token')
        if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && token && url.port) {
          finish(url.href)
        }
      } catch (_) {}
    }
    const onExit = () => finish(null)
    const timer = setTimeout(() => finish(null), timeoutMs)
    child.stdout.on('data', onData)
    child.once('exit', onExit)
    child.once('error', onExit)
    child.stderr.resume()
  })
}

function fetchWithTimeout(url, options) {
  return fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) })
}

async function readLimitedText(response, limit) {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let total = 0
  try {
    while (total < limit) {
      const { done, value } = await reader.read()
      if (done) break
      const take = value.subarray(0, limit - total)
      total += take.byteLength
      text += decoder.decode(take, { stream: total < limit })
      if (take.byteLength < value.byteLength) break
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return text
}

function setCookies(response) {
  if (typeof response.headers.getSetCookie === 'function') return response.headers.getSetCookie()
  const header = response.headers.get('set-cookie')
  return header ? [header] : []
}

async function verifyWeb(entryUrl, version, checkBrowser, checkFileWrite, workspaceDir) {
  const auth = await fetchWithTimeout(entryUrl, { redirect: 'manual', headers: { Accept: 'text/html' } })
  const authStatus = auth.status
  const cookie = setCookies(auth)
    .map((item) => item.split(';', 1)[0])
    .find((item) => item.startsWith('dsh-auth-') && item.includes('='))
  await auth.body?.cancel().catch(() => {})
  if (![301, 302, 303, 307, 308].includes(authStatus) || !cookie) {
    return result(false, '隔离 Web 认证失败。')
  }

  const origin = new URL(entryUrl).origin
  const page = await fetchWithTimeout(`${origin}/`, {
    headers: { Accept: 'text/html', Cookie: cookie },
  })
  const pageStatus = page.status
  const contentType = page.headers.get('content-type') ?? ''
  const html = pageStatus === 200 && contentType.toLowerCase().includes('text/html')
    ? await readLimitedText(page, 64 * 1024)
    : ''
  if (pageStatus !== 200 || !/<html[\s>]/i.test(html) || !html.includes('__DSH_BOOT__')) {
    await page.body?.cancel().catch(() => {})
    return result(false, '隔离 Web 页面响应异常。')
  }

  const rpcUrl = `${origin}/dsh-service/version`
  const rpcOptions = {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      type: 'client-request',
      rpcId: 'runtime-smoke-version',
      method: 'version',
      payload: {},
    }),
  }

  // Send the same read-only request before and after authentication.
  const anonymous = await fetchWithTimeout(rpcUrl, rpcOptions)
  const unauthorizedStatus = anonymous.status
  await anonymous.body?.cancel().catch(() => {})
  if (unauthorizedStatus !== 401) return result(false, '匿名 RPC 未按预期返回 401。', authState(unauthorizedStatus, null))

  const rpc = await fetchWithTimeout(rpcUrl, {
    ...rpcOptions,
    headers: { ...rpcOptions.headers, Cookie: cookie },
  })
  const authenticatedStatus = rpc.status
  const rpcAuth = authState(unauthorizedStatus, authenticatedStatus)
  const bodyText = rpc.status === 200 ? await readLimitedText(rpc, 64 * 1024) : ''
  if (rpc.status !== 200) {
    await rpc.body?.cancel().catch(() => {})
    return result(false, '插件认证后只读 RPC 预检失败。', rpcAuth)
  }
  let body
  try { body = JSON.parse(bodyText) } catch (_) { body = null }
  const value = body?.result?.value
  if (body?.type !== 'server-response'
    || body?.rpcId !== 'runtime-smoke-version'
    || body?.result?.ok !== true
    || value?.current !== version
    || typeof value?.pluginVersion !== 'string'
    || !value.pluginVersion) {
    return result(false, '插件只读 RPC 预检失败。', rpcAuth)
  }
  const verified = result(true, '隔离 Web 已加载插件，页面响应正常，匿名 RPC 401、认证后版本 RPC 通过。', rpcAuth)
  if (checkBrowser) {
    // Run only against this process, before its temporary profile is destroyed.
    try {
      verified.browser = await checkBrowser({ origin, cookie })
    } catch {
      verified.browser = { ok: false, detail: '浏览器探针异常', statuses: [], widths: [] }
    }
  }
  if (checkFileWrite) {
    // The real save path: argument-shape breaks in fs.writeText pass every static probe.
    try {
      verified.fileWrite = await checkFileWrite({ origin, cookie, workspaceDir })
    } catch {
      verified.fileWrite = { ok: false, detail: '文件写盘探针异常', steps: [] }
    }
  }
  return verified
}

export async function runtimeSmoke({ prefix, version, checkBrowser, checkFileWrite } = {}) {
  if (typeof prefix !== 'string' || !prefix.trim() || typeof version !== 'string' || !SEMVER_RE.test(version)) {
    return result(false, '参数无效：需要安装前缀和精确版本号。')
  }
  const bin = join(resolve(prefix), 'bin', 'dsh')
  try {
    accessSync(bin, constants.X_OK)
  } catch (_) {
    return result(false, '未找到可执行的 DSH CLI。')
  }

  let work
  let home
  let webChild
  try {
    work = mkdtempSync(join(tmpdir(), 'dsh-runtime-smoke-'))
    home = join(work, 'home')
    mkdirSync(home, { recursive: true, mode: 0o700 })
    const env = isolatedEnvironment(work, home)
    const commandOptions = { env, cwd: work }

    const cli = await runCommand(bin, ['--version'], {
      ...commandOptions,
      timeoutMs: CLI_TIMEOUT_MS,
      capture: true,
    })
    if (!cli.ok) return result(false, 'DSH CLI 版本检查失败。')
    if (cli.stdout.trim() !== version) {
      return result(false, `DSH CLI 版本不匹配（目标 ${version}）。`)
    }
    const legacy = legacyProfile(version)
    const profile = legacy ? 'web' : PROFILE
    const initArgs = legacy ? [] : ['--from-default-profile', 'web']
    const init = await runCommand(bin, ['--profile', profile, ...initArgs, '--dump-config'], {
      ...commandOptions,
      timeoutMs: CLI_TIMEOUT_MS,
    })
    if (!init.ok) return result(false, '隔离 profile 初始化失败。')

    const install = await runCommand(bin, ['plugin', '--profile', profile, 'add', '--offline', `link:${REPO_ROOT}`], {
      ...commandOptions,
      timeoutMs: INSTALL_TIMEOUT_MS,
    })
    if (!install.ok) return result(false, '插件挂载失败（安装或版本门禁异常）。')

    webChild = spawn(bin, ['--profile', profile, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
      ...commandOptions,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    })
    webChild.once('error', () => {})
    const url = await waitForWebUrl(webChild, WEB_START_TIMEOUT_MS)
    if (!url && legacy) return unsupportedResult('旧版 Web 未取得认证入口，无法验证插件 RPC；请复核宿主依赖和启动日志。')
    if (!url) return result(false, '隔离 Web 启动失败或超时。')

    // The isolated Host runs with cwd = work, which it records as every new Session's cwd.
    return await verifyWeb(url, version, checkBrowser, checkFileWrite, work)
  } catch (_) {
    return result(false, '隔离运行预检异常。')
  } finally {
    if (webChild) await terminateChild(webChild)
    if (work) rmSync(work, { recursive: true, force: true })
  }
}
