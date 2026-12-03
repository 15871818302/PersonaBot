import { createHash } from 'node:crypto'
import { assertPublicHost } from './media'
import { PublicError } from './public-error'

const defaultUapiBaseUrl = 'https://uapis.cn'
const maxJsonBytes = 256 * 1024
const maxGifBytes = 2 * 1024 * 1024

function uapiBaseUrl(): string {
  const raw = process.env.UAPI_BASE_URL?.trim() || defaultUapiBaseUrl
  if (!URL.canParse(raw)) throw new PublicError('噗哟～UAPI 接口地址格式不对，请让主人检查一下配置！')
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || /[?#]/.test(raw)) {
    throw new PublicError('噗哟～UAPI 接口地址只支持安全的 HTTPS，不能带账号参数哦！')
  }
  return url.href.replace(/\/+$/, '')
}

function uapiKey(): string {
  const key = process.env.UAPI_API_KEY?.trim()
  if (!key) throw new PublicError('噗哟～星星工具箱的 UAPI 密钥还没配好呢，快找机器人主人填进环境配置吧！')
  return key
}

async function readStreamBytes(response: Response, maxBytes: number, overflowMessage: string): Promise<Buffer> {
  if (!response.body) throw new Error('empty response body')
  const chunks: Buffer[] = []
  let length = 0
  const reader = response.body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > maxBytes) {
        await reader.cancel()
        throw new PublicError(overflowMessage)
      }
      chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks, length)
  } finally {
    reader.releaseLock()
  }
}

class UapiStatusError extends Error {
  constructor(readonly status: number) {
    super(`UAPI HTTP ${status}`)
  }
}

async function fetchUapi(
  path: string,
  params: Record<string, string | undefined>,
  maxBytes: number,
  timeoutMs = 10_000,
  options: { method?: 'GET' | 'POST', body?: FormData, accept?: string } = {},
): Promise<{ contentType: string, bytes: Buffer }> {
  const url = new URL(uapiBaseUrl() + path)
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') url.searchParams.set(key, value)
  }
  const key = uapiKey()
  const response = await fetch(url, {
    method: options.method ?? 'GET',
    headers: { Authorization: `Bearer ${key}`, Accept: options.accept ?? '*/*' },
    body: options.body,
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new UapiStatusError(response.status)
  }
  const contentType = (response.headers.get('content-type') || '').toLowerCase()
  const bytes = await readStreamBytes(response, maxBytes, '噗哟～那边塞过来太多数据啦，卡比一口吞不下，已经帮你拒收咯！')
  return { contentType, bytes }
}

async function uapiJson(path: string, params: Record<string, string | undefined>, timeoutMs = 10_000): Promise<any> {
  const { bytes } = await fetchUapi(path, params, maxJsonBytes, timeoutMs)
  return JSON.parse(bytes.toString('utf8'))
}

function safeHttpsUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512) return ''
  if (!URL.canParse(value)) return ''
  const parsed = new URL(value)
  return parsed.protocol === 'https:' ? parsed.href : ''
}

function cleanText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, maxLen)
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '')
}

const weatherFailure = '噗哟～气象台的小星星暂时打盹啦，过会儿再试试看！'

export async function weather(city: string): Promise<string> {
  const trimmed = typeof city === 'string' ? city.trim() : ''
  if (!trimmed || trimmed.length > 48 || !/^[\p{Script=Han}a-zA-Z0-9· -]{1,48}$/u.test(trimmed)) {
    return '噗哟？要查哪座城市的天气呀？试试输入 /weather 杭州 或 /天气 北京 吧～'
  }
  const queryCity = trimmed.replace(/^([\p{Script=Han}]{2,})市$/u, '$1')
  try {
    const data = await uapiJson('/api/v1/misc/weather', { city: queryCity, lang: 'zh' })
    const condition = cleanText(data?.weather, 40)
    if (!condition || typeof data?.temperature !== 'number' || !Number.isFinite(data.temperature)) {
      return weatherFailure
    }
    const parts = [cleanText(data.province, 24), cleanText(data.city, 24), cleanText(data.district, 24)].filter(Boolean)
    const deduped: string[] = []
    for (const part of parts) {
      if (!deduped.some(prev => prev === part || prev.startsWith(part) || part.startsWith(prev))) {
        deduped.push(part)
      } else if (deduped.length && part.length > deduped[deduped.length - 1].length) {
        deduped[deduped.length - 1] = part
      }
    }
    const place = deduped.join('·') || queryCity
    const humidity = typeof data.humidity === 'number' && Number.isFinite(data.humidity)
      ? `，湿度 ${formatNumber(data.humidity)}%` : ''
    const windDir = cleanText(data.wind_direction, 16)
    const windPower = cleanText(data.wind_power, 16)
    const wind = windDir ? `，${windDir}${windPower ? ' ' + windPower : ''}` : ''
    const reportTime = cleanText(data.report_time, 32)
    const timeLine = reportTime ? `\n观测时间 ${reportTime}` : ''
    return `噗哟！卡比踩着飞行之星帮你看回来啦～★\n${place}现在「${condition}」，气温 ${formatNumber(data.temperature)}°C${humidity}${wind}${timeLine}`
  } catch (error) {
    if (error instanceof PublicError) return error.message
    if (error instanceof UapiStatusError && error.status === 404) {
      return '噗哟……没在星图上找到这座城市呢，换个城市名试试吧！'
    }
    return weatherFailure
  }
}

const carriers = new Map(Object.entries({
  '圆通': 'yuantong', '圆通速递': 'yuantong', '申通': 'shentong', '申通快递': 'shentong',
  '韵达': 'yunda', '韵达快递': 'yunda', '京东': 'jd', '京东物流': 'jd',
  '德邦': 'debangkuaidi', '德邦快递': 'debangkuaidi', '德邦物流': 'debangwuliu',
  '邮政': 'youzhengguonei', '邮政快递包裹': 'youzhengguonei', '极兔': 'jtexpress', '极兔速递': 'jtexpress',
  '顺丰': 'shunfeng', '顺丰速运': 'shunfeng', '顺丰快运': 'shunfengkuaiyun',
  '中通': 'zhongtong', '中通快递': 'zhongtong',
}))
const needsPhone = new Set(['shunfeng', 'shunfengkuaiyun', 'zhongtong'])
const recentShipments = new Map<string, { expires: number, result: Promise<string> }>()
const trackingFailure = '噗哟～小包裹那边信号有点飘，核对好单号过会儿再来查吧！'

async function queryShipment(com: string | undefined, num: string): Promise<{ text: string, cacheable: boolean }> {
  try {
    const data = await uapiJson('/api/v1/misc/tracking/query', {
      tracking_number: num,
      ...(com && { carrier_code: com }),
    })
    if (typeof data?.tracking_number !== 'string' || data.tracking_number.toUpperCase() !== num
      || typeof data?.status !== 'string' || !Array.isArray(data?.tracks)) {
      return { text: trackingFailure, cacheable: false }
    }
    const status = cleanText(data.status, 24) || '状态待更新'
    const carrierName = cleanText(data.carrier_name, 24)
    const carrierTag = carrierName ? `（${carrierName}）` : ''
    const tail = num.slice(-4)
    if (!data.tracks.length && (data.status_code === 'pending' || data.status_code === 'unknown')) {
      return {
        text: `噗哟！尾号 ${tail} 的包裹${carrierTag}还没看到物流轨迹呢，等小包裹跑起来再来找我吧～`,
        cacheable: true,
      }
    }
    const latestTime = cleanText(data.tracks[0]?.time || data.completed_at, 32)
    const safeTime = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(latestTime)
      ? `\n最新记录 ${latestTime.replace('T', ' ')}` : ''
    return {
      text: `噗哟！卡比帮你在星际快递站瞄了一眼尾号 ${tail} 的包裹${carrierTag}，现在是「${status}」状态哦～★${safeTime}`,
      cacheable: true,
    }
  } catch (error) {
    if (error instanceof PublicError) return { text: error.message, cacheable: false }
    return { text: trackingFailure, cacheable: false }
  }
}

export async function track(first: string, second?: string): Promise<string> {
  const arg1 = typeof first === 'string' ? first.trim() : ''
  const arg2 = typeof second === 'string' ? second.trim() : ''
  if (!arg1) {
    return '噗哟？把运单号给卡比才能查呀，试试 /parcel 韵达 运单号 或者直接 /parcel 运单号 ～'
  }

  let carrierRaw = ''
  let numRaw = arg1
  if (arg2) {
    const firstIsCarrier = carriers.has(arg1.toLowerCase()) || (!/\d/.test(arg1) && /\d/.test(arg2))
    if (firstIsCarrier) {
      carrierRaw = arg1
      numRaw = arg2
    } else {
      numRaw = arg1
      carrierRaw = arg2
    }
  }

  let com: string | undefined
  if (carrierRaw) {
    if (carrierRaw.length > 40) return '噗哟？这家快递的名字太长啦，试试常见简称（如 韵达、圆通）或直接发单号！'
    const normalized = carrierRaw.toLowerCase()
    com = carriers.get(normalized) ?? normalized
    if (!/^[a-z][a-z0-9]{1,31}$/.test(com)) {
      return '噗哟？这家快递的名字卡比没认出来，试试用中文名（如 韵达、圆通）或者只发单号让我自动识别！'
    }
    if (needsPhone.has(com)) {
      return '噗哟～顺丰和中通需要校验手机号，卡比为了保护你的隐私不会要手机号哦，请去官方渠道查吧！'
    }
  }

  if (numRaw.length > 40 || !/^[a-zA-Z0-9]{6,32}$/.test(numRaw)) {
    return '噗哟！运单号得是 6 到 32 位的字母或数字哦，再检查一下下～'
  }

  // Ensure UAPI key is configured before creating cache entries.
  uapiKey()

  const num = numRaw.toUpperCase()
  const cacheKey = createHash('sha256').update(`${com || 'auto'}:${num}`).digest('hex')
  const now = Date.now()
  for (const [id, entry] of recentShipments) {
    if (entry.expires <= now) recentShipments.delete(id)
  }
  const existing = recentShipments.get(cacheKey)
  if (existing) return existing.result
  if (recentShipments.size >= 256) return '噗哟！今天记的小包裹有点多，卡比脑袋装不下啦，过会儿再来！'
  const promise = queryShipment(com, num).then(res => {
    if (!res.cacheable && recentShipments.get(cacheKey)?.result === promise) {
      recentShipments.delete(cacheKey)
    }
    return res.text
  }, error => {
    if (recentShipments.get(cacheKey)?.result === promise) {
      recentShipments.delete(cacheKey)
    }
    throw error
  })
  recentShipments.set(cacheKey, { expires: now + 30 * 60 * 1000, result: promise })
  return promise
}

const bgAliases: Record<string, string> = {
  white: 'white',
  '白': 'white',
  '白色': 'white',
  black: 'black',
  '黑': 'black',
  '黑色': 'black',
  transparent: 'transparent',
  '透明': 'transparent',
}

export function isMotouBgColor(value: string | undefined): boolean {
  const clean = value?.trim().toLowerCase()
  return !!clean && Object.hasOwn(bgAliases, clean)
}

function parseMotouBg(bgColor?: string): string | undefined {
  if (!bgColor || !bgColor.trim()) return undefined
  const key = bgColor.trim().toLowerCase()
  const bg = Object.hasOwn(bgAliases, key) ? bgAliases[key] : undefined
  if (!bg) {
    throw new PublicError('噗哟？背景颜色只支持 white（白色）、black（黑色）或 transparent（透明）哦！')
  }
  return bg
}

function validateMotouGif(contentType: string, bytes: Buffer): Buffer {
  if (!contentType.startsWith('image/gif') || bytes.length < 6 || bytes.subarray(0, 4).toString('ascii') !== 'GIF8') {
    throw new PublicError('噗哟……摸摸头动图没捏成功，等会儿再来摸摸吧！')
  }
  return bytes
}

export function qqAvatarUrl(appId: string | undefined, openId: string | undefined): string | undefined {
  const cleanAppId = appId?.trim()
  const cleanOpenId = openId?.trim()
  if (!cleanAppId || !cleanOpenId || !/^\d{5,20}$/.test(cleanAppId) || !/^[0-9a-fA-F]{16,64}$/.test(cleanOpenId)) {
    return undefined
  }
  return `https://q.qlogo.cn/qqapp/${cleanAppId}/${cleanOpenId}/640`
}

export async function motouFromAvatarUrl(imageUrl: string, bgColor?: string): Promise<Buffer> {
  const raw = typeof imageUrl === 'string' ? imageUrl.trim() : ''
  if (!raw || !URL.canParse(raw) || /[?#]/.test(raw)) {
    throw new PublicError('噗哟～头像链接格式不对，卡比不敢乱摸，换个 QQ 号试试吧！')
  }
  const parsed = new URL(raw)
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'q.qlogo.cn' || parsed.username || parsed.password || parsed.port
    || !/^\/qqapp\/\d{5,20}\/[0-9a-fA-F]{16,64}\/(?:40|100|140|640)$/.test(parsed.pathname)) {
    throw new PublicError('噗哟～头像链接格式不对，卡比不敢乱摸，换个 QQ 号试试吧！')
  }
  const bg = parseMotouBg(bgColor)
  const form = new FormData()
  form.append('image_url', parsed.href)
  if (bg) form.append('bg_color', bg)

  try {
    const { contentType, bytes } = await fetchUapi(
      '/api/v1/image/motou',
      {},
      maxGifBytes,
      12_000,
      { method: 'POST', body: form, accept: 'image/gif, */*' },
    )
    return validateMotouGif(contentType, bytes)
  } catch (error) {
    if (error instanceof PublicError) throw error
    throw new PublicError('噗哟～卡比的小手暂时够不到头像，过一会儿再来摸摸头吧！')
  }
}

export async function motou(qq: string, bgColor?: string): Promise<Buffer> {
  const cleanQq = typeof qq === 'string' ? qq.trim() : ''
  if (!/^[1-9]\d{4,12}$/.test(cleanQq)) {
    throw new PublicError('噗哟！要摸摸头的话，请给我一个 5 到 13 位的 QQ 号码呀，比如 /mmt 10001 ～')
  }
  const bg = parseMotouBg(bgColor)

  try {
    const { contentType, bytes } = await fetchUapi(
      '/api/v1/image/motou',
      { qq: cleanQq, ...(bg && { bg_color: bg }) },
      maxGifBytes,
      12_000,
      { accept: 'image/gif, */*' },
    )
    return validateMotouGif(contentType, bytes)
  } catch (error) {
    if (error instanceof PublicError) throw error
    throw new PublicError('噗哟～卡比的小手暂时够不到头像，过一会儿再来摸摸头吧！')
  }
}

const modSources = new Set(['all', 'modrinth', 'spigotmc'])
const modTypes = new Set(['mod', 'plugin'])

function formatDownloads(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return ''
  if (value >= 100_000_000) return `${(value / 100_000_000).toFixed(1)}亿`
  if (value >= 10_000) return `${(value / 10_000).toFixed(1)}万`
  return String(Math.floor(value))
}

export async function searchMcMods(query: string, source?: string, type?: string): Promise<string> {
  const cleanQuery = typeof query === 'string' ? query.trim() : ''
  if (!cleanQuery || cleanQuery.length > 64) {
    return '噗哟！想找什么 MC 模组呀？告诉我名字或关键词，比如 /mcmod sodium ～'
  }
  const cleanSource = source?.trim().toLowerCase()
  if (cleanSource && !modSources.has(cleanSource)) {
    return '噗哟？搜索来源只支持 all、modrinth 或 spigotmc 哦～'
  }
  const cleanType = type?.trim().toLowerCase()
  if (cleanType && !modTypes.has(cleanType)) {
    return '噗哟？资源类型只支持 mod 或 plugin 哦～'
  }

  try {
    const data = await uapiJson('/api/v1/game/minecraft/mods', {
      query: cleanQuery,
      limit: '5',
      ...(cleanSource && { source: cleanSource }),
      ...(cleanType && { type: cleanType }),
    })
    const results = Array.isArray(data?.results) ? data.results.slice(0, 5) : []
    if (!results.length) {
      return `噗哟～我在方块世界翻了个遍，没有找到和「${cleanQuery}」相关的模组呢！`
    }
    const lines = results.map((item: Record<string, unknown>, idx: number) => {
      const name = cleanText(item?.name, 60) || '未命名模组'
      const src = cleanText(item?.source, 20)
      const author = cleanText(item?.author, 32)
      const dl = formatDownloads(item?.downloads)
      const desc = cleanText(item?.description, 80)
      const link = safeHttpsUrl(item?.url)
      const meta = [src, author ? `作者 ${author}` : '', dl ? `下载 ${dl}` : ''].filter(Boolean).join(' · ')
      return `${idx + 1}. ${name}${meta ? `（${meta}）` : ''}${desc ? `\n   ${desc}` : ''}${link ? `\n   ${link}` : ''}`
    })
    return `噗哟！卡比从方块仓库里搬来「${cleanQuery}」的搜寻结果啦～★\n${lines.join('\n')}`
  } catch (error) {
    if (error instanceof PublicError) return error.message
    return '噗哟～方块仓库现在有点堵车，过会儿再帮你搜搜看！'
  }
}

function isPrivateOrReservedIpv4(host: string): boolean {
  const parts = host.split('.').map(Number)
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false
  const [a, b, c] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  return a >= 224
}

function isValidPublicHost(raw: string): boolean {
  if (!raw || raw.length > 253 || /[:/?#@\s]/.test(raw)) return false
  const lower = raw.toLowerCase().replace(/\.+$/, '')
  if (!lower || lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local')
    || lower.endsWith('.internal') || lower.endsWith('.arpa')) return false
  const labels = lower.split('.')
  if (labels.length === 4 && labels.every(part => /^\d+$/.test(part))) {
    if (labels.some(part => (part.length > 1 && part.startsWith('0')) || Number(part) > 255)) return false
    return !isPrivateOrReservedIpv4(lower)
  }
  if (labels.length < 2) return false
  if (labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false
  const tld = labels[labels.length - 1]
  return /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(tld)
}

const invalidPublicHostReply = '噗哟！请填写正常的公网域名或公网 IP 呀（不能探测内网或本机地址哦），比如 /netping cn.bing.com ～'

export async function networkPing(host: string): Promise<string> {
  const cleanHost = typeof host === 'string' ? host.trim().replace(/\.+$/, '') : ''
  if (!isValidPublicHost(cleanHost)) {
    return invalidPublicHostReply
  }

  try {
    try {
      await assertPublicHost(cleanHost)
    } catch (error) {
      if (error instanceof PublicError) return invalidPublicHostReply
      throw error
    }
    const data = await uapiJson('/api/v1/network/ping', { host: cleanHost })
    if (typeof data?.avg !== 'number' || typeof data?.min !== 'number' || typeof data?.max !== 'number'
      || !Number.isFinite(data.avg) || !Number.isFinite(data.min) || !Number.isFinite(data.max)) {
      return '噗哟～电波信号掉进草丛里没接住，换个主机再试一次吧！'
    }
    const target = cleanText(data.host, 128) || cleanHost
    const ip = cleanText(data.ip, 64)
    const location = cleanText(data.location, 48)
    const ipPart = ip ? `（${ip}${location ? ' · ' + location : ''}）` : ''
    return `噗哟！卡比顺着网线跑了一趟 ${target}${ipPart} 回来啦～★\n平均延迟 ${formatNumber(data.avg)} ms（最快 ${formatNumber(data.min)} ms / 最慢 ${formatNumber(data.max)} ms）`
  } catch (error) {
    if (error instanceof PublicError) return error.message
    if (error instanceof UapiStatusError && error.status === 404) {
      return '噗哟……这个目标没回应卡比的电波呢，检查一下主机地址吧！'
    }
    return '噗哟～电波信号暂时没连上，过会儿再测测看吧！'
  }
}
