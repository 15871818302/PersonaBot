import { promises as dns } from 'node:dns'
import { isIP } from 'node:net'
import { PublicError } from './public-error'

export type ImageInput = {
  mimeType: string
  base64: string
  dataUrl: string
}

const maxImageBytes = 4 * 1024 * 1024

export function detectImageMime(bytes: Buffer): string | undefined {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47
    && bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6) {
    const head = bytes.subarray(0, 6).toString('ascii')
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif'
  }
  if (bytes.length >= 12
    && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
    && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp'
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

function isPrivateOrReservedIpv6(ip: string): boolean {
  let raw = ip.split('%')[0].toLowerCase()
  if (raw.includes('.')) {
    const lastColon = raw.lastIndexOf(':')
    if (lastColon === -1) return true
    const ipv4Part = raw.slice(lastColon + 1)
    if (isIP(ipv4Part) !== 4) return true
    const octets = ipv4Part.split('.').map(Number)
    const hi = ((octets[0] << 8) | octets[1]).toString(16)
    const lo = ((octets[2] << 8) | octets[3]).toString(16)
    raw = `${raw.slice(0, lastColon)}:${hi}:${lo}`
  }

  const halves = raw.split('::')
  if (halves.length > 2) return true
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  let parts: string[]
  if (halves.length === 2) {
    const missing = 8 - (left.length + right.length)
    if (missing < 1) return true
    parts = [...left, ...Array(missing).fill('0'), ...right]
  } else {
    if (left.length !== 8) return true
    parts = left
  }
  if (parts.length !== 8 || parts.some(part => !/^[0-9a-f]{1,4}$/.test(part))) return true

  const g = parts.map(part => parseInt(part, 16))
  const ipv4From = (hi: number, lo: number) =>
    `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`

  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) {
    return true
  }
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    return isPrivateOrReservedIpv4(ipv4From(g[6], g[7]))
  }
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
    return isPrivateOrReservedIpv4(ipv4From(g[6], g[7]))
  }
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return isPrivateOrReservedIpv4(ipv4From(g[6], g[7]))
  }
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 1) return true
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true
  if ((g[0] & 0xfe00) === 0xfc00) return true
  if ((g[0] & 0xffc0) === 0xfe80) return true
  if ((g[0] & 0xffc0) === 0xfec0) return true
  if ((g[0] & 0xff00) === 0xff00) return true
  return false
}

function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.split('%')[0]
  const family = isIP(clean)
  if (family === 4) return isPrivateOrReservedIpv4(clean)
  if (family === 6) return isPrivateOrReservedIpv6(ip)
  return true
}

function isSafeRemoteImageUrl(raw: string): URL | undefined {
  if (!raw || raw.length > 2048 || !URL.canParse(raw)) return undefined
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
  const host = url.hostname.toLowerCase().replace(/\.+$/, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
    || host.endsWith('.internal') || host.endsWith('.arpa') || host.includes(':')) {
    return undefined
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) && isPrivateOrReservedIpv4(host)) return undefined
  if (/^\d+$/.test(host)) return undefined
  return url
}

const unsafeImageUrlMessage = '噗哟～图片链接不是安全的公网 HTTPS 地址，卡比不敢去拿呢！'

export async function assertPublicHost(hostname: string): Promise<void> {
  const clean = hostname.toLowerCase().replace(/\.+$/, '')
  if (isIP(clean) === 4) {
    if (isPrivateOrReservedIpv4(clean)) throw new PublicError(unsafeImageUrlMessage)
    return
  }
  const records = await dns.lookup(clean, { all: true, verbatim: true })
  if (!records.length || records.some(entry => isPrivateOrReservedIp(entry.address))) {
    throw new PublicError(unsafeImageUrlMessage)
  }
}

function toImageInput(bytes: Buffer): ImageInput {
  const mimeType = detectImageMime(bytes)
  if (!mimeType) {
    throw new PublicError('噗哟……这张图片的格式卡比看不懂，发 PNG、JPG、GIF 或 WebP 给我就好啦～')
  }
  const base64 = bytes.toString('base64')
  return { mimeType, base64, dataUrl: `data:${mimeType};base64,${base64}` }
}

async function readImageBytes(response: Response): Promise<Buffer> {
  if (!response.body) throw new PublicError('噗哟……图片好像没传过来呢，再发一次试试吧！')
  const chunks: Buffer[] = []
  let length = 0
  const reader = response.body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > maxImageBytes) {
        await reader.cancel()
        throw new PublicError('噗哟！这张图片太大块啦（超过 4 MiB），卡比一口吞不下～')
      }
      chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks, length)
  } finally {
    reader.releaseLock()
  }
}

export async function fetchImageInput(src: string): Promise<ImageInput> {
  const raw = typeof src === 'string' ? src.trim() : ''
  if (raw.startsWith('data:')) {
    const match = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,([a-zA-Z0-9+/=\s]+)$/i.exec(raw)
    if (!match) {
      throw new PublicError('噗哟……这张图片的数据格式不太对劲，换一张试试吧～')
    }
    const base64Body = match[1].replace(/\s+/g, '')
    if (base64Body.length > Math.ceil(maxImageBytes * 4 / 3) + 4) {
      throw new PublicError('噗哟！这张图片太大块啦（超过 4 MiB），卡比一口吞不下～')
    }
    const bytes = Buffer.from(base64Body, 'base64')
    if (!bytes.length || bytes.length > maxImageBytes) {
      throw new PublicError('噗哟！这张图片大小不太合适，换一张不超过 4 MiB 的图吧～')
    }
    return toImageInput(bytes)
  }

  const url = isSafeRemoteImageUrl(raw)
  if (!url) {
    throw new PublicError(unsafeImageUrlMessage)
  }
  try {
    await assertPublicHost(url.hostname)
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new PublicError('噗哟……图片没下载成功，过一会儿再发给卡比看看吧！')
    }
    return toImageInput(await readImageBytes(response))
  } catch (error) {
    if (error instanceof PublicError) throw error
    throw new PublicError('噗哟……图片下载超时或失败啦，过会儿再试一次吧！')
  }
}

export function extractImageSources(elements: { type: string, attrs?: Record<string, unknown> }[], max = 2): string[] {
  const sources: string[] = []
  for (const el of elements) {
    if (el.type !== 'img' && el.type !== 'image') continue
    const raw = typeof el.attrs?.src === 'string' ? el.attrs.src
      : typeof el.attrs?.url === 'string' ? el.attrs.url : ''
    const clean = raw.trim()
    if (!clean) continue
    sources.push(clean)
    if (sources.length >= max) break
  }
  return sources
}
