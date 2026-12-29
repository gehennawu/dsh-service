/**
 * Isolated browser regression for the right-sidebar file editor's real write path.
 * The caller owns the temporary DSH process, origin, authenticated cookie and the
 * directory the isolated Host uses as the session workspace (its process cwd).
 *
 * Why this exists (2026-12-29): the release watch reported 0.4.1-alpha.1 fully green
 * while every save from the editor failed, because `fs.writeText` changed its third
 * argument from an optional guard to a required `FsWriteOptions` object. Static stem,
 * slot and service-contract probes cannot see an argument-shape break; only a real
 * read → edit → save → compare-on-disk round trip can. Only a loopback origin is
 * accepted; no credentials, paths or page text leave this module.
 */
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { dismissOnboarding, validateTarget } from './dsh-browser-check.mjs'

export const FILE_WRITE_STEPS = Object.freeze([
  'preview-open', 'saved', 'external-change-reflected', 'back-to-preview', 'stale-rejected', 'forced-overwrite',
  'draft-preserved', 'conflict-shown', 'conflict-overwrite', 'undo-retained', 'undo-restored',
])
const DEFAULT_TIMEOUT_MS = 12_000
const TARGET_NAME = 'dsh-service-watch-probe.md'
const INITIAL = '# watch probe\n\ninitial\n'
const EDITED = '# watch probe\n\nedited in the right sidebar\n'
const EXTERNAL = '# watch probe\n\nwritten by another process\n'
const DRAFT = '# watch probe\n\nunsaved draft kept across reload\n'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function editorRpc(request, origin, method, payload, timeout, rpcId) {
  const response = await request.post(`${origin}/dsh-service/${method}`, {
    data: { type: 'client-request', rpcId, method, payload }, timeout, maxRedirects: 0,
  })
  try {
    if (response.status() !== 200) throw new Error('RPC status')
    const reply = await response.json()
    if (reply?.type !== 'server-response' || reply.rpcId !== rpcId) throw new Error('RPC envelope')
    return reply.result
  } finally {
    await response.dispose()
  }
}

/**
 * Drive the real user path once: new Session → open the file tree → open a Markdown
 * file → enter the plugin editor → save → verify disk → an external rewrite must be
 * reflected by the editor (the Host's fs/observed feed reloads it) → back to preview.
 *
 * Replay the original version through authenticated RPC after the external edit.
 * This exercises the actual conflict guard without racing the editor's auto-reload.
 * Then drive the real UI again for an unsaved draft across an external rewrite:
 * draft preserved → save conflicts and keeps disk → overwrite → undo survives the
 * post-save reload → undo restores the external content.
 * @returns {{ ok: boolean, detail: string, steps: string[] }}
 */
export async function fileWriteCheck({ origin, cookie, workspaceDir } = {}, options = {}) {
  const steps = []
  let target
  let created = false
  try {
    target = validateTarget(origin, cookie)
    if (typeof workspaceDir !== 'string' || !workspaceDir.startsWith('/') || workspaceDir.length < 2) throw new Error('invalid')
  } catch (_) {
    return { ok: false, detail: '文件写盘检查参数无效。', steps }
  }

  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS
  const loadPlaywright = options.loadPlaywright ?? (() => import('playwright'))
  const targetPath = join(workspaceDir, TARGET_NAME)
  let phase = '加载浏览器'
  let browser
  let pageErrors = 0
  try {
    await fs.writeFile(targetPath, INITIAL, { flag: 'wx', mode: 0o600 })
    created = true

    const { chromium } = await loadPlaywright()
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })
    try {
      await context.addCookies([target.cookie])
    } catch (_) { throw new Error('cookie') }
    const page = await context.newPage()
    page.setDefaultTimeout(timeoutMs)
    // Verdict is the disk, not the console: an unconfigured isolated Host logs unrelated
    // console errors on Session creation. Page health stays with browserCheck; only an
    // uncaught exception counts here because it would abort the edit flow itself.
    page.on('pageerror', () => { pageErrors += 1 })
    await page.route('**/*', async (route) => {
      try {
        const url = new URL(route.request().url())
        if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== target.origin) {
          // External badges never leave the runner; aborting images yields misleading console errors.
          if (route.request().resourceType() === 'image') {
            await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' })
          } else await route.abort()
        } else {
          await route.continue()
        }
      } catch (_) {
        try { await route.abort() } catch (_) {}
      }
    })
    const clean = () => {
      if (pageErrors > 0) throw new Error('page errors')
    }

    phase = '页面加载'
    await page.goto(`${target.origin}/`, { waitUntil: 'domcontentloaded', timeout: timeoutMs })
    await page.waitForTimeout(4000)
    await dismissOnboarding(page)

    // A fresh profile has no default workspace ("Unable to create default workspace").
    // Pick the caller's directory through the real picker: Edit path → Enter → Open.
    // Hosts that already have a default workspace never render this button.
    phase = '选择工作区'
    const choose = page.getByRole('button', { name: /^(Choose workspace|选择工作区)/i }).first()
    if (await choose.count() > 0 && await choose.isVisible()) {
      await choose.click({ timeout: timeoutMs })
      await page.waitForTimeout(800)
      const input = page.locator('[role="dialog"] input[aria-label="Edit path"]').first()
      if (!(await input.count())) {
        await page.getByRole('button', { name: /^Edit path$/i }).first().click({ timeout: timeoutMs })
        await page.waitForTimeout(500)
      }
      const pathInput = page.locator('[role="dialog"] input[aria-label="Edit path"]').first()
      await pathInput.fill(workspaceDir)
      await pathInput.press('Enter')
      await page.waitForTimeout(800)
      const open = page.getByRole('button', { name: /^(Open|打开)$/ }).first()
      await open.click({ timeout: timeoutMs })
      await page.waitForSelector('[role="dialog"]', { state: 'detached', timeout: timeoutMs })
      await page.waitForTimeout(1200)
    }

    phase = '新建会话'
    await page.locator('button[aria-label="New session"], button[aria-label="新建会话"]').first().click({ timeout: timeoutMs })
    await page.waitForTimeout(3500)
    clean()

    phase = '展开右栏'
    const expand = page.locator('[aria-label="Open right sidebar"], [aria-label="打开右侧边栏"], [aria-label*="right sidebar" i]').first()
    if (await expand.count() > 0 && await expand.isVisible()) {
      await expand.click({ timeout: timeoutMs })
      await page.waitForTimeout(1200)
    }
    phase = '打开文件树'
    const filesEntry = page.locator('[data-sidebar-right-guide-entry]', { hasText: /文件|Files|Workspace files/i }).first()
    await filesEntry.click({ timeout: timeoutMs })
    await page.waitForSelector('[data-files-entry]', { timeout: timeoutMs })

    // The Host records its own process directory as the Session cwd. Confirm the tree is
    // rooted where the caller said before touching anything, so a mismatch fails closed.
    phase = '核对工作区根'
    const root = await page.locator('[data-files-root]').first().getAttribute('data-files-root')
    if (root !== workspaceDir) throw new Error('workspace root mismatch')
    clean()

    phase = '打开目标文件'
    await page.locator('[data-files-entry]', { hasText: TARGET_NAME }).first().click({ timeout: timeoutMs })
    await page.waitForSelector('[data-document-viewer-menu]', { timeout: timeoutMs })
    clean()
    steps.push('preview-open')

    phase = '进入编辑器'
    await page.locator('[data-dshsvc-editor-entry]').first().click({ timeout: timeoutMs })
    await page.waitForSelector('[data-dshsvc-editor]', { timeout: timeoutMs })
    const textarea = page.locator('[data-testid=file-editor-textarea]')
    if (await textarea.inputValue() !== INITIAL) throw new Error('unexpected initial file')
    await textarea.fill(EDITED)
    clean()

    // The notice element only renders on failure, so the disk is the success signal.
    const waitForDisk = async (predicate) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const notice = await page.locator('[data-testid=file-editor-notice]').first().textContent({ timeout: 500 }).catch(() => '')
        if (notice && notice.trim() !== '') throw new Error('editor reported a failure')
        if (predicate(await fs.readFile(targetPath, 'utf8'))) return
        await sleep(150)
      }
      throw new Error('disk did not change')
    }

    phase = '保存'
    const [save] = await Promise.all([
      page.waitForResponse(`${target.origin}/dsh-service/file-write`, { timeout: timeoutMs }),
      page.locator('[data-testid=file-editor-save]').click({ timeout: timeoutMs }),
    ])
    const { address, version, force } = save.request().postDataJSON().payload
    if (!version || force || (await save.json()).result?.ok !== true) throw new Error('guarded save failed')
    await waitForDisk((text) => text === EDITED)
    steps.push('saved')
    clean()

    // An external rewrite must reach the editor: this proves the save path and the
    // observation feed share the same file identity the Host records for the Session.
    phase = '外部改动同步'
    await sleep(1100)
    await fs.writeFile(targetPath, EXTERNAL)
    await page.waitForFunction(
      (expected) => document.querySelector('[data-testid=file-editor-textarea]')?.value === expected,
      EXTERNAL,
      { timeout: timeoutMs },
    )
    steps.push('external-change-reflected')
    clean()

    phase = '返回预览'
    await page.locator('[data-testid=file-editor-preview]').click({ timeout: timeoutMs })
    await page.waitForSelector('[data-dshsvc-editor]', { state: 'detached', timeout: timeoutMs })
    steps.push('back-to-preview')
    clean()

    phase = '过期版本保护'
    const rpc = (method, payload, id) => editorRpc(context.request, target.origin, method, { address, ...payload }, timeoutMs, id)
    const current = await rpc('file-read', {}, 'watch-read')
    if (!current?.ok || current.value.path !== targetPath || current.value.text !== EXTERNAL || current.value.version === version) throw new Error('wrong target')
    const stale = await rpc('file-write', { version, text: 'stale' }, 'watch-stale')
    const code = typeof stale?.error === 'string' ? stale.error : stale?.error?.message
    if (stale?.ok !== false || code !== 'file-stale' || await fs.readFile(targetPath, 'utf8') !== EXTERNAL) throw new Error('stale guard failed')
    steps.push('stale-rejected')

    phase = '强制覆盖'
    const forced = await rpc('file-write', { version, force: true, text: INITIAL }, 'watch-force')
    if (!forced?.ok || await fs.readFile(targetPath, 'utf8') !== INITIAL || ((await fs.stat(targetPath)).mode & 0o777) !== 0o600) throw new Error('overwrite failed')
    steps.push('forced-overwrite')
    clean()

    // The RPC steps above left the editor in preview mode and the disk holding INITIAL.
    phase = '重新进入编辑器'
    await page.locator('[data-dshsvc-editor-entry]').first().click({ timeout: timeoutMs })
    await page.waitForSelector('[data-dshsvc-editor]', { timeout: timeoutMs })
    await page.waitForFunction(
      (expected) => document.querySelector('[data-testid=file-editor-textarea]')?.value === expected,
      INITIAL,
      { timeout: timeoutMs },
    )
    await textarea.fill(DRAFT)
    clean()

    // Keep an unsaved draft on screen while another process rewrites the file. Poll the
    // DOM so a transient reset (the old auto-reload symptom) cannot pass by timing luck.
    phase = '草稿保留'
    await fs.writeFile(targetPath, EXTERNAL)
    const readDraft = () => page.evaluate(() => document.querySelector('[data-testid=file-editor-textarea]')?.value ?? null)
    const settleMs = Number.isFinite(options.draftSyncWaitMs) && options.draftSyncWaitMs >= 0 ? options.draftSyncWaitMs : 3500
    const draftDeadline = Date.now() + settleMs
    do {
      const value = await readDraft()
      // A brief loading phase may hide the textarea, but it must never show external content.
      if (value !== null && value !== DRAFT) throw new Error('draft replaced after external change')
      await sleep(100)
    } while (Date.now() < draftDeadline)
    if (await readDraft() !== DRAFT) throw new Error('draft lost after external change')
    if (await fs.readFile(targetPath, 'utf8') !== EXTERNAL) throw new Error('external write missing')
    steps.push('draft-preserved')
    clean()

    phase = '草稿保存冲突'
    await page.locator('[data-testid=file-editor-save]').click({ timeout: timeoutMs })
    await page.waitForSelector('[data-testid=file-editor-conflict]', { state: 'visible', timeout: timeoutMs })
    if (await readDraft() !== DRAFT) throw new Error('draft lost in conflict')
    if (await fs.readFile(targetPath, 'utf8') !== EXTERNAL) throw new Error('conflict overwrote disk')
    steps.push('conflict-shown')
    clean()

    phase = '确认强制覆盖'
    await page.locator('[data-testid=file-editor-conflict-overwrite]').first().click({ timeout: timeoutMs })
    await waitForDisk((text) => text === DRAFT)
    await page.waitForSelector('[data-testid=file-editor-conflict]', { state: 'detached', timeout: timeoutMs })
    steps.push('conflict-overwrite')
    clean()

    // The Host's fs/observed feed re-reads the saved file. Undo must survive that reload.
    phase = '撤销保留'
    await page.waitForSelector('[data-testid=file-editor-undo]', { state: 'visible', timeout: timeoutMs })
    const undoDeadline = Date.now() + settleMs
    do {
      const state = await page.evaluate(() => ({
        undo: document.querySelector('[data-testid=file-editor-undo]') !== null,
        text: document.querySelector('[data-testid=file-editor-textarea]')?.value ?? null,
      }))
      if (!state.undo) throw new Error('undo lost after reload')
      await sleep(100)
    } while (Date.now() < undoDeadline)
    if (await readDraft() !== DRAFT) throw new Error('saved draft missing after reload')
    if (await fs.readFile(targetPath, 'utf8') !== DRAFT) throw new Error('saved draft missing')
    steps.push('undo-retained')
    clean()

    phase = '撤销恢复'
    await page.locator('[data-testid=file-editor-undo]').first().click({ timeout: timeoutMs })
    await page.waitForSelector('[data-testid=file-editor-confirm-save]', { state: 'visible', timeout: timeoutMs })
    await page.locator('[data-testid=file-editor-confirm-save]').first().click({ timeout: timeoutMs })
    await waitForDisk((text) => text === EXTERNAL)
    steps.push('undo-restored')
    clean()

    return { ok: true, detail: '右栏真实保存、外部同步、冲突覆盖、草稿保护及撤销恢复通过。', steps }
  } catch (_) {
    return { ok: false, detail: `文件写盘回归失败：${phase}。`, steps }
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (created) await fs.rm(targetPath, { force: true }).catch(() => {})
  }
}
