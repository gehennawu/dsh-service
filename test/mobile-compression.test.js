import test from 'node:test'
import assert from 'node:assert/strict'
import { ServerResponse } from 'node:http'
import { installMobileResponseCompression } from '../index.js'

function response(t) {
  t.after(installMobileResponseCompression())
  const res = new ServerResponse({ method: 'GET', httpVersionMajor: 1, httpVersionMinor: 1, headers: { 'accept-encoding': 'gzip' } })
  // Capture writes without a socket so the size-limit test can reuse a single buffer.
  const output = []
  res._send = (chunk, encoding, callback) => {
    if (chunk.length) output.push(chunk)
    if (callback) process.nextTick(callback)
    return false
  }
  return { res, output }
}

test('mobile compression emits exactly one length with mixed-case headers', { timeout: 2000 }, async t => {
  const { res } = response(t)
  res.writeHead(200, 'OK', { 'content-type': 'application/json', 'Content-Length': 5000, Vary: 'Origin' })
  await new Promise((resolve, reject) => res.end('x'.repeat(5000), error => error ? reject(error) : resolve()))
  assert.equal(res._header.match(/^content-length:/gim)?.length, 1)
  assert.match(res._header, /vary: Origin, Accept-Encoding/i)
  assert.match(res._header, /content-encoding: gzip/i)
})

test('mobile compression bypasses encoded, raw and transfer-encoded headers', t => {
  for (const headers of [{ 'Content-Encoding': 'br' }, ['Content-Type', 'application/json'], { 'Transfer-Encoding': 'chunked' }]) {
    const { res } = response(t)
    res.setHeader('content-type', 'application/json')
    res.writeHead(200, headers)
    assert.equal(res.headersSent, true)
  }
})

test('mobile compression switches to streaming before concatenating oversized chunks', t => {
  const { res, output } = response(t)
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': 64 * 1024 * 1024 + 1 })
  const block = Buffer.alloc(1024 * 1024)
  for (let i = 0; i < 64; i++) res.write(block)
  assert.equal(res.write('!'), false)
  assert.equal(res.headersSent, true)
  assert.equal(output.filter(item => item === block).length, 64)
  assert.equal(output.at(-1).toString(), '!')
  assert.doesNotMatch(res._header, /content-encoding/i)
})

test('mobile compression settles end callback on disconnect without writing headers', { timeout: 2000 }, async t => {
  const { res } = response(t)
  res.writeHead(200, { 'content-type': 'application/json' })
  res.write('x'.repeat(5000))
  const done = new Promise(resolve => res.end(resolve))
  res.destroy()
  assert.ok(await done instanceof Error)
  assert.equal(res.headersSent, false)
})

test('mobile compression contains asynchronous writeHead failures', { timeout: 2000 }, async t => {
  const { res } = response(t)
  res.writeHead(200, { 'Content-Type': 'application/json', 'x-invalid': 'line\nbreak' })
  const error = await new Promise(resolve => res.end('x'.repeat(5000), resolve))
  assert.equal(error.code, 'ERR_INVALID_CHAR')
  assert.equal(res.destroyed, true)
})
