import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { PublicError } from './public-error'

export type BotSettings = {
  groupChat: boolean
  publicVision: boolean
  publicWebSearch: boolean
  publicWeather: boolean
  publicMotou: boolean
  publicMcMods: boolean
  publicParcel: boolean
  publicNetPing: boolean
  userDailyLimit: number
  allowedGroups: string[]
}

const groupKeyPattern = /^[a-z][a-z0-9_-]*:[^\s,]{1,128}$/i
const maxDynamicGroups = 100

function normalizeGroups(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = item.trim()
    if (!groupKeyPattern.test(clean) || seen.has(clean)) continue
    seen.add(clean)
    result.push(clean)
    if (result.length >= maxDynamicGroups) break
  }
  return result
}

export function parseDailyLimit(value: string | undefined, fallback = 20): number {
  const trimmed = value?.trim()
  if (!trimmed) return fallback
  if (!/^\d+$/.test(trimmed)) {
    throw new PublicError('噗哟！每日限额要填 1 到 100 之间的整数才行哦～')
  }
  const parsed = Number(trimmed)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new PublicError('噗哟！每日限额要填 1 到 100 之间的整数才行哦～')
  }
  return parsed
}

function envDefaultLimit(): number {
  try {
    return parseDailyLimit(process.env.BOT_USER_DAILY_LIMIT, 20)
  } catch {
    return 20
  }
}

export class BotSettingsStore {
  private defaults: BotSettings

  constructor(private filePath: string, defaults: Partial<BotSettings> = {}) {
    this.defaults = {
      groupChat: defaults.groupChat ?? true,
      publicVision: defaults.publicVision ?? false,
      publicWebSearch: defaults.publicWebSearch ?? false,
      publicWeather: defaults.publicWeather ?? false,
      publicMotou: defaults.publicMotou ?? false,
      publicMcMods: defaults.publicMcMods ?? false,
      publicParcel: defaults.publicParcel ?? false,
      publicNetPing: defaults.publicNetPing ?? false,
      userDailyLimit: defaults.userDailyLimit ?? envDefaultLimit(),
      allowedGroups: normalizeGroups(defaults.allowedGroups ?? []),
    }
  }

  private normalize(raw: unknown): BotSettings {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid settings')
    const data = raw as Record<string, unknown>
    const flag = (key: keyof Omit<BotSettings, 'userDailyLimit' | 'allowedGroups'>) =>
      typeof data[key] === 'boolean' ? data[key] : this.defaults[key]
    const userDailyLimit = typeof data.userDailyLimit === 'number'
      && Number.isInteger(data.userDailyLimit)
      && data.userDailyLimit >= 1
      && data.userDailyLimit <= 100
      ? data.userDailyLimit
      : this.defaults.userDailyLimit
    const allowedGroups = Array.isArray(data.allowedGroups)
      ? normalizeGroups(data.allowedGroups)
      : [...this.defaults.allowedGroups]
    return {
      groupChat: flag('groupChat'),
      publicVision: flag('publicVision'),
      publicWebSearch: flag('publicWebSearch'),
      publicWeather: flag('publicWeather'),
      publicMotou: flag('publicMotou'),
      publicMcMods: flag('publicMcMods'),
      publicParcel: flag('publicParcel'),
      publicNetPing: flag('publicNetPing'),
      userDailyLimit,
      allowedGroups,
    }
  }

  get(): BotSettings {
    try {
      const content = readFileSync(this.filePath, 'utf8')
      return this.normalize(JSON.parse(content))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { ...this.defaults, allowedGroups: [...this.defaults.allowedGroups] }
      }
      throw new PublicError('噗哟……保存好的权限小本子好像打不开了，快找主人看看！')
    }
  }

  update(patch: Partial<BotSettings>): BotSettings {
    const current = this.get()
    const next: BotSettings = {
      groupChat: patch.groupChat ?? current.groupChat,
      publicVision: patch.publicVision ?? current.publicVision,
      publicWebSearch: patch.publicWebSearch ?? current.publicWebSearch,
      publicWeather: patch.publicWeather ?? current.publicWeather,
      publicMotou: patch.publicMotou ?? current.publicMotou,
      publicMcMods: patch.publicMcMods ?? current.publicMcMods,
      publicParcel: patch.publicParcel ?? current.publicParcel,
      publicNetPing: patch.publicNetPing ?? current.publicNetPing,
      userDailyLimit: patch.userDailyLimit ?? current.userDailyLimit,
      allowedGroups: patch.allowedGroups !== undefined ? normalizeGroups(patch.allowedGroups) : current.allowedGroups,
    }
    if (typeof next.groupChat !== 'boolean'
      || typeof next.publicVision !== 'boolean'
      || typeof next.publicWebSearch !== 'boolean'
      || typeof next.publicWeather !== 'boolean'
      || typeof next.publicMotou !== 'boolean'
      || typeof next.publicMcMods !== 'boolean'
      || typeof next.publicParcel !== 'boolean'
      || typeof next.publicNetPing !== 'boolean'
      || !Number.isInteger(next.userDailyLimit) || next.userDailyLimit < 1 || next.userDailyLimit > 100) {
      throw new PublicError('噗哟？这个权限参数不太对劲，卡比没敢存下来！')
    }
    const temporary = this.filePath + '.' + randomUUID()
    try {
      mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 })
      try {
        writeFileSync(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
        renameSync(temporary, this.filePath)
      } finally {
        rmSync(temporary, { force: true })
      }
      return next
    } catch {
      throw new PublicError('噗哟……权限小本子写不进去呢，请检查数据目录的写入权限！')
    }
  }

  allowGroup(groupKey: string): boolean {
    const clean = typeof groupKey === 'string' ? groupKey.trim() : ''
    if (!groupKeyPattern.test(clean)) {
      throw new PublicError('噗哟？群组编号格式不对，没法记进小本子呢！')
    }
    const current = this.get()
    if (current.allowedGroups.includes(clean)) return false
    if (current.allowedGroups.length >= maxDynamicGroups) {
      throw new PublicError('噗哟……卡比的小本子记满 100 个动态群啦，先取消几个不需要的吧！')
    }
    this.update({ allowedGroups: [...current.allowedGroups, clean] })
    return true
  }

  revokeGroup(groupKey: string): boolean {
    const clean = typeof groupKey === 'string' ? groupKey.trim() : ''
    const current = this.get()
    const next = current.allowedGroups.filter(item => item !== clean)
    if (next.length === current.allowedGroups.length) return false
    this.update({ allowedGroups: next })
    return true
  }
}
