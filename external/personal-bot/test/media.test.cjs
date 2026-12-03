const { afterEach, test } = require('node:test')
const assert = require('node:assert/strict')
const dns = require('node:dns').promises
const { detectImageMime, extractImageSources, fetchImageInput } = require('../src/media.ts')

const originalFetch = global.fetch
const originalLookup = dns.lookup

afterEach(() => {
  global.fetch = originalFetch
  dns.lookup = originalLookup
})

const validPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')
const validJpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10])
const validGif = Buffer.from('GIF89a\x01\x00')
const validWebp = Buffer.from('RIFF\x00\x00\x00\x00WEBP')

test('detectImageMime recognizes PNG, JPEG, GIF, WebP and rejects others', () => {
  assert.equal(detectImageMime(validPng), 'image/png')
  assert.equal(detectImageMime(validJpeg), 'image/jpeg')
  assert.equal(detectImageMime(validGif), 'image/gif')
  assert.equal(detectImageMime(validWebp), 'image/webp')
  assert.equal(detectImageMime(Buffer.from('hello world')), undefined)
})

test('fetchImageInput decodes data URIs and downloads safe HTTPS images by magic bytes', async () => {
  const fromData = await fetchImageInput(`data:image/png;base64,${validPng.toString('base64')}`)
  assert.equal(fromData.mimeType, 'image/png')
  assert.equal(fromData.base64, validPng.toString('base64'))

  let seen
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }]
  global.fetch = async (url, options) => {
    seen = { url: String(url), options }
    return new Response(validJpeg, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } })
  }
  const fromRemote = await fetchImageInput('https://multimedia.nt.qq.com.cn/download?fileid=abc')
  assert.equal(seen.url, 'https://multimedia.nt.qq.com.cn/download?fileid=abc')
  assert.equal(seen.options.redirect, 'error')
  assert.equal(fromRemote.mimeType, 'image/jpeg')
  assert.match(fromRemote.dataUrl, /^data:image\/jpeg;base64,/)
})

test('fetchImageInput blocks unsafe URLs, invalid image payloads, and oversized streams', async () => {
  let requests = 0
  global.fetch = async () => { requests++; throw new Error('should not fetch') }
  for (const bad of [
    'http://example.com/a.png',
    'https://localhost/a.png',
    'https://127.0.0.1/a.png',
    'https://192.168.1.5/a.png',
    'https://10.0.0.2/a.png',
    'https://169.254.169.254/latest',
    'https://user:pass@example.com/a.png',
    'https://example.com:8443/a.png',
    'https://localhost./a.png',
    'https://printer.local./a.png',
    'file:///etc/passwd',
    'data:text/plain;base64,SGVsbG8=',
  ]) {
    await assert.rejects(fetchImageInput(bad), /安全|格式|不对劲/)
  }
  assert.equal(requests, 0)

  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }]
  global.fetch = async () => new Response(Buffer.from('not-an-image'), { status: 200 })
  await assert.rejects(fetchImageInput('https://example.com/fake.png'), /格式卡比看不懂/)

  let cancelled = false
  global.fetch = async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)) },
    cancel() { cancelled = true },
  }))
  await assert.rejects(fetchImageInput('https://example.com/huge.png'), /4 MiB/)
  assert.equal(cancelled, true)
})

test('fetchImageInput blocks DNS resolutions to private/reserved IPv4 and IPv6 addresses and allows :443/public IPv6', async () => {
  let requests = 0
  global.fetch = async () => {
    requests++
    return new Response(validPng, { status: 200, headers: { 'Content-Type': 'image/png' } })
  }

  for (const records of [
    [],
    [{ address: '127.0.0.1', family: 4 }],
    [{ address: '10.0.0.1', family: 4 }],
    [{ address: '169.254.169.254', family: 4 }],
    [{ address: '::1', family: 6 }],
    [{ address: 'fc00::1', family: 6 }],
    [{ address: 'fe80::1%eth0', family: 6 }],
    [{ address: '::ffff:127.0.0.1', family: 6 }],
    [{ address: '::ffff:7f00:1', family: 6 }],
    [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }],
  ]) {
    dns.lookup = async () => records
    await assert.rejects(fetchImageInput('https://rebind.example/a.png'), /安全/)
  }
  assert.equal(requests, 0)

  dns.lookup = async () => [{ address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }]
  const ok = await fetchImageInput('https://example.com:443/a.png')
  assert.equal(ok.mimeType, 'image/png')
  assert.equal(requests, 1)

  dns.lookup = async () => { throw new Error('ENOTFOUND secret-host') }
  await assert.rejects(fetchImageInput('https://missing.example/a.png'), err => /超时或失败/.test(err.message) && !err.message.includes('secret-host'))
})

test('extractImageSources extracts up to max img/image src or url attributes', () => {
  const urls = extractImageSources([
    { type: 'text', attrs: { content: '看看' } },
    { type: 'img', attrs: { src: 'https://a.example/1.png' } },
    { type: 'image', attrs: { url: 'https://a.example/2.jpg' } },
    { type: 'img', attrs: { src: 'https://a.example/3.png' } },
  ], 2)
  assert.deepEqual(urls, ['https://a.example/1.png', 'https://a.example/2.jpg'])
})
