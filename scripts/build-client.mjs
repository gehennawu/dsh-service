import { readFile, writeFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { minify } from 'terser'

import { VERIFIED_DSH_BASELINE, readGitShortHead } from '../compat-self-check.js'
import { checkClientSource, clientSourceBounds } from './check-client-source.mjs'
import { INLINE_ANCHOR as ANCHOR, readClientSource } from './client-source.mjs'
import { minifyInlineCssInSource } from './minify-inline-css.mjs'

// 构建期内联的生成物数据（均由 scripts/ 下的生成器联网生成、已入库）在这里被
// **内联**进客户端源，再一起过 terser：
//   - 构建本身不联网，离线可重现；
//   - 运行期零外部请求，无 CSP/隐私面；
//   - 数据与代码同一次压缩，省掉一次网络往返。
// 插入点是 factory 作用域顶部（`const NS = 'dsh-service'` 之后），apply() 内直接引用
// 这些绑定——引用名必须同时登记在 scripts/check-client-source.mjs 的 ALLOWED_GLOBALS，
// 否则词法检查会把「构建期才存在的全局」当成自由名报错。
//
// 客户端源码可能由多个分片组成（清单在 scripts/client-source.mjs，构建与静态测试
// 共用同一份）：分片不是模块，而是同一个 factory 作用域的连续切片，拼接后仍是一份
// 普通 JS；加载器只认 exports["./client"] 单一产物，故这里也只产出包根 client.js。
const INLINE_BUNDLES = [
  {
    file: '../src/model-icons.generated.js',
    requires: ['MODEL_ICON_DATA', 'MODEL_ICON_PROVIDERS'],
    comment: '模型厂家/渠道图标数据（构建期内联；改动请跑 scripts/generate-model-icons.mjs）',
    generator: 'scripts/generate-model-icons.mjs',
  },
  {
    file: '../src/holidays.generated.js',
    requires: ['HOLIDAY_DATA'],
    comment: '中国法定节假日数据（构建期内联；改动请跑 scripts/generate-holidays.mjs）',
    generator: 'scripts/generate-holidays.mjs',
  },
]

const { source, files } = await readClientSource()

// 拼接后的源码先过词法检查，**再**写产物：少了工厂返回值或引用了分片私有名的源码
// 拼接后依然语法合法，terser 会一路压缩成「能加载但运行期炸」的包，所以闸门必须在
// 这里，而不是发布后靠运行期发现。检查只读 AST，不改源码；失败即中止构建。
{
  const bounds = await clientSourceBounds(files, source.length)
  const { ok, errors } = await checkClientSource(source, { files: bounds })
  if (!ok) {
    throw new Error(
      `client source lexical check failed (${errors.length} finding${errors.length === 1 ? '' : 's'}); ` +
      `client.js was NOT written:\n  - ${errors.join('\n  - ')}`,
    )
  }
}

const at = source.indexOf(ANCHOR)
if (at === -1) throw new Error(`client source anchor not found: ${ANCHOR} (read ${files.join(', ')})`)

// 保留可独立阅读的两份源码词典。只打包纯字符串字面量，按键配对而不依赖译文顺序。
// 运行时保留中文对象，通过同一组键恢复英文对象，不依赖外部语言包。
async function shareLocaleKeys(text) {
  const start = text.indexOf('// BEGIN shared locale keys')
  const end = text.indexOf('// END shared locale keys')
  if (start < 0 || end <= start) throw new Error('missing locale boundaries')
  const { ast } = await minify(text.slice(start, end), {
    compress: false, mangle: false, format: { ast: true, code: false },
  })
  if (ast.body.length !== 2) throw new Error('expected two locale declarations')
  const [zh, en] = ast.body.map((statement, i) => {
    const decl = statement.definitions?.[0]
    if (statement.TYPE !== 'Const' || statement.definitions.length !== 1 ||
        decl.name.name !== ['zh', 'en'][i] || decl.value.TYPE !== 'Object') throw new Error('invalid locale declaration')
    const entries = new Map()
    for (const prop of decl.value.properties) {
      if (prop.TYPE !== 'ObjectKeyVal' || typeof prop.key !== 'string' || prop.key === '__proto__' ||
          prop.value.TYPE !== 'String' || entries.has(prop.key)) throw new Error(`invalid locale entry: ${prop.key}`)
      entries.set(prop.key, prop.value.value)
    }
    return entries
  })
  const keys = Object.keys(Object.fromEntries(zh))
  if (zh.size !== en.size || keys.some(key => !en.has(key))) throw new Error('locale key mismatch')
  const packed = `const zh = ${JSON.stringify(Object.fromEntries(zh))}, en = {};
    { const values = ${JSON.stringify(keys.map(key => en.get(key)))};
      let i = 0; for (const key of Object.keys(zh)) en[key] = values[i++]; }\n`
  return text.slice(0, start) + packed + text.slice(end)
}

let inlined = await shareLocaleKeys(source)
const anchorAt = inlined.indexOf(ANCHOR)
if (anchorAt === -1) throw new Error(`client source anchor lost after shareLocaleKeys: ${ANCHOR}`)
const insertOffset = anchorAt + ANCHOR.length
for (const bundle of INLINE_BUNDLES) {
  const generated = await readFile(new URL(bundle.file, import.meta.url), 'utf8')
  // generated 文件自带 leading 注释行，取其声明本体即可。
  const declarations = generated
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//'))
    .join('\n')
    .trim()

  for (const name of bundle.requires) {
    if (!declarations.includes(name)) {
      throw new Error(`${bundle.file} missing expected declaration ${name}; regenerate with ${bundle.generator}`)
    }
  }

  const block =
    `\n    // ── ${bundle.comment}──\n` +
    declarations
      .split('\n')
      .map((line) => (line.trim() === '' ? '' : '    ' + line))
      .join('\n')

  inlined = inlined.slice(0, insertOffset) + block + inlined.slice(insertOffset)
}

inlined = (await minifyInlineCssInSource(inlined)).code

const result = await minify(inlined, {
  compress: {
    defaults: true,
    passes: 2,
  },
  mangle: true,
  ecma: 2022,
  format: {
    comments: false,
  },
})
if (typeof result.code !== 'string' || result.code === '') throw new Error('terser produced no client artifact')
const target = new URL('../client.js', import.meta.url)
await writeFile(target, result.code + '\n')

// 构建期注入轻量构建元数据（供生产环境无 .git 时自诊断读取）；内容未变则不重写磁盘。
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const buildMetaTarget = new URL('../build-meta.json', import.meta.url)
const nextMeta = `${JSON.stringify({
  buildId: readGitShortHead(repoRoot),
  verifiedBaseline: VERIFIED_DSH_BASELINE,
}, null, 2)}\n`
const prevMeta = await readFile(buildMetaTarget, 'utf8').catch(() => null)
if (prevMeta !== nextMeta) {
  await writeFile(buildMetaTarget, nextMeta)
}
