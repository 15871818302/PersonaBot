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
  const [a, b] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  return a >= 224
}

function isSafeRemoteImageUrl(raw: string): URL | undefined {
  if (!raw || raw.length > 2048 || !URL.canParse(raw)) return undefined
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password) return undefined
  const host = url.hostname.toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
    || host.endsWith('.internal') || host.endsWith('.arpa') || host.includes(':')) {
    return undefined
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) && isPrivateOrReservedIpv4(host)) return undefined
  if (/^\d+$/.test(host)) return undefined
  return url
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
    throw new PublicError('噗哟～图片链接不是安全的公网 HTTPS 地址，卡比不敢去拿呢！')
  }
  try {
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
