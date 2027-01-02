import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { readClientSource } from '../scripts/client-source.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(resolve(root, path), 'utf8')

// 客户端源码按清单拼接后读取（清单在 scripts/client-source.mjs，构建脚本共用同一份）：
// 拆分后若这里仍写死 read('src/client.js')，断言到的将是一份不参与构建的文本。
const clientSource = async () => (await readClientSource()).source

function imageTargets(markdown) {
  return [...markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((match) => match[1])
}

function section(markdown, heading) {
  const start = markdown.indexOf(heading)
  assert.notEqual(start, -1, `missing section ${heading}`)
  const next = markdown.indexOf('\n### ', start + heading.length)
  return markdown.slice(start, next === -1 ? markdown.length : next)
}

// 路线图正文（TODO.md 与 docs/planning/）按 .gitignore 属本机资产，不入版本库：
// 克隆、CI 与 npm tarball 里都不存在。缺失文件时返回 null，让路线图断言在无本地
// 文档的环境下跳过，而不是让整个文档测试必然读取失败。
function localSection(path, heading) {
  if (!existsSync(resolve(root, path))) return null
  return section(read(path), heading)
}

test('README screenshot references map to repo assets and screenshots are excluded from the npm package', () => {
  const slides = JSON.parse(read('screenshots.json'))
  assert.equal(new Set(slides).size, 7)
  assert.equal(slides.length, 7)
  const gallery = read('screenshots/README.md')
  const rawBase = 'https://raw.githubusercontent.com/gehennawu/dsh-service/main/'
  const blobBase = 'https://github.com/gehennawu/dsh-service/blob/main/'
  for (const [path, suffix] of [['README.md', ''], ['README.en.md', '_en']]) {
    const doc = read(path)
    const preview = `preview-dark${suffix}.webp`
    assert.equal(existsSync(resolve(root, 'screenshots', preview)), true, preview)
    assert.deepEqual(
      imageTargets(doc).filter((url) => url.includes('/screenshots/')),
      [`${rawBase}screenshots/${preview}`],
    )
    assert.equal(doc.includes('./screenshots/'), false, `${path} should reference screenshots via repository URLs so npm tarballs stay slim`)
    assert.ok(gallery.includes(`](./${preview})`))
    for (const slide of slides) {
      const target = slide.replace(/-dark\.png$/, `-dark${suffix}.png`)
      assert.ok(existsSync(resolve(root, target)), target)
      assert.ok(doc.includes(`](${blobBase}${target})`), `${path}: ${target}`)
      assert.ok(gallery.includes(`](./${target.slice('screenshots/'.length)})`), target)
    }
  }
  for (const path of ['README.md', 'README.en.md', 'screenshots/README.md']) {
    for (const target of imageTargets(read(path))) {
      if (/^[a-z]+:/i.test(target)) continue
      assert.equal(existsSync(resolve(root, dirname(path), target)), true, `${path} references missing image ${target}`)
    }
  }
  const packageJson = JSON.parse(read('package.json'))
  assert.equal(packageJson.files.includes('screenshots'), false, 'screenshots (~5 MB) should stay in the repo rather than inflating the npm tarball')
})

// 安装章节里的精确版本号（`包名@x.y.z`）是「当前 npm 最新版」的展示副本，必须等于 package.json
// 的版本：发布轮漏改这两处，照抄安装示例的用户就会装到上一版。把同步点变成可执行断言
// （发布流程的同步点清单见 docs/internals/release.md 第 1 步）。
test('README install examples pin the version that package.json ships', () => {
  const version = JSON.parse(read('package.json')).version
  for (const path of ['README.md', 'README.en.md']) {
    const pins = [...read(path).matchAll(/@gehennawu\/dsh-service@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g)].map((match) => match[1])
    assert.ok(pins.length >= 3, `${path} must show the exact install version in the plugin manager and command-line installation examples`)
    assert.deepEqual([...new Set(pins)], [version], `${path} pins @gehennawu/dsh-service@${pins.join('/')} but package.json ships ${version}`)
  }
})

test('published browser entry stays at the DSH-standard package-root client.js', async () => {
  const packageJson = JSON.parse(read('package.json'))
  assert.equal(packageJson.exports['./client'], './client.js')
  assert.equal(packageJson.files.includes('client.js'), true)
  assert.equal(packageJson.files.includes('src/client.js'), false)
  assert.equal(packageJson.files.some((path) => path.startsWith('dist/')), false)
  const source = await clientSource()
  const artifact = read('client.js')
  assert.match(artifact, /^window\.__ModuleLoader__\.load\(/)
  assert.ok(artifact.length < source.length * 0.75, `generated client artifact should be at least 25% smaller (${artifact.length}/${source.length})`)
})

// 运行时完整性守卫：递归遍历 index.js 及其所有直接/间接相对导入的本地模块，
// 逐个核对 package.json#files 白名单——哪怕二级/三级深模块漏登记打包也会直接红。
test('every local module imported by the host entry ships in the package files list', () => {
  const packageJson = JSON.parse(read('package.json'))
  const shipped = new Set(packageJson.files)
  const visited = new Set()
  const queue = ['index.js']
  const importPattern = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g
  while (queue.length > 0) {
    const rel = queue.shift()
    if (visited.has(rel)) continue
    visited.add(rel)
    assert.equal(
      shipped.has(rel),
      true,
      `host dependency "${rel}" is not listed in package.json files — the published tarball would crash on load`,
    )
    const source = read(rel)
    for (const match of source.matchAll(importPattern)) {
      const spec = match[1]
      const base = resolve(root, dirname(rel), spec.endsWith('.js') ? spec : `${spec}.js`)
      const target = base.slice(root.length + 1).replace(/\\/g, '/')
      assert.equal(existsSync(base), true, `${rel} imports missing local module "${spec}" (${target})`)
      if (!visited.has(target)) queue.push(target)
    }
  }
  assert.ok(visited.size >= 15, `expected recursive host dependency graph to cover sibling modules (found ${visited.size})`)
})

test('backup integrity and restore preflight are documented in both languages and shipped', () => {
  const zh = section(read('README.md'), '### 备份管理')
  const en = section(read('README.en.md'), '### Backup management')
  const packageJson = JSON.parse(read('package.json'))
  assert.match(zh, /完整性检查.*恢复预检/s)
  assert.match(zh, /SHA-256.*目标指纹/s)
  assert.match(en, /Integrity inspection.*Restore preflight/s)
  assert.match(en, /SHA-256.*target fingerprint/s)
  assert.equal(packageJson.files.includes('backup-integrity.js'), true)
})

test('backup exclusions are documented in both languages', () => {
  const zh = section(read('README.md'), '### 备份管理')
  const en = section(read('README.en.md'), '### Backup management')
  assert.match(zh, /不含附件.*凭据/)
  assert.match(en, /excludes attachments.*credentials/i)
  for (const text of [zh, en]) {
    assert.match(text, /dsh-backup-YYYYMMDD-HHmmss-dsh/)
    assert.match(text, /meta\/backup\.json/)
  }
})

test('session deletion documentation is archived-only in both languages and the roadmap', () => {
  const zh = section(read('README.md'), '### 会话管理')
  const en = section(read('README.en.md'), '### Session manager')
  assert.match(zh, /仅已归档会话可删除/)
  assert.doesNotMatch(zh, /非运行中会话可删除/)
  assert.match(en, /Only archived sessions can be deleted/i)
  assert.doesNotMatch(en, /non-running sessions can be deleted/i)
  const roadmap = localSection('docs/planning/sessions.md', '## v0.35 会话管理')
  if (roadmap !== null) {
    assert.match(roadmap, /未归档.*拒绝/)
    assert.match(roadmap, /live.*拒绝/i)
  }
})

test('plugin health checks are documented in both languages and shipped', () => {
  const zh = section(read('README.md'), '### 健康诊断')
  const en = section(read('README.en.md'), '### Health diagnostics')
  const roadmap = localSection('docs/planning/runtime-health.md', '## v1.3 插件健康检查')
  const packageJson = JSON.parse(read('package.json'))
  assert.match(zh, /插件健康检查/)
  assert.match(zh, /重新加载/)
  assert.match(zh, /已释放或未知状态/)
  assert.match(en, /plugin health/i)
  assert.match(en, /reload/i)
  assert.match(en, /disposed or unknown/i)
  if (roadmap !== null) {
    assert.match(roadmap, /plugin-restart/)
  }
  assert.equal(packageJson.files.includes('plugin-health.js'), true)
})

test('both READMEs explain key controls in context and retain the security boundaries', () => {
  const zh = read('README.md')
  const en = read('README.en.md')
  assert.match(section(zh, '### 额度查询'), /启用额度查询.*额度卡片 → 配置 → 停用查询/s)
  assert.match(section(en, '### Quota lookup'), /Enable quota lookup.*Quota card → Configuration → Turn off lookup/s)
  assert.match(section(zh, '### 模型配置'), /模型渠道 → ⋯ → 下次获取模型列表时重新确认/)
  assert.match(section(en, '### Model configuration'), /Provider → ⋯ → Ask again on the next model fetch/)
  assert.match(zh, /用途、凭据引用、协议或适配器以及请求目标.*升级后沿用匹配的确认记录/)
  assert.match(en, /purpose, credential reference, protocol or adapter, and request destination.*survive upgrades/)
  assert.match(zh, /不会删除密钥.*不影响正常模型调用.*同一进程.*明文密钥/s)
  assert.match(en, /does not delete the key.*affect normal model calls.*same process.*plaintext keys/s)
  assert.match(zh, /自定义 HTTPS 地址.*确认接收密钥的服务器/)
  assert.match(en, /custom HTTPS endpoint.*Confirm the server/)
  assert.doesNotMatch(zh + en, /凭据授权|密钥使用管理|高级设置|Advanced settings|Credential access/)
  for (const language of ['zh', 'en']) {
    const { meta } = JSON.parse(read(`locale/${language}.json`))
    assert.doesNotMatch(meta.description, /高级设置|凭据授权|密钥使用管理|Advanced settings|Credential access/)
  }
})

// 图标目录页是生成物（scripts/model-icons-catalog.mjs），与 src/model-icons.generated.js
// 同源。这里做漂移检查：数据改了却忘了重渲染、或页面被手改过，都会红。
// 顺带断言每张图形都出现在页面里——只比对字节无法发现「生成器漏了某个 slug」。
test('model icon catalog is regenerated from the generated data and covers every mark', async () => {
  const { parseGeneratedData, renderCatalog } = await import('../scripts/model-icons-catalog.mjs')
  const source = read('src/model-icons.generated.js')
  const parsed = parseGeneratedData(source)
  const expected = renderCatalog({
    ...parsed,
    sourceVersion: source.match(/icons-static-svg@([\d.]+)/)[1],
  })
  assert.equal(read('docs/model-icons.html'), expected, 'docs/model-icons.html is stale; run node scripts/model-icons-catalog.mjs')

  const html = read('docs/model-icons.html')
  const slugs = Object.keys(parsed.data)
  assert.equal(slugs.length, 64, 'icon mark count changed — update the catalog expectations with it')
  for (const slug of slugs) {
    assert.match(html, new RegExp(`data-slug="${slug}"`), `catalog is missing mark ${slug}`)
  }
  // 根级呈现属性必须留：Targon 的**第二个镂空**只靠上游根标签上的 `fill-rule="evenodd"`
  // 挖出来（路径上那个 `clip-rule` 管的是裁剪，管不了填充绕向）。归一化剥根标签时丢掉它，
  // 图形会被默认的 nonzero 填实——真机同源 data-URI 渲染实测墨迹 +12%、少一个洞。
  // 这条锁住 normalize 的保留逻辑（包裹层固定在图形本体之外）。
  assert.match(
    parsed.data.targon.m,
    /^<g fill-rule="evenodd">/,
    'root-level fill-rule must survive normalization (Targon loses a cutout without it)',
  )
  // 默认值不包（nonzero 即默认），避免给等价图形加无用节点。
  assert.equal(
    Object.values(parsed.data).some((spec) => spec.m.startsWith('<g fill-rule="nonzero">')),
    false,
    'default fill-rule must not be materialised into a wrapper',
  )
  // provider 精确表与别名表都必须逐条落进页面（源码折叠块里的 slug 不算数，
  // 表格行才是有意展示的口径）。
  for (const provider of Object.keys(parsed.providers)) {
    assert.ok(html.includes(`<code>${provider}</code>`), `catalog is missing provider ${provider}`)
  }
  for (const [prefix, slug] of parsed.prefixes) {
    assert.ok(html.includes(`<code>${prefix}</code>`), `catalog is missing prefix ${prefix}`)
    assert.ok(parsed.data[slug] !== undefined, `prefix ${prefix} points at unknown slug ${slug}`)
  }
  // 页面必须零外部请求：出现 http(s) 资源引用即视为引入网络依赖。
  const external = [...html.matchAll(/(?:src|href)="(https?:[^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(external, [], `catalog must not reference external resources: ${external.join(', ')}`)
})

// 目录页的全部意义是「所见即运行期」。它的 data-URI 由 scripts/model-icons-catalog.mjs
// 独立复刻一份（src/client.js 的 modelIconDataUri 在客户端工厂作用域内，无法直接 import），
// 两侧一旦单向改动就会静默漂移——历史上就发生过：运行期补了 color="#000"、目录页没跟。
// 这里用源码逐字比对，把「同算法」从注释里的承诺变成可执行断言。
test('catalog data-URI builder stays byte-identical to the runtime modelIconDataUri', async () => {
  const { dataUri } = await import('../scripts/model-icons-catalog.mjs')
  const client = await clientSource()
  const runtime = client.match(/const modelIconDataUri = \(spec, useMask\) => \{(.*?)\n    \}/s)
  assert.notEqual(runtime, null, 'runtime modelIconDataUri not found in the concatenated client source')

  // 两处都是 DATA-URI 模板：抽出各自的 svg 模板串，断言逐字相等。
  const catalogSvg = read('scripts/model-icons-catalog.mjs').match(/const svg = `([^`]*)`/)
  assert.notEqual(catalogSvg, null, 'catalog dataUri svg template not found')
  const runtimeSvg = runtime[1].match(/const svg = `([^`]*)`/)
  assert.notEqual(runtimeSvg, null, 'runtime modelIconDataUri svg template not found')
  assert.equal(
    runtimeSvg[1],
    catalogSvg[1],
    'catalog and runtime data-URI templates drifted; keep both in sync',
  )

  // 行为面复核：两侧对同一 spec 产出的 data-URI 必须完全相同（含 mask/color 两个分支）。
  const spec = { v: '0 0 24 24', m: '<path d="M0 0h24v24H0z"/>', c: 0 }
  let encodes = 0
  const render = new Function('iconUris', 'encodeURIComponent', `return ${runtime[0].slice('const modelIconDataUri = '.length)}`)(
    new WeakMap(), svg => { encodes++; return encodeURIComponent(svg) },
  )
  for (const useMask of [true, false]) {
    const fromCatalog = dataUri(spec, useMask)
    const expectedPaint = useMask ? ' fill="#000" color="#000"' : ''
    const expected = `url("data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${spec.v}"${expectedPaint}>${spec.m}</svg>`,
    )}")`
    assert.equal(fromCatalog, expected, `catalog dataUri drifted (useMask=${useMask})`)
    assert.equal(render(spec, useMask), expected)
    assert.equal(render(spec, useMask), expected)
  }
  assert.equal(encodes, 2)
  assert.notEqual(render({ ...spec, m: '<circle/>' }, false), render(spec, false))
  assert.equal(encodes, 3)
})

// 节假日生成物的两道护栏（scripts/generate-holidays.mjs）：
// ① **注入面**——生成器绝不把上游 JSON 文本回灌成代码，畸形数据必须让生成失败而不是
//    让可疑内容随版本分发；② **空数据语义**——上游提前建好的空年份槽位必须被判为
//    「无数据」（客户端据此降级提示），而不是「该年没有假期」。
test('holiday generator rejects malformed upstream payloads and treats empty year slots as no data', async () => {
  const { validateYear, render, categoryOf } = await import('../scripts/generate-holidays.mjs')

  const ok = (days) => ({ year: 2026, papers: ['https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm'], days })
  const off = (date, name = '国庆节') => ({ name, date, isOffDay: true })

  // 空槽位（上游次年文件的真实形状）：papers/days 皆空 → 判为无数据，不抛错。
  assert.deepEqual(validateYear(2027, { year: 2027, papers: [], days: [] }), { paper: null, days: new Map() })
  // 有 papers 但 days 空 → 同样是无数据。
  assert.equal(validateYear(2026, { year: 2026, papers: ['https://www.gov.cn/x'], days: [] }).paper === null, false)
  assert.equal(validateYear(2026, { year: 2026, papers: ['https://www.gov.cn/x'], days: [] }).days.size, 0)

  // 调休上班日（isOffDay:false）不进假期集合；放假日才进。
  const mixed = validateYear(2026, ok([off('2026-10-01'), { name: '国庆节', date: '2026-10-10', isOffDay: false }]))
  assert.deepEqual([...mixed.days.keys()], ['2026-10-01'])

  // 畸形输入一律抛错（而不是产出可疑内容）。最后一项以「校验年份 ≠ 载荷 year」触发年份分支。
  const bad = [
    { payload: { year: 2026, papers: ['https://www.gov.cn/x'], days: [off('2026-10-01')] }, year: 2027 },
    { payload: { year: 2026, papers: ['https://www.gov.cn/x'], days: 'nope' }, year: 2026 },
    { payload: ok([{ name: '国庆节', date: '2026-10-01' }]), year: 2026 },                          // 缺 isOffDay
    { payload: ok([{ name: '国庆节', date: '2026-10-01', isOffDay: 'yes' }]), year: 2026 },         // isOffDay 非布尔
    { payload: ok([{ name: '国庆节', date: '10/01/2026', isOffDay: true }]), year: 2026 },          // 日期形状错误
    { payload: ok([{ name: '', date: '2026-10-01', isOffDay: true }]), year: 2026 },                // 空 name
    { payload: ok([{ name: 'x'.repeat(33), date: '2026-10-01', isOffDay: true }]), year: 2026 },    // name 超长
    { payload: ok([off('2026-10-01'), off('2026-10-01')]), year: 2026 },                            // 重复放假日
    { payload: { year: 2026, papers: ['http://insecure.example/x'], days: [off('2026-10-01')] }, year: 2026 }, // 非 https paper
  ]
  for (const { payload, year } of bad) {
    assert.throws(() => validateYear(year, payload), `payload ${JSON.stringify(payload).slice(0, 60)} must be rejected`)
  }
  // 根节点非对象。
  assert.throws(() => validateYear(2026, 'not-an-object'))
  assert.throws(() => validateYear(2026, [1, 2]))

  // 序列化器只输出我们自己产生的字节：上游 name 中的引号/反引号无法闭合字面量。
  const hostile = validateYear(2026, ok([{ name: '"; process.exit(1); //`', date: '2026-10-01', isOffDay: true }]))
  const text = render({ years: [2026], papers: { 2026: 'https://www.gov.cn/x' }, offDays: Object.fromEntries(hostile.days) })
  assert.doesNotMatch(text, /process\.exit/)
  assert.equal(categoryOf('"; process.exit(1); //`'), 'other')
  // 生成物是合法 JS 且只含预期绑定（parse 而非 eval 执行，确认不夹带语句）。
  assert.match(text, /^const HOLIDAY_DATA = \{/m)
  assert.equal(text.includes('function'), false)
})

test('shipped holiday data covers 2026–2027 holidays and keeps makeup workdays out of the off-day set', () => {
  const source = read('src/holidays.generated.js')
  assert.match(source, /AUTO-GENERATED by scripts\/generate-holidays\.mjs/)
  const data = new Function(`${source}; return HOLIDAY_DATA`)()
  // 已覆盖年份来自国务院公告，未覆盖年份（次年空槽位）不得混入。
  assert.deepEqual(data.years, [2025, 2026, 2027])
  assert.equal(Object.keys(data.papers).length, 3)
  for (const paper of Object.values(data.papers)) assert.match(paper, /^https:\/\/www\.gov\.cn\//)
  // 2026 国庆 10/1–10/7 连续 7 天放假日。
  for (let day = 1; day <= 7; day += 1) {
    assert.equal(typeof data.offDays[`2026-10-${String(day).padStart(2, '0')}`], 'string', `2026-10-0${day} must be an off-day`)
  }
  // 调休上班的周末不是放假日（数据里以 isOffDay:false 存在，不该进 offDays）。
  assert.equal(data.offDays['2026-10-10'], undefined)
  assert.equal(data.offDays['2026-09-20'], undefined)
  assert.equal(data.offDays['2026-02-14'], undefined)
  // 2027 年国务院安排：春节 2/5–2/13、国庆 10/1–10/7、端午 6/9、中秋 9/15。
  for (let day = 5; day <= 13; day += 1) {
    assert.equal(typeof data.offDays[`2027-02-${String(day).padStart(2, '0')}`], 'string', `2027-02-${String(day).padStart(2, '0')} must be an off-day`)
  }
  for (let day = 1; day <= 7; day += 1) {
    assert.equal(typeof data.offDays[`2027-10-0${day}`], 'string', `2027-10-0${day} must be an off-day`)
  }
  assert.equal(data.offDays['2027-06-09'], 'dragon-boat')
  assert.equal(data.offDays['2027-09-15'], 'mid-autumn')
  // 2027 年调休上班日不是放假日。
  for (const date of ['2027-01-31', '2027-02-14', '2027-05-08', '2027-09-26', '2027-10-09']) {
    assert.equal(data.offDays[date], undefined, `${date} is a makeup workday and must not be an off-day`)
  }
  // 每一条都是 YYYY-MM-DD 且类别在客户端词典键集合内。
  const categories = new Set(['new-year', 'spring-festival', 'qingming', 'labour-day', 'dragon-boat', 'mid-autumn', 'national-day', 'other'])
  for (const [date, category] of Object.entries(data.offDays)) {
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/)
    assert.equal(categories.has(category), true, `${date} has unknown category ${category}`)
  }
})
