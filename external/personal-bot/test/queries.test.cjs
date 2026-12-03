const { afterEach, beforeEach, test } = require('node:test')
const assert = require('node:assert/strict')
const dns = require('node:dns').promises
const { motou, motouFromAvatarUrl, networkPing, qqAvatarUrl, searchMcMods, track, weather } = require('../src/queries.ts')

const originalFetch = global.fetch
const originalLookup = dns.lookup
const envNames = ['UAPI_API_KEY', 'UAPI_BASE_URL']
const originalEnv = Object.fromEntries(envNames.map(key => [key, process.env[key]]))

beforeEach(() => {
  process.env.UAPI_API_KEY = 'uapi-test-key'
  delete process.env.UAPI_BASE_URL
  dns.lookup = async () => [{ address: '204.79.197.200', family: 4 }]
})

afterEach(() => {
  global.fetch = originalFetch
  dns.lookup = originalLookup
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

test('weather calls UApiPro misc/weather with Bearer auth and formats Kirby reply', async () => {
  const requests = []
  global.fetch = async (input, options) => {
    const url = new URL(input)
    requests.push({ url, options })
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.Authorization, 'Bearer uapi-test-key')
    assert.ok(options.signal instanceof AbortSignal)
    return Response.json({
      province: '浙江省',
      city: '杭州市',
      district: '西湖区',
      weather: '晴',
      temperature: 21.5,
      humidity: 58,
      wind_direction: '东南风',
      wind_power: '2级',
      report_time: '2026-11-27 14:30:00',
    })
  }
  const result = await weather('杭州市')
  assert.equal(requests[0].url.origin + requests[0].url.pathname, 'https://uapis.cn/api/v1/misc/weather')
  assert.equal(requests[0].url.searchParams.get('city'), '杭州')
  assert.equal(requests[0].url.searchParams.get('lang'), 'zh')
  assert.match(result, /噗哟/)
  assert.match(result, /浙江省·杭州市·西湖区/)
  assert.match(result, /晴/)
  assert.match(result, /21\.5°C/)
  assert.match(result, /58%/)
  assert.match(result, /东南风 2级/)
})

test('weather handles UAPI_BASE_URL override, rejects http, and handles 404 / missing key', async () => {
  process.env.UAPI_BASE_URL = 'https://proxy.example/uapi/'
  let seenUrl
  global.fetch = async input => {
    seenUrl = new URL(input)
    return new Response(null, { status: 404 })
  }
  assert.match(await weather('不存在的城市'), /没在星图上找到/)
  assert.equal(seenUrl.origin + seenUrl.pathname, 'https://proxy.example/uapi/api/v1/misc/weather')

  process.env.UAPI_BASE_URL = 'http://proxy.example'
  global.fetch = async () => { throw new Error('should not fetch') }
  assert.match(await weather('杭州'), /HTTPS/)

  delete process.env.UAPI_BASE_URL
  delete process.env.UAPI_API_KEY
  assert.match(await weather('杭州'), /密钥/)
})

test('track supports carrier+number and auto-detect, caches results, and guards privacy', async () => {
  let count = 0
  const urls = []
  global.fetch = async (input, options) => {
    count++
    const url = new URL(input)
    urls.push(url)
    assert.equal(options.headers.Authorization, 'Bearer uapi-test-key')
    assert.equal(options.redirect, 'error')
    return Response.json({
      tracking_number: 'YT12345678',
      carrier_code: 'yuantong',
      carrier_name: '圆通速递',
      status: '已签收',
      status_code: 'delivered',
      tracks: [
        { time: '2026-11-27 12:00:00', context: 'private street address and phone 13800138000' },
      ],
    })
  }
  const [first, second] = await Promise.all([track('圆通', 'YT12345678'), track('yuantong', 'YT12345678')])
  assert.equal(urls[0].pathname, '/api/v1/misc/tracking/query')
  assert.equal(urls[0].searchParams.get('tracking_number'), 'YT12345678')
  assert.equal(urls[0].searchParams.get('carrier_code'), 'yuantong')
  assert.match(first, /尾号 5678/)
  assert.match(first, /圆通速递/)
  assert.match(first, /已签收/)
  assert.match(first, /2026-11-27 12:00:00/)
  assert.doesNotMatch(first, /private|13800138000|YT12345678|uapi-test-key/)
  assert.equal(first, second)
  assert.equal(count, 1)

  // Auto-detect with single tracking number omits carrier_code.
  await track('ZT99887766')
  assert.equal(urls[1].searchParams.get('tracking_number'), 'ZT99887766')
  assert.equal(urls[1].searchParams.get('carrier_code'), null)
})

test('track rejects invalid inputs, mismatched waybills, and phone-verified carriers', async () => {
  let requests = 0
  global.fetch = async () => { requests++; return Response.json({ tracking_number: 'OTHER001', status: '已签收', tracks: [] }) }
  assert.match(await track('圆通', '!!!'), /6 到 32 位/)
  assert.match(await track('顺丰', 'SF12345678'), /手机号/)
  assert.match(await track('中通', 'ZT12345678'), /手机号/)
  assert.equal(requests, 0)

  assert.match(await track('韵达', 'YD77777777'), /信号有点飘/)
  assert.equal(requests, 1)
})

test('motou fetches GIF bytes with Bearer auth and validates GIF header and size', async () => {
  let seen
  const gifBytes = Buffer.from('GIF89a\x01\x00\x01\x00')
  global.fetch = async (input, options) => {
    seen = { url: new URL(input), options }
    return new Response(gifBytes, { status: 200, headers: { 'Content-Type': 'image/gif' } })
  }
  const result = await motou('10001', '透明')
  assert.equal(seen.url.pathname, '/api/v1/image/motou')
  assert.equal(seen.url.searchParams.get('qq'), '10001')
  assert.equal(seen.url.searchParams.get('bg_color'), 'transparent')
  assert.equal(seen.options.headers.Authorization, 'Bearer uapi-test-key')
  assert.equal(seen.options.redirect, 'error')
  assert.deepEqual(result, gifBytes)

  await assert.rejects(motou('not-a-qq'), /5 到 13 位/)
  await assert.rejects(motou('10001', 'pink'), /white|black|transparent/)
  await assert.rejects(motou('10001', 'constructor'), /white|black|transparent/)
  await assert.rejects(motou('10001', 'toString'), /white|black|transparent/)

  global.fetch = async () => new Response('not a gif', { status: 200, headers: { 'Content-Type': 'text/plain' } })
  await assert.rejects(motou('10001'), /没捏成功/)

  let cancelled = false
  global.fetch = async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(512 * 1024)) },
    cancel() { cancelled = true },
  }), { status: 200, headers: { 'Content-Type': 'image/gif' } })
  await assert.rejects(motou('10001'), /太多数据/)
  assert.equal(cancelled, true)
})

test('qqAvatarUrl and motouFromAvatarUrl validate official QQ avatar URLs and POST multipart FormData', async () => {
  assert.equal(qqAvatarUrl('102030405', '0123456789ABCDEF0123456789ABCDEF'), 'https://q.qlogo.cn/qqapp/102030405/0123456789ABCDEF0123456789ABCDEF/640')
  assert.equal(qqAvatarUrl('bad', '0123456789ABCDEF0123456789ABCDEF'), undefined)
  assert.equal(qqAvatarUrl('102030405', 'alice'), undefined)

  let seen
  const gifBytes = Buffer.from('GIF89a\x01\x00\x01\x00')
  global.fetch = async (input, options) => {
    seen = { url: new URL(input), options }
    return new Response(gifBytes, { status: 200, headers: { 'Content-Type': 'image/gif' } })
  }
  const avatar = qqAvatarUrl('102030405', '0123456789abcdef0123456789abcdef')
  const result = await motouFromAvatarUrl(avatar, '透明')
  assert.equal(seen.url.pathname, '/api/v1/image/motou')
  assert.equal(seen.options.method, 'POST')
  assert.equal(seen.options.headers.Authorization, 'Bearer uapi-test-key')
  assert.equal(seen.options.redirect, 'error')
  assert.ok(seen.options.body instanceof FormData)
  assert.equal(seen.options.body.get('image_url'), avatar)
  assert.equal(seen.options.body.get('bg_color'), 'transparent')
  assert.deepEqual(result, gifBytes)

  let requests = 0
  global.fetch = async () => { requests++; throw new Error('should not fetch') }
  for (const badUrl of [
    'http://q.qlogo.cn/qqapp/102030405/0123456789abcdef0123456789abcdef/640',
    'https://evil.example/qqapp/102030405/0123456789abcdef0123456789abcdef/640',
    'https://q.qlogo.cn/qqapp/102030405/not-hex/640',
    'https://q.qlogo.cn/qqapp/102030405/0123456789abcdef0123456789abcdef/640?x=1',
  ]) {
    await assert.rejects(motouFromAvatarUrl(badUrl), /头像链接格式不对/)
  }
  assert.equal(requests, 0)
})

test('searchMcMods calls game/minecraft/mods and filters unsafe URLs', async () => {
  let seenUrl
  global.fetch = async (input, options) => {
    seenUrl = new URL(input)
    assert.equal(options.headers.Authorization, 'Bearer uapi-test-key')
    return Response.json({
      query: 'sodium',
      source: 'modrinth',
      count: 2,
      results: [
        {
          source: 'modrinth',
          name: 'Sodium',
          author: 'jellysquid3',
          downloads: 25_000_000,
          description: 'Fast renderer',
          url: 'https://modrinth.com/mod/sodium',
        },
        {
          source: 'spigotmc',
          name: 'UnsafeMod',
          url: 'javascript:alert(1)',
        },
      ],
    })
  }
  const reply = await searchMcMods('sodium', 'modrinth', 'mod')
  assert.equal(seenUrl.pathname, '/api/v1/game/minecraft/mods')
  assert.equal(seenUrl.searchParams.get('query'), 'sodium')
  assert.equal(seenUrl.searchParams.get('source'), 'modrinth')
  assert.equal(seenUrl.searchParams.get('type'), 'mod')
  assert.equal(seenUrl.searchParams.get('limit'), '5')
  assert.match(reply, /Sodium/)
  assert.match(reply, /2500\.0万/)
  assert.match(reply, /https:\/\/modrinth\.com\/mod\/sodium/)
  assert.doesNotMatch(reply, /javascript:/)

  global.fetch = async () => Response.json({ results: [] })
  assert.match(await searchMcMods('nonexistent'), /没有找到/)
})

test('networkPing formats latency and blocks localhost, private IPs, and URLs', async () => {
  let requests = 0
  global.fetch = async input => {
    requests++
    const url = new URL(input)
    assert.equal(url.pathname, '/api/v1/network/ping')
    assert.equal(url.searchParams.get('host'), 'cn.bing.com')
    return Response.json({ host: 'cn.bing.com', ip: '204.79.197.200', location: '美国', min: 1.2, avg: 2.5, max: 3.8 })
  }
  const ok = await networkPing('cn.bing.com')
  assert.match(ok, /cn\.bing\.com/)
  assert.match(ok, /204\.79\.197\.200 · 美国/)
  assert.match(ok, /平均延迟 2\.5 ms/)
  assert.equal(requests, 1)

  for (const bad of [
    'localhost', 'localhost.', '127.0.0.1', '127.1', '127.0.1', '10.1', '169.254.43518',
    '0177.0.0.1', '0x7f.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1',
    '169.254.169.254', '0.0.0.0', 'secret.local', 'db.internal',
    'https://cn.bing.com/path', 'cn.bing.com?x=1', '[::1]',
  ]) {
    assert.match(await networkPing(bad), /公网域名或公网 IP/, `expected rejection for ${bad}`)
  }
  for (const records of [
    [{ address: '127.0.0.1', family: 4 }],
    [{ address: '::1', family: 6 }],
    [{ address: '::ffff:127.0.0.1', family: 6 }],
  ]) {
    dns.lookup = async () => records
    assert.match(await networkPing('rebind.example'), /公网域名或公网 IP/)
  }
  assert.equal(requests, 1)
})

test('track does not cache transient failures', async () => {
  let calls = 0
  global.fetch = async () => {
    calls++
    if (calls === 1) return new Response(null, { status: 503 })
    return Response.json({
      tracking_number: 'YT55667788',
      carrier_name: '圆通速递',
      status: '运输中',
      tracks: [{ time: '2026-12-03 10:00:00' }],
    })
  }
  assert.match(await track('圆通', 'YT55667788'), /信号有点飘/)
  assert.match(await track('圆通', 'YT55667788'), /运输中/)
  assert.equal(calls, 2)
})

test('oversized JSON responses cancel streaming and never leak upstream errors', async () => {
  let cancelled = false
  global.fetch = async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(64 * 1024)) },
    cancel() { cancelled = true },
  }))
  assert.match(await weather('北京'), /太多数据/)
  assert.equal(cancelled, true)

  global.fetch = async () => { throw new Error('secret-diagnostic-token') }
  assert.doesNotMatch(await weather('北京'), /secret-diagnostic-token/)
  assert.doesNotMatch(await networkPing('cn.bing.com'), /secret-diagnostic-token/)
})
