// 客户端双语词典聚合器：按域导入 [zh, en] 成对词条，确保双语键严格一一对应、无重复键，
// 并生成供 scripts/client-source.mjs 与 scripts/build-client.mjs (shareLocaleKeys) 消费的标准块。

import common from './common.js'
import overview from './overview.js'
import usage from './usage.js'
import quota from './quota.js'
import sessions from './sessions.js'
import skills from './skills.js'
import backupHealth from './backup-health.js'
import modelsSubagent from './models-subagent.js'

export const LOCALE_DOMAINS = Object.freeze([
  ['common', common],
  ['overview', overview],
  ['usage', usage],
  ['quota', quota],
  ['sessions', sessions],
  ['skills', skills],
  ['backup-health', backupHealth],
  ['models-subagent', modelsSubagent],
])

export function collectSharedLocales() {
  const zh = Object.create(null)
  const en = Object.create(null)
  for (const [domain, entries] of LOCALE_DOMAINS) {
    for (const [key, pair] of Object.entries(entries)) {
      if (key === '__proto__') throw new Error(`invalid locale key in ${domain}: __proto__`)
      if (key in zh) throw new Error(`duplicate locale key "${key}" in ${domain}`)
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') {
        throw new Error(`invalid [zh, en] tuple for locale key "${key}" in ${domain}`)
      }
      zh[key] = pair[0]
      en[key] = pair[1]
    }
  }
  return { zh, en }
}

function quoteSingle(text) {
  return "'" + text
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029') + "'"
}

export function renderSharedLocaleBlock() {
  const { zh, en } = collectSharedLocales()
  const fmt = (obj) => Object.entries(obj)
    .map(([key, value]) => `      ${quoteSingle(key)}: ${quoteSingle(value)},`)
    .join('\n')
  return [
    '// BEGIN shared locale keys',
    '    const zh = {',
    fmt(zh),
    '    }',
    '    const en = {',
    fmt(en),
    '    }',
    '    // END shared locale keys',
  ].join('\n')
}
