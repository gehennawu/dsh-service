// pi-ai 目录定位回归（alpha.4 报告 §4.2）：目录必须以“实际在跑的宿主”为锚点。
//
// 覆盖的语义（全部用临时目录造真实安装树，除末尾只读的本机探针外不触碰外部状态）：
//   1. 进程入口（bin / package.json / 包根 / .bin 软链 / file URL）向上认 `name === @deepseek-ai/dsh`；
//   2. npm 嵌套与提升两种布局都能命中 `dist/providers/data`；
//   3. 先定位挂载的 `dsh-llm-pi-ai`，再从它解析 pi-ai —— 与 Node 对适配器的解析一致；
//   4. 适配器缺席、或适配器解析不到自己的 pi-ai 时 fail-closed：宁可返回 null，也不从
//      DSH manifest 借同一安装树里的另一份（可能是错版本）目录；
//   5. 解析结果必须落在本次锚定的安装树内：同机另一套全局安装绝不冒充目标版本；
//   6. 旧宿主 / 无锚点 / 布局漂移时返回 null，`loadPiAiCatalog()` 退化为空索引而不抛错；
//      （Node 22.14 之前没有 module.findPackageJSON，手工候选路径用注入 null 单独覆盖）
//   7. 本机真实宿主只读对照：命中目录与从入口推出、经挂载适配器解析的路径一致。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import * as nodeModule from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { pathToFileURL, fileURLToPath } from 'node:url'

import { loadPiAiCatalog, locateDshPackageJson, locatePiAiDataDir, locatePiAiInstall } from '../model-workbench.js'

const DSH = '@deepseek-ai/dsh'
const LLM_PI_AI = '@deepseek-ai/dsh-llm-pi-ai'
const PI_AI = '@earendil-works/pi-ai'
const findPackageJSON = typeof nodeModule.findPackageJSON === 'function' ? nodeModule.findPackageJSON : null
/** 老 Node 的路径：显式传 null 让实现走手工 node_modules 上溯。 */
const NO_FIND_PACKAGE_JSON = { findPackageJSON: null }

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(value)}\n`)
}

/** 造 `<root>/node_modules/@deepseek-ai/dsh/{package.json,lib/bin.js}`。 */
function createDsh(root, { version = '9.9.9-test', name = DSH } = {}) {
  const packageDir = join(root, 'node_modules', ...DSH.split('/'))
  writeJson(join(packageDir, 'package.json'), { name, version })
  const bin = join(packageDir, 'lib', 'bin.js')
  mkdirSync(dirname(bin), { recursive: true })
  writeFileSync(bin, '// entry\n')
  return { packageDir, bin }
}

/** 造挂载适配器 `<root>/node_modules/@deepseek-ai/dsh-llm-pi-ai`。 */
function createAdapter(root) {
  const packageDir = join(root, 'node_modules', ...LLM_PI_AI.split('/'))
  writeJson(join(packageDir, 'package.json'), { name: LLM_PI_AI, version: '9.9.9-test' })
  return { packageDir }
}

/** 在 `<root>/node_modules/@earendil-works/pi-ai` 造一份可解析的目录数据。 */
function createPiAi(root, { version = '1.8.0-test', channel = 'channel-a', modelId = 'model-a' } = {}) {
  const packageDir = join(root, 'node_modules', ...PI_AI.split('/'))
  writeJson(join(packageDir, 'package.json'), { name: PI_AI, version })
  const dataDir = join(packageDir, 'dist', 'providers', 'data')
  writeJson(join(dataDir, `${channel}.json`), {
    'openai-completions': {
      [modelId]: {
        id: modelId,
        name: modelId,
        baseUrl: 'https://api.example.test/v1',
        contextWindow: 131072,
        maxTokens: 8192,
      },
    },
  })
  return { packageDir, dataDir }
}

function withTempDirSync(run) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-pi-ai-location-'))
  try {
    return run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function withTempDir(run) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-pi-ai-location-'))
  try {
    return await run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('嵌套布局：入口 / 包根 / package.json / file URL 都命中适配器所在安装树', () => {
  withTempDirSync((dir) => {
    const dsh = createDsh(dir)
    createAdapter(dsh.packageDir)
    const pi = createPiAi(dsh.packageDir, { channel: 'nested-channel', modelId: 'nested-model' })
    assert.equal(locatePiAiDataDir(dsh.bin), pi.dataDir)
    assert.equal(locatePiAiDataDir(dsh.packageDir), pi.dataDir)
    assert.equal(locatePiAiDataDir(join(dsh.packageDir, 'package.json')), pi.dataDir)
    assert.equal(locatePiAiDataDir(pathToFileURL(dsh.bin).href), pi.dataDir)
    const install = locatePiAiInstall(dsh.bin)
    assert.equal(install.version, '1.8.0-test')
    assert.equal(install.packageJson, join(pi.packageDir, 'package.json'))
    assert.equal(install.dshPackageJson, join(dsh.packageDir, 'package.json'))
    // 老 Node（无 findPackageJSON）走同一套手工候选。
    assert.equal(locatePiAiDataDir(dsh.bin, NO_FIND_PACKAGE_JSON), pi.dataDir)
  })
})

test('npm 提升布局：适配器与 pi-ai 在安装前缀顶层时仍从入口命中原目录', () => {
  withTempDirSync((dir) => {
    const dsh = createDsh(dir)
    createAdapter(dir)
    const pi = createPiAi(dir, { channel: 'hoisted-channel', modelId: 'hoisted-model' })
    assert.equal(locatePiAiDataDir(dsh.bin), pi.dataDir)
    assert.equal(locatePiAiDataDir(dsh.bin, NO_FIND_PACKAGE_JSON), pi.dataDir)
  })
})

test('.bin/dsh 软链按 realpath 穿透到真正的宿主包', () => {
  withTempDirSync((dir) => {
    const dsh = createDsh(dir)
    createAdapter(dir)
    const pi = createPiAi(dir)
    const shim = join(dir, 'node_modules', '.bin', 'dsh')
    mkdirSync(dirname(shim), { recursive: true })
    symlinkSync(dsh.bin, shim)
    assert.equal(locatePiAiDataDir(shim), pi.dataDir)
  })
})

test('挂载适配器优先：适配器解析到的 pi-ai 胜过 dsh 包内的另一份', () => {
  withTempDirSync((dir) => {
    const dsh = createDsh(dir)
    createPiAi(dsh.packageDir, { channel: 'under-dsh', modelId: 'under-dsh-model' })
    const adapter = createAdapter(dir)
    const adapterPi = createPiAi(adapter.packageDir, { channel: 'under-adapter', modelId: 'under-adapter-model' })
    assert.equal(locatePiAiDataDir(dsh.bin), adapterPi.dataDir)
  })
})

test('适配器解析不到 pi-ai 时 fail-closed：不借 DSH manifest 的嵌套副本', () => {
  withTempDirSync((dir) => {
    const dsh = createDsh(dir)
    // 适配器提升到前缀顶层；DSH 包内另有一份 pi-ai。Node 从适配器的位置解析不到它，
    // 因此这里必须返回 null，绝不能改从 DSH manifest 把那份“碰巧同安装”的目录借来。
    createAdapter(dir)
    createPiAi(dsh.packageDir, { channel: 'under-dsh', modelId: 'under-dsh-model' })
    assert.equal(locatePiAiDataDir(dsh.bin), null)
    assert.equal(locatePiAiDataDir(dsh.bin, NO_FIND_PACKAGE_JSON), null)
  })
})

test('适配器缺席时 fail-closed：即使安装树里有 pi-ai 也不猜', () => {
  withTempDirSync((dir) => {
    const dsh = createDsh(dir)
    createPiAi(dir)
    createPiAi(dsh.packageDir, { channel: 'under-dsh', modelId: 'under-dsh-model' })
    assert.equal(locatePiAiDataDir(dsh.bin), null)
    assert.equal(locatePiAiDataDir(dsh.bin, NO_FIND_PACKAGE_JSON), null)
  })
})

test('解析不越出本次锚定安装树：同机另一套全局安装不会被借用', () => {
  withTempDirSync((dir) => {
    const a = join(dir, 'install-a')
    const b = join(dir, 'install-b')
    const dshA = createDsh(a)
    const dshB = createDsh(b)
    createAdapter(a)
    createAdapter(b)
    const piB = createPiAi(b, { channel: 'channel-b', modelId: 'model-b' })
    // A 的适配器存在但 A 安装缺 pi-ai：宁可降级为 null，也不能读到 B（或机器上的全局安装）。
    assert.equal(locatePiAiDataDir(dshA.bin), null)
    assert.equal(locatePiAiDataDir(dshA.bin, NO_FIND_PACKAGE_JSON), null)
    assert.equal(locatePiAiDataDir(dshB.bin), piB.dataDir)
  })
})

test('旧宿主 / 无锚点 / 布局漂移安全降级为 null，不回落到全局目录', () => {
  withTempDirSync((dir) => {
    const dsh = createDsh(dir)
    // 只有宿主包、没有适配器：本机即使存在全局安装也不得借用。
    assert.equal(locatePiAiDataDir(dsh.bin), null)
    // 适配器在、但 pi-ai 数据目录缺失。
    createAdapter(dir)
    const wrong = join(dir, 'node_modules', ...PI_AI.split('/'))
    writeJson(join(wrong, 'package.json'), { name: PI_AI, version: '1.8.0-test' })
    assert.equal(locatePiAiDataDir(dsh.bin), null)
  })
  assert.equal(locatePiAiDataDir(''), null)
  assert.equal(locatePiAiDataDir(null), null)
  assert.equal(locatePiAiDataDir('/nonexistent/dsh/lib/bin.js'), null)
  const workspaceFile = fileURLToPath(new URL('../model-workbench.js', import.meta.url))
  assert.equal(locatePiAiDataDir(workspaceFile), null)
  // 测试进程本身不在 DSH 安装树内：默认锚点必须安全降级。
  assert.equal(locatePiAiDataDir(), null)
})

test('包名不符的包不被当成宿主（目录名伪装无效）', () => {
  withTempDirSync((dir) => {
    const fake = createDsh(dir, { name: '@example/not-dsh' })
    createAdapter(dir)
    createPiAi(dir)
    assert.equal(locateDshPackageJson(fake.bin), null)
    assert.equal(locatePiAiDataDir(fake.bin), null)
  })
})

test('loadPiAiCatalog 只读锚定安装的目录，缺失时退化为空索引', async () => {
  await withTempDir(async (dir) => {
    const dsh = createDsh(dir)
    createAdapter(dir)
    const pi = createPiAi(dir, { channel: 'anchored-channel', modelId: 'anchored-model' })
    const index = await loadPiAiCatalog({ anchor: dsh.bin })
    assert.equal(index.channelIds.has('anchored-channel'), true)
    assert.equal(index.byModelId.has('anchored-model'), true)
    assert.equal([...index.byModelId.values()].flat().length, 1)
    assert.equal(index.byHost.size > 0, true)
    assert.ok(pi.dataDir.startsWith(dir))

    const empty = await loadPiAiCatalog({ anchor: join(dir, 'absent') })
    assert.equal(empty.channelIds.size, 0)
    assert.equal(empty.byModelId.size, 0)
    const disabled = await loadPiAiCatalog({ anchor: null })
    assert.equal(disabled.channelIds.size, 0)
  })
})

test('loadPiAiCatalog 同样支持嵌套布局', async () => {
  await withTempDir(async (dir) => {
    const dsh = createDsh(dir)
    createAdapter(dsh.packageDir)
    createPiAi(dsh.packageDir, { channel: 'nested-channel', modelId: 'nested-model' })
    const index = await loadPiAiCatalog({ anchor: dsh.bin })
    assert.equal(index.channelIds.has('nested-channel'), true)
    assert.equal(index.byModelId.has('nested-model'), true)
  })
})

// 只读对照：不启动/重启宿主，不写 profile；找不到本机安装或老 Node 时按设计跳过。
const liveDsh = ['/usr/local/bin/dsh', '/usr/bin/dsh'].find((path) => existsSync(path)) ?? null

test('本机真实宿主：入口锚点与 Node 对挂载适配器的解析一致（只读）', { skip: liveDsh === null || findPackageJSON === null }, async () => {
  const install = locatePiAiInstall(liveDsh)
  assert.ok(install !== null, 'expected the running host installation to expose pi-ai')
  assert.ok(existsSync(install.dataDir))
  assert.match(String(install.version), /^\d+\.\d+\.\d+/)
  assert.ok(readdirSync(install.dataDir).some((file) => file.endsWith('.json')))

  const dshPackageJson = locateDshPackageJson(liveDsh)
  assert.ok(dshPackageJson !== null)
  const llmPiAi = findPackageJSON(LLM_PI_AI, dshPackageJson)
  const expected = join(dirname(findPackageJSON(PI_AI, llmPiAi)), 'dist', 'providers', 'data')
  assert.equal(install.dataDir, expected)

  const index = await loadPiAiCatalog({ anchor: liveDsh })
  assert.equal(index.channelIds.size > 0, true)
  assert.equal(index.byModelId.size > 0, true)
})
