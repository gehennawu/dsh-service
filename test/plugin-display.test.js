import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const manifest = JSON.parse(read('package.json'))

test('plugin display resources are exported and included in the package', () => {
  assert.equal(manifest.exports['./icon'], './icon.svg')
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
  assert.ok(manifest.files.includes('icon.svg'))
  assert.ok(manifest.files.includes('locale/*.json'))
  assert.ok(statSync(new URL('../icon.svg', import.meta.url)).size < 256 * 1024)
})

test('plugin metadata provides meaningful Chinese and English display text', () => {
  for (const language of ['zh', 'en']) {
    const { meta } = JSON.parse(read(`locale/${language}.json`))
    assert.equal(meta.title, 'DSH Service')
    if (language === 'zh') assert.equal(meta.description, manifest.description)
    assert.ok(meta.description.length > 20)
  }
})

test('the external monochrome service mark matches the inline paths and adapts to dark image contexts', () => {
  const svg = read('icon.svg')
  assert.match(svg, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(svg, /viewBox="0 0 36 36"/)
  assert.match(svg, /stroke="currentColor" stroke-width="2\.25"/)
  assert.match(svg, /prefers-color-scheme:dark/)
  const d = read('src/client.js').match(/const SERVICE_MARK_PATH = '([^']+)'/)[1]
  assert.deepEqual([...svg.matchAll(/ d="([^"]+)"/g)].map(m => m[1]), [d, d])
  assert.match(svg, /transform="rotate\(180 18 18\)"/)
  assert.doesNotMatch(svg, /<script|<foreignObject|\bhref\s*=/i)
})
