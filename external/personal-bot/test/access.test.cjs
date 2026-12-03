const { afterEach, beforeEach, test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { apply } = require('../src/index.ts')

const envKeys = [
  'BOT_ALLOWED_USERS', 'BOT_ALLOWED_GROUPS', 'BOT_OWNER_ID', 'BOT_USER_DAILY_LIMIT',
  'BOT_PERSONA_FILE', 'AI_PROVIDER', 'AI_MODEL', 'AI_BASE_URL', 'AI_API_KEY', 'AI_KEY_ENV',
  'OPENAI_API_KEY', 'XAI_API_KEY', 'GEMINI_API_KEY', 'TEST_GATEWAY_KEY', 'AI_PRESETS',
  'UAPI_API_KEY', 'UAPI_BASE_URL', 'QQ_APP_ID',
]
let savedEnv
let tempDirs = []
const validPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')

beforeEach(() => {
  savedEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]))
  delete process.env.BOT_OWNER_ID
  delete process.env.BOT_USER_DAILY_LIMIT
  process.env.UAPI_API_KEY = 'uapi-test-key'
  delete process.env.UAPI_BASE_URL
})

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-bot-access-'))
  tempDirs.push(dir)
  return dir
}

function commands(users = '', groups = '', baseDir = makeTempDir()) {
  process.env.BOT_ALLOWED_USERS = users
  process.env.BOT_ALLOWED_GROUPS = groups
  const handlers = {}
  apply({
    baseDir, setInterval() {}, i18n: { define() {} },
    before(event, fn) { if (event === 'command/execute') handlers.beforeExecute = fn },
    middleware(fn) { handlers.onMessage = fn },
    command(declaration) {
      return {
        alias() { return this },
        option() { return this },
        action(fn) { handlers[declaration.split(' ')[0]] = fn },
      }
    },
  })
  return handlers
}

const session = { selfId: 'bot', userId: 'alice', channelId: 'c', platform: 'qq', isDirect: true, async send() { return [] } }
const group = { ...session, isDirect: false, guildId: 'g' }

test('plain text chats in authorized DMs and addressed groups', async t => {
  Object.assign(process.env, { AI_PROVIDER: 'openai', AI_MODEL: 'test', AI_BASE_URL: 'https://default.example/v1', AI_API_KEY: 'test-only', BOT_PERSONA_FILE: '' })
  const inputs = []
  t.mock.method(global, 'fetch', async (_, request) => {
    inputs.push(JSON.parse(request.body).input.at(-1).content)
    return Response.json({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '你好！' }] }] })
  })
  const bot = commands('qq:alice', 'qq:g')
  async function receive(who, content, atSelf = false) {
    return bot.onMessage({ ...who, stripped: { content, atSelf } }, () => 'pass')
  }
  assert.equal(await receive(group, '群友之间的对话'), 'pass')
  assert.equal(await receive({ ...group, guildId: 'other' }, '你好', true), 'pass')
  assert.equal(await receive({ ...session, userId: 'eve' }, '你好'), 'pass')
  assert.equal(await receive(session, ''), 'pass')
  assert.equal(String(await receive(session, '你好 &lt;朋友&gt;')), '你好！')
  assert.equal(String(await receive({ ...group, userId: 'bob' }, '今天过得好吗？', true)), '你好！')
  assert.deepEqual(inputs, ['你好 <朋友>', '今天过得好吗？'])
})

test('chat never fuzzy-intercepts weather or parcel sentences; tools use explicit commands only', async t => {
  process.env.BOT_OWNER_ID = 'qq:alice'
  Object.assign(process.env, { AI_PROVIDER: 'openai', AI_MODEL: 'test', AI_BASE_URL: 'https://default.example/v1', AI_API_KEY: 'test-only', BOT_PERSONA_FILE: '' })
  const urls = []
  t.mock.method(global, 'fetch', async url => {
    urls.push(String(url))
    return Response.json({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '普通聊天' }] }] })
  })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const bot = commands('qq:alice', 'qq:g')

  assert.equal(await bot.onMessage({ ...group, stripped: { atSelf: false, content: '杭州天气' } }, () => 'pass'), 'pass')
  assert.equal(String(await bot.onMessage({ ...group, stripped: { atSelf: true, content: '杭州今天天气怎么样？' } }, () => 'pass')), '普通聊天')
  now += 6000
  assert.equal(String(await bot.ai({ session }, '查快递 韵达 12345678')), '普通聊天')
  assert.deepEqual(urls, ['https://default.example/v1/responses', 'https://default.example/v1/responses'])
})

test('chat returns the model answer without a preliminary message', async t => {
  Object.assign(process.env, { AI_PROVIDER: 'openai', AI_MODEL: 'test', AI_BASE_URL: 'https://default.example/v1', AI_API_KEY: 'test-only', BOT_PERSONA_FILE: '' })
  const events = []
  const sender = { ...session, async send(message) { events.push(String(message)); return ['sent'] } }
  t.mock.method(global, 'fetch', async () => {
    events.push('model request')
    return Response.json({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }] })
  })
  const bot = commands('qq:alice')
  await bot.ai({ session: { ...sender, userId: 'stranger' } }, '你好')
  await bot.ai({ session: sender }, '')
  assert.deepEqual(events, [])
  const reply = await bot.ai({ session: sender }, '只回复OK')
  assert.equal(String(reply), 'OK')
  assert.match(await bot.ai({ session: sender }, '再试一次'), /喘口气/)
  assert.deepEqual(events, ['model request'])
})

test('closed by default; user, platform and group must match across features', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  assert.match(await commands().ai({ session }, 'hi'), /许可/)
  const bot = commands('qq:alice', 'qq:g')
  assert.match(await bot.weather({ session: { ...session, platform: 'other' } }, '北京'), /许可/)
  assert.match(await bot.ai({ session: { ...group, guildId: 'other' } }, 'hi'), /许可/)
  now += 61_000
  assert.match(await bot.parcel({ session }, '韵达', '12345678'), /还没在这里开放/)
  now += 61_000
  assert.match(await bot.netping({ session: group }, 'cn.bing.com'), /只对机器人主人/)
})

test('chat escapes message markup, rate-limits calls, isolates history and forgets it', async t => {
  Object.assign(process.env, { AI_PROVIDER: 'openai', AI_MODEL: 'test', AI_BASE_URL: 'https://default.example/v1', AI_API_KEY: 'test-only', BOT_PERSONA_FILE: '' })
  const inputs = []
  t.mock.method(global, 'fetch', async (_, request) => {
    inputs.push(JSON.parse(request.body).input)
    return Response.json({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '<at type="all"/>' }] }] })
  })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const bot = commands('qq:alice', 'qq:g')
  async function send(who, text) {
    const reply = await bot.ai({ session: who }, text)
    now += 5100
    return reply
  }
  assert.equal((await send(session, '私聊消息')).type, 'text')
  assert.equal(String(await send(group, '群内消息')).includes('<at'), false)
  await send({ ...group, userId: 'bob' }, '另一个人')
  await send(session, '继续')
  assert.deepEqual(inputs.map(x => x.length), [2, 2, 2, 4])
  assert.equal(inputs[3][1].content, '私聊消息')
  assert.match(await bot.forget({ session }), /聊天记录/)
  await send(session, '重来')
  assert.equal(inputs.at(-1).length, 2)
  await bot.ai({ session }, '第一条')
  assert.match(await bot.ai({ session }, '第二条'), /喘口气/)
  assert.equal(inputs.length, 6)
})

test('only the owner manages persistent personal model choices and histories stay with their API', async t => {
  const root = makeTempDir()
  Object.assign(process.env, {
    BOT_OWNER_ID: 'qq:alice', AI_PROVIDER: 'openai', AI_MODEL: 'default-model',
    AI_BASE_URL: 'https://default.example/v1', AI_API_KEY: 'default-only',
    GEMINI_API_KEY: 'gem-only', TEST_GATEWAY_KEY: 'gateway-only',
    AI_PRESETS: JSON.stringify({ lab: { provider: 'openai-compatible', model: 'vendor/sample',
      baseUrl: 'https://lab.example/api/v1', keyEnv: 'TEST_GATEWAY_KEY' },
      gemini: { provider: 'gemini', baseUrl: 'https://gemini.example/v1', model: 'gem-test', keyEnv: 'GEMINI_API_KEY' } }),
  })
  const start = () => commands('qq:bob,other:alice', 'qq:g', root)
  let bot = start()
  const owner = { session }
  const bob = { session: { ...session, userId: 'bob', authority: 5 } }
  const calls = []
  t.mock.method(global, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body)
    calls.push({ url, body, headers: options.headers })
    return Response.json({ choices: [{ message: { content: 'ok' } }], output: [
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] },
    ] })
  })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  for (const who of [bob, { session: { ...session, platform: 'other' } }]) {
    assert.match(String(await bot['model-switch'](who, 'lab')), /本人/)
    now += 61_000
    assert.match(String(await bot['model-list'](who)), /本人/)
    now += 61_000
    assert.match(String(await bot['model-current'](who)), /本人/)
  }
  assert.match(String(await bot['model-list'](owner)), /lab/)
  assert.match(String(await bot['model-current'](owner)), /default-model/)
  await bot.ai(owner, 'first')
  now += 6000
  const switched = String(await bot['model-switch'](owner, 'lab'))
  assert.match(switched, /vendor\/sample/)
  assert.doesNotMatch(switched, /gateway-only/)
  await bot.ai(owner, 'second')
  assert.equal(calls[1].url, 'https://lab.example/api/v1/chat/completions')
  assert.deepEqual(calls[1].body.messages.map(x => x.role), ['system', 'user'])
  assert.equal(calls[1].headers.Authorization, 'Bearer gateway-only')
  assert.match(String(await bot['model-switch'](owner, 'missing', 'x')), /未知/)
  bot = start()
  assert.match(String(await bot['model-current'](owner)), /vendor\/sample/)
  await bot.ai(bob, 'hi')
  assert.equal(calls[2].body.model, 'default-model')
  assert.match(String(await bot['model-switch'](owner, 'gemini', 'gem-test')), /gem-test/)
  assert.match(String(await bot['model-switch'](owner, '默认')), /默认/)
  assert.match(String(await start()['model-current'](owner)), /default-model/)
  const file = fs.readdirSync(root + '/data/model-preferences')
  assert.equal(file.length, 0)
  delete process.env.BOT_OWNER_ID
  assert.match(String(await start()['model-switch'](owner, 'lab')), /本人/)
})

test('trusted env groups default-open vision, web_search, weather, mmt, mcmod, parcel; dynamic groups require /配置指令', async t => {
  const root = makeTempDir()
  Object.assign(process.env, {
    BOT_OWNER_ID: 'qq:owner1',
    AI_PROVIDER: 'grok', AI_MODEL: 'grok-4.7', AI_BASE_URL: 'https://default.example/v1',
    AI_API_KEY: 'secret-key-value', BOT_PERSONA_FILE: '',
  })
  const modelBodies = []
  t.mock.method(require('node:dns').promises, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }])
  t.mock.method(global, 'fetch', async (url, options) => {
    const u = String(url)
    if (u === 'https://img.example/pic.png') {
      return new Response(validPng, { status: 200, headers: { 'Content-Type': 'image/png' } })
    }
    if (u.includes('/api/v1/image/motou')) {
      return new Response(Buffer.from('GIF89a\x01\x00'), { status: 200, headers: { 'Content-Type': 'image/gif' } })
    }
    if (u.includes('/api/v1/game/minecraft/mods')) {
      return Response.json({ results: [{ source: 'modrinth', name: 'Sodium', author: 'jellysquid3', downloads: 12000, url: 'https://modrinth.com/mod/sodium' }] })
    }
    if (u.includes('/api/v1/network/ping')) {
      return Response.json({ host: 'cn.bing.com', ip: '204.79.197.200', location: '美国', min: 1.1, avg: 2.2, max: 3.3 })
    }
    if (u.includes('/api/v1/misc/weather')) {
      return Response.json({ city: '杭州', weather: '晴', temperature: 22 })
    }
    if (u.includes('/api/v1/misc/tracking/query')) {
      return Response.json({ tracking_number: 'YT12345678', carrier_name: '圆通', status: '运输中', tracks: [{ time: '2026-11-27 10:00:00' }] })
    }
    const body = JSON.parse(options.body)
    modelBodies.push(body)
    return Response.json({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '聊一聊' }] }] })
  })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)

  let bot = commands('', 'qq:trusted-g', root)
  const ownerDm = { session: { ...session, userId: 'owner1' } }
  const trustedMember = { ...group, guildId: 'trusted-g', userId: 'member1' }
  const dynOwner = { ...group, guildId: 'dyn-g', userId: 'owner1' }
  const dynMember = { ...group, guildId: 'dyn-g', userId: 'member2' }

  // 1. In .env trusted group, ordinary members default-have vision, web_search, weather, mmt, mcmod, parcel; netping stays owner-only.
  const visionReply = String(await bot.onMessage({
    ...trustedMember,
    stripped: { atSelf: true, content: '看看这是啥<img src="https://img.example/pic.png"/>' },
  }, () => 'pass'))
  assert.equal(visionReply, '聊一聊')
  assert.deepEqual(modelBodies[0].tools, [{ type: 'web_search' }])
  assert.equal(modelBodies[0].input.at(-1).content[1].type, 'input_image')

  // Next turn in trusted group does NOT replay base64 image in history.
  now += 6000
  await bot.onMessage({ ...trustedMember, stripped: { atSelf: true, content: '接着聊' } }, () => 'pass')
  assert.equal(modelBodies[1].input[1].content, '看看这是啥 [附带图片]')
  assert.doesNotMatch(JSON.stringify(modelBodies[1].input), /data:image/)

  now += 6000
  assert.match(String(await bot.weather({ session: trustedMember }, '杭州')), /22°C/)
  now += 6000
  assert.match(String(await bot.mmt({ session: trustedMember }, '10001')), /<img src="data:image\/gif;base64,/)
  now += 6000
  assert.match(String(await bot.mcmod({ session: trustedMember }, 'sodium')), /Sodium/)
  now += 6000
  assert.match(String(await bot.parcel({ session: trustedMember }, 'YT12345678')), /运输中/)
  now += 6000
  assert.match(String(await bot.netping({ session: trustedMember }, 'cn.bing.com')), /主人/)

  // 2. Dynamically authorized group defaults to chat-only (no vision, web_search, weather, mmt, mcmod, parcel).
  assert.match(String(await bot['group-allow']({ session: dynOwner })), /好耶/)
  now += 6000
  assert.equal(String(await bot.onMessage({ ...dynMember, stripped: { atSelf: true, content: '纯聊天' } }, () => 'pass')), '聊一聊')
  assert.equal(modelBodies.at(-1).tools, undefined)
  assert.match(String(await bot.onMessage({ ...dynMember, stripped: { atSelf: true, content: '<img src="https://img.example/pic.png"/>' } }, () => 'pass')), /识图 开/)
  now += 61_000
  assert.match(String(await bot.weather({ session: dynMember }, '杭州')), /天气 开/)
  now += 61_000
  assert.match(String(await bot.mmt({ session: dynMember }, '10001')), /摸摸头 开/)
  now += 61_000
  assert.match(String(await bot.mcmod({ session: dynMember }, 'sodium')), /模组 开/)
  now += 61_000
  assert.match(String(await bot.parcel({ session: dynMember }, 'YT12345678')), /快递 开/)

  // 3. Owner opens vision, web_search, weather, mmt, mcmod, parcel, netping for dynamic groups & restarts.
  assert.match(String(await bot['bot-feature'](ownerDm, '识图', '开')), /已开启其他群图片识别/)
  assert.match(String(await bot['bot-feature'](ownerDm, '联网', '开')), /已开启其他群联网搜索/)
  assert.match(String(await bot['bot-feature'](ownerDm, '天气', '开')), /已开启其他群天气查询/)
  assert.match(String(await bot['bot-feature'](ownerDm, '摸摸头', '开')), /已开启其他群摸摸头/)
  assert.match(String(await bot['bot-feature'](ownerDm, '模组', '开')), /已开启其他群 MC 模组搜索/)
  assert.match(String(await bot['bot-feature'](ownerDm, '快递', '开')), /已开启其他群快递查询/)
  assert.match(String(await bot['bot-feature'](ownerDm, '测速', '开')), /已开启普通用户网络测速/)

  bot = commands('', 'qq:trusted-g', root)
  const cfgText = String(await bot['bot-config'](ownerDm))
  assert.match(cfgText, /其他群图片识别：开启/)
  assert.match(cfgText, /其他群联网搜索：开启/)
  assert.match(cfgText, /其他群快递查询：开启/)
  assert.doesNotMatch(cfgText, /secret-key-value|owner1|default\.example/)

  // Quoted image also works in dynamic group once vision + web_search are opened.
  now += 6000
  const quoteVisionReply = String(await bot.onMessage({
    ...dynMember,
    quote: { channel: { id: 'c' }, content: '<img src="https://img.example/pic.png"/>' },
    stripped: { atSelf: true, content: '帮我查一下图里是什么' },
  }, () => 'pass'))
  assert.equal(quoteVisionReply, '聊一聊')
  assert.deepEqual(modelBodies.at(-1).tools, [{ type: 'web_search' }])
  assert.equal(modelBodies.at(-1).input.at(-1).content[1].type, 'input_image')

  now += 6000
  assert.match(String(await bot.parcel({ session: dynMember }, 'YT12345678')), /运输中/)
  now += 6000
  assert.match(String(await bot.netping({ session: dynMember }, 'cn.bing.com')), /平均延迟 2\.2 ms/)

  // Limit check on ordinary user vs owner (dynMember has 3 metered calls since restart).
  assert.match(String(await bot['bot-limit'](ownerDm, '3')), /3 次\/人/)
  now += 6000
  assert.match(String(await bot.weather({ session: dynMember }, '杭州')), /额度已用完/)
  assert.equal(String(await bot.ai(ownerDm, '主人不受限')), '聊一聊')
})

test('addressed group chats understand an explicit same-channel quote', async t => {
  Object.assign(process.env, { AI_PROVIDER: 'openai', AI_MODEL: 'test', AI_BASE_URL: 'https://default.example/v1',
    AI_API_KEY: 'test-only', BOT_PERSONA_FILE: '' })
  const messages = []
  t.mock.method(global, 'fetch', async (_, options) => {
    messages.push(JSON.parse(options.body).input.at(-1).content)
    return Response.json({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好' }] }] })
  })
  const bot = commands('qq:alice,qq:bob', 'qq:g')
  for (const [userId, channel] of [['alice', 'c'], ['bob', 'other']]) {
    await bot.onMessage({ ...group, userId, quote: { channel: { id: channel }, content: '草莓门<at id="private"/>' },
      stripped: { atSelf: true, content: '这句啥意思？' } }, () => 'pass')
  }
  assert.match(messages[0], /草莓门/)
  assert.match(messages[0], /这句啥意思/)
  assert.doesNotMatch(messages[0], /private/)
  assert.equal(messages[1], '这句啥意思？')
})

test('mmt supports @mention OpenID, self-pet, plain-text fallback, and numeric QQ', async t => {
  const openIdSelf = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
  const openIdFriend = '0123456789abcdef0123456789abcdef'
  process.env.BOT_OWNER_ID = 'qq:' + openIdSelf
  process.env.QQ_APP_ID = '102030405'
  const requests = []
  t.mock.method(global, 'fetch', async (url, options) => {
    requests.push({ url: new URL(url), method: options.method, body: options.body })
    return new Response(Buffer.from('GIF89a\x01\x00'), { status: 200, headers: { 'Content-Type': 'image/gif' } })
  })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)

  const bot = commands('', 'qq:g')
  const ownerGroup = { ...group, userId: openIdSelf }

  const mentionReply = String(await bot.mmt({ session: ownerGroup }, `<at id="${openIdFriend}"/> 透明`))
  assert.match(mentionReply, /<img src="data:image\/gif;base64,/)
  assert.equal(requests[0].method, 'POST')
  assert.equal(requests[0].body.get('image_url'), `https://q.qlogo.cn/qqapp/102030405/${openIdFriend}/640`)
  assert.equal(requests[0].body.get('bg_color'), 'transparent')

  now += 6000
  const selfReply = String(await bot.mmt({ session: ownerGroup }, '黑色'))
  assert.match(selfReply, /<img src="data:image\/gif;base64,/)
  assert.equal(requests[1].method, 'POST')
  assert.equal(requests[1].body.get('image_url'), `https://q.qlogo.cn/qqapp/102030405/${openIdSelf}/640`)
  assert.equal(requests[1].body.get('bg_color'), 'black')

  now += 6000
  assert.match(String(await bot.mmt({ session: ownerGroup }, '@小明')), /直接发 \/mmt 对方QQ号/)
  assert.equal(requests.length, 2)

  now += 6000
  const numReply = String(await bot.mmt({ session: ownerGroup }, '10001'))
  assert.match(numReply, /<img src="data:image\/gif;base64,/)
  assert.equal(requests[2].method, 'GET')
  assert.equal(requests[2].url.searchParams.get('qq'), '10001')
})

test('owner dynamically authorizes and revokes new groups with /授权本群 and /取消授权本群', async t => {
  const root = makeTempDir()
  Object.assign(process.env, {
    BOT_OWNER_ID: 'qq:owner1',
    AI_PROVIDER: 'openai', AI_MODEL: 'test', AI_BASE_URL: 'https://default.example/v1',
    AI_API_KEY: 'test-only', BOT_PERSONA_FILE: '',
  })
  t.mock.method(global, 'fetch', async () => Response.json({
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '新群你好！' }] }],
  }))
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)

  let bot = commands('', 'qq:static-group', root)
  const ownerDm = { session: { ...session, userId: 'owner1' } }
  const ownerNewGroup = { ...group, userId: 'owner1', guildId: 'new-group-123' }
  const memberNewGroup = { ...group, userId: 'member1', guildId: 'new-group-123' }
  const ownerStaticGroup = { ...group, userId: 'owner1', guildId: 'static-group' }

  assert.equal(await bot.onMessage({ ...memberNewGroup, stripped: { atSelf: true, content: '你好' } }, () => 'pass'), 'pass')
  assert.equal(await bot.onMessage({ ...ownerNewGroup, stripped: { atSelf: true, content: '你好' } }, () => 'pass'), 'pass')

  assert.match(String(await bot['group-allow']({ session: memberNewGroup })), /主人/)
  now += 61_000
  assert.match(String(await bot['group-revoke']({ session: memberNewGroup })), /主人/)
  assert.match(String(await bot['group-allow'](ownerDm)), /在群里/)
  assert.match(String(await bot['group-revoke'](ownerDm)), /在群里/)

  assert.match(String(await bot['group-allow']({ session: ownerNewGroup })), /好耶/)
  assert.match(String(await bot['group-allow']({ session: ownerNewGroup })), /本来就已经/)
  assert.equal(String(await bot.onMessage({ ...memberNewGroup, stripped: { atSelf: true, content: '你好' } }, () => 'pass')), '新群你好！')

  bot = commands('', 'qq:static-group', root)
  const cfg = String(await bot['bot-config'](ownerDm))
  assert.match(cfg, /授权群数：2（配置 1 \/ 动态 1）/)
  assert.doesNotMatch(cfg, /new-group-123|static-group/)
  now += 6000
  assert.equal(String(await bot.onMessage({ ...memberNewGroup, stripped: { atSelf: true, content: '重启后还在' } }, () => 'pass')), '新群你好！')

  assert.match(String(await bot['group-revoke']({ session: ownerNewGroup })), /划掉/)
  assert.match(String(await bot['group-revoke']({ session: ownerNewGroup })), /本来就不在/)
  assert.match(String(await bot['group-revoke']({ session: ownerStaticGroup })), /BOT_ALLOWED_GROUPS/)
  assert.equal(await bot.onMessage({ ...memberNewGroup, stripped: { atSelf: true, content: '还能聊吗' } }, () => 'pass'), 'pass')
})

test('Kirby explains chat limits and parcel privacy in character without a network request', async t => {
  process.env.BOT_OWNER_ID = 'qq:alice'
  delete process.env.BOT_PERSONA_FILE
  t.mock.method(global, 'fetch', () => assert.fail('offline command made a network request'))
  const bot = commands('qq:alice', 'qq:g')
  assert.match(await bot.ping({ session }), /噗哟.*pong/)
  assert.match(await bot.weather({ session }), /weather 杭州/)
  assert.match(await bot.mmt({ session }), /mmt QQ号/)
  assert.match(await bot.mcmod({ session }), /mcmod sodium/)
  assert.match(await bot.netping({ session }), /netping cn\.bing\.com/)
  assert.match(await bot.ai({ session: { ...session, userId: 'stranger' } }, '你好'), /卡比.*许可.*主人/)
  assert.match(await bot.ai({ session }, '字'.repeat(4097)), /一口吞不下.*4096 个字符/)
  assert.match(await bot.ai({ session }, '<audio src="example"/>'), /文字和图片/)
  assert.match(await bot.parcel({ session }), /parcel 韵达 运单号/)
  process.env.BOT_PERSONA_FILE = require('node:path').join(__dirname, '../examples/qq-assistant.json')
  assert.doesNotMatch(await commands('qq:alice').ping({ session }), /噗哟|卡比/)
})

test('ping and inspect are owner-only, denied replies have 60s cooldown, bot-feature ignores prototype keys, and owner has reserved concurrency slot', async t => {
  process.env.BOT_OWNER_ID = 'qq:owner1'
  Object.assign(process.env, {
    AI_PROVIDER: 'openai', AI_MODEL: 'test', AI_BASE_URL: 'https://default.example/v1',
    AI_API_KEY: 'test-only', BOT_PERSONA_FILE: '',
  })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)

  const bot = commands('qq:u1,qq:u2,qq:u3,qq:u4', 'qq:g')
  const ownerDm = { ...session, userId: 'owner1' }
  const ownerAnyGroup = { ...group, userId: 'owner1', guildId: 'unlisted' }
  const stranger = { ...session, userId: 'stranger1' }

  // 1. ping & inspect allow owner in DM or group, reject others with 60s cooldown.
  assert.match(await bot.ping({ session: ownerDm }), /pong/)
  assert.match(await bot.ping({ session: ownerAnyGroup }), /pong/)
  assert.equal(bot.beforeExecute({ command: { name: 'inspect' }, session: ownerDm }), undefined)
  assert.equal(bot.beforeExecute({ command: { name: 'inspect' }, session: ownerAnyGroup }), undefined)
  assert.equal(bot.beforeExecute({ command: { name: 'weather' }, session: stranger }), undefined)

  assert.match(await bot.ping({ session: stranger }), /主人/)
  assert.equal(await bot.ping({ session: stranger }), '')
  assert.equal(bot.beforeExecute({ command: { name: 'inspect' }, session: stranger }), '')
  now += 61_000
  assert.match(bot.beforeExecute({ command: { name: 'inspect' }, session: stranger }), /主人/)
  assert.equal(await bot.ai({ session: stranger }, 'hi'), '')

  // 2. bot-feature rejects Object.prototype keys like constructor / toString.
  assert.match(String(await bot['bot-feature']({ session: ownerDm }, 'constructor', 'on')), /写法是/)
  assert.match(String(await bot['bot-feature']({ session: ownerDm }, '群聊', 'toString')), /写法是/)

  // 3. 3 ordinary users saturating shared concurrency do not block the owner's reserved slot.
  const pending = []
  t.mock.method(global, 'fetch', (_url, options) => {
    const input = JSON.parse(options.body).input.at(-1).content
    if (input === 'owner-call') {
      return Promise.resolve(Response.json({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'owner-ok' }] }] }))
    }
    return new Promise(resolve => pending.push(() => resolve(
      Response.json({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'user-ok' }] }] })
    )))
  })

  const u1 = bot.ai({ session: { ...session, userId: 'u1' } }, 'hi1')
  const u2 = bot.ai({ session: { ...session, userId: 'u2' } }, 'hi2')
  const u3 = bot.ai({ session: { ...session, userId: 'u3' } }, 'hi3')
  assert.match(await bot.ai({ session: { ...session, userId: 'u4' } }, 'hi4'), /喘口气/)
  assert.equal(String(await bot.ai({ session: ownerDm }, 'owner-call')), 'owner-ok')
  while (pending.length) pending.shift()()
  await Promise.all([u1, u2, u3])
})

test('UAPI command results are recorded into caller conversation memory with parcel waybill desensitized', async t => {
  process.env.BOT_OWNER_ID = 'qq:owner1'
  delete process.env.AI_PROVIDER
  delete process.env.AI_MODEL
  delete process.env.AI_BASE_URL
  delete process.env.AI_API_KEY

  t.mock.method(require('node:dns').promises, 'lookup', async () => [{ address: '204.79.197.200', family: 4 }])
  const llmInputs = []
  t.mock.method(global, 'fetch', async (url, options) => {
    const u = String(url)
    if (u.includes('/api/v1/misc/weather')) {
      return Response.json({ city: '杭州', weather: '晴', temperature: 22 })
    }
    if (u.includes('/api/v1/game/minecraft/mods')) {
      return Response.json({ results: [{ source: 'modrinth', name: 'Sodium', author: 'jellysquid3', downloads: 12000, url: 'https://modrinth.com/mod/sodium' }] })
    }
    if (u.includes('/api/v1/misc/tracking/query')) {
      return Response.json({ tracking_number: 'YT22334455', carrier_name: '圆通', status: '运输中', tracks: [{ time: '2026-12-03 10:00:00' }] })
    }
    if (u.includes('/api/v1/network/ping')) {
      return Response.json({ host: 'cn.bing.com', ip: '204.79.197.200', location: '美国', min: 1.1, avg: 2.2, max: 3.3 })
    }
    llmInputs.push(JSON.parse(options.body).input)
    return Response.json({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '明白啦' }] }] })
  })

  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const bot = commands('', 'qq:g')
  const ownerGroup = { ...group, userId: 'owner1' }
  const memberGroup = { ...group, userId: 'member1' }

  // 1. Calling weather without AI_PROVIDER configured still succeeds cleanly.
  assert.match(String(await bot.weather({ session: ownerGroup }, '杭州')), /22°C/)

  // 2. Enable AI provider and run weather, mcmod, parcel, and netping.
  Object.assign(process.env, {
    AI_PROVIDER: 'openai', AI_MODEL: 'test', AI_BASE_URL: 'https://default.example/v1',
    AI_API_KEY: 'test-only', BOT_PERSONA_FILE: '',
  })
  now += 6000
  assert.match(String(await bot.weather({ session: ownerGroup }, '杭州')), /22°C/)
  now += 6000
  assert.match(String(await bot.mcmod({ session: ownerGroup }, 'sodium')), /Sodium/)
  now += 6000
  assert.match(String(await bot.parcel({ session: ownerGroup }, 'YT22334455')), /尾号 4455/)
  now += 6000
  assert.match(String(await bot.netping({ session: ownerGroup }, 'cn.bing.com')), /平均延迟 2\.2 ms/)

  // 3. Subsequent chat sees all 4 UAPI turns and never receives the full waybill.
  now += 6000
  assert.equal(String(await bot.onMessage({ ...ownerGroup, stripped: { atSelf: true, content: '总结一下刚才的结果' } }, () => 'pass')), '明白啦')
  const payloadText = JSON.stringify(llmInputs[0])
  assert.equal(llmInputs[0].length, 10)
  assert.match(payloadText, /杭州/)
  assert.match(payloadText, /Sodium/)
  assert.match(payloadText, /尾号 4455/)
  assert.match(payloadText, /运输中/)
  assert.match(payloadText, /平均延迟 2\.2 ms/)
  assert.doesNotMatch(payloadText, /YT22334455/)

  // 4. Another member in the same group does NOT see owner's UAPI turns.
  now += 6000
  await bot.onMessage({ ...memberGroup, stripped: { atSelf: true, content: '刚才查了啥？' } }, () => 'pass')
  assert.equal(llmInputs[1].length, 2)
  assert.doesNotMatch(JSON.stringify(llmInputs[1]), /Sodium|4455|平均延迟/)

  // 5. forget clears the recorded UAPI history for the caller.
  assert.match(await bot.forget({ session: ownerGroup }), /聊天记录/)
  now += 6000
  await bot.onMessage({ ...ownerGroup, stripped: { atSelf: true, content: '还记得吗？' } }, () => 'pass')
  assert.equal(llmInputs[2].length, 2)
})
