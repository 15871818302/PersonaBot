import { Context, h, Session } from 'koishi'
import { join } from 'node:path'
import { chat, Turn } from './chat'
import { extractImageSources, fetchImageInput } from './media'
import { listModels, modelConfig, ModelPreferences } from './models'
import { loadPersona } from './persona'
import { PublicError } from './public-error'
import { isMotouBgColor, motou, motouFromAvatarUrl, networkPing, qqAvatarUrl, searchMcMods, track, weather } from './queries'
import { BotSettings, BotSettingsStore, parseDailyLimit } from './settings'

export const name = 'personal-bot'

type Conversation = { turns: Turn[], expires: number, modelKey: string }
const accessHint = '噗哟？卡比还没拿到在这里帮忙的许可呢，快请机器人主人看看白名单好不好～'
const halfHour = 30 * 60_000

type FeatureFlag = keyof Omit<BotSettings, 'userDailyLimit' | 'allowedGroups'>

const trustedGroupDefaultFlags = new Set<FeatureFlag>([
  'groupChat',
  'publicVision',
  'publicWebSearch',
  'publicWeather',
  'publicMotou',
  'publicMcMods',
  'publicParcel',
])

const featureKeys = {
  'group-chat': 'groupChat',
  '群聊': 'groupChat',
  '群聊聊天': 'groupChat',
  'vision': 'publicVision',
  '识图': 'publicVision',
  '图片': 'publicVision',
  '看图': 'publicVision',
  'web-search': 'publicWebSearch',
  'search': 'publicWebSearch',
  '联网': 'publicWebSearch',
  '搜索': 'publicWebSearch',
  'weather': 'publicWeather',
  '天气': 'publicWeather',
  'motou': 'publicMotou',
  'mmt': 'publicMotou',
  '摸摸头': 'publicMotou',
  'mcmod': 'publicMcMods',
  'mc': 'publicMcMods',
  '模组': 'publicMcMods',
  'mc模组': 'publicMcMods',
  'parcel': 'publicParcel',
  '快递': 'publicParcel',
  'netping': 'publicNetPing',
  '测速': 'publicNetPing',
  '网络检测': 'publicNetPing',
} as const satisfies Record<string, FeatureFlag>

const featureLabels: Record<FeatureFlag, string> = {
  groupChat: '群聊普通成员 @ 聊天',
  publicVision: '其他群图片识别',
  publicWebSearch: '其他群联网搜索',
  publicWeather: '其他群天气查询',
  publicMotou: '其他群摸摸头',
  publicMcMods: '其他群 MC 模组搜索',
  publicParcel: '其他群快递查询',
  publicNetPing: '普通用户网络测速',
}

const stateValues = {
  '开': true,
  '开启': true,
  'on': true,
  'true': true,
  '关': false,
  '关闭': false,
  'off': false,
  'false': false,
} as const

function allowlist(value = '') {
  return new Set(value.split(',').map(item => item.trim()).filter(Boolean))
}

export function apply(ctx: Context) {
  const users = allowlist(process.env.BOT_ALLOWED_USERS)
  const groups = allowlist(process.env.BOT_ALLOWED_GROUPS)
  const owner = process.env.BOT_OWNER_ID?.trim()
  const baseDir = ctx.baseDir ?? process.cwd()
  const preferences = new ModelPreferences(join(baseDir, 'data', 'model-preferences'))
  const settings = new BotSettingsStore(join(baseDir, 'data', 'bot-settings.json'))
  const conversations = new Map<string, Conversation>()
  const cooldowns = new Map<string, number>()
  const deniedCooldowns = new Map<string, number>()
  const ownerBusy = new Set<string>()
  const publicBusy = new Set<string>()
  const userCallsToday = new Map<string, number>()

  let budgetDate = ''
  let callsToday = 0
  let persona: string | undefined

  function isUserBusy(user: string): boolean {
    return ownerBusy.has(user) || publicBusy.has(user)
  }

  function deny(session: Session | undefined, message: string): string {
    if (!session?.platform || !session.userId) return ''
    const key = `${session.platform}:${session.userId}`
    const now = Date.now()
    if (now < (deniedCooldowns.get(key) ?? 0)) return ''
    if (deniedCooldowns.size >= 500) deniedCooldowns.delete(deniedCooldowns.keys().next().value!)
    deniedCooldowns.set(key, now + 60_000)
    return message
  }

  function isOwner(session: Session | undefined): boolean {
    return !!session?.platform && !!session.userId && session.userId !== session.selfId
      && session.platform === 'qq' && !!owner && owner === 'qq:' + session.userId
  }

  function isTrustedGroup(session: Session | undefined): boolean {
    return !!session?.platform && !!session.guildId && groups.has(session.platform + ':' + session.guildId)
  }

  function inAllowedGroup(session: Session | undefined): boolean {
    if (!session?.platform || !session.guildId) return false
    const key = session.platform + ':' + session.guildId
    return groups.has(key) || settings.get().allowedGroups.includes(key)
  }

  function canManage(session: Session | undefined): boolean {
    return !!session && isOwner(session) && (!!session.isDirect || inAllowedGroup(session))
  }

  function canChat(session: Session | undefined): boolean {
    if (!session?.platform || !session.userId || session.userId === session.selfId) return false
    if (isOwner(session)) return !!session.isDirect || inAllowedGroup(session)
    const userKey = session.platform + ':' + session.userId
    if (session.isDirect) return users.has(userKey)
    if (!inAllowedGroup(session)) return false
    return settings.get().groupChat || users.has(userKey)
  }

  function canUseFeature(session: Session | undefined, flag: FeatureFlag): boolean {
    if (canManage(session)) return true
    if (!canChat(session)) return false
    if (isTrustedGroup(session) && trustedGroupDefaultFlags.has(flag)) return true
    return settings.get()[flag]
  }

  function conversationKey(session: Session) {
    return JSON.stringify([session.platform, session.selfId, session.guildId, session.channelId, session.userId])
  }

  function preferenceKey(session: Session) {
    return JSON.stringify([session.platform, session.selfId, session.userId])
  }

  function currentModelKey(session: Session): string | undefined {
    try {
      const choice = isOwner(session) ? preferences.get(preferenceKey(session)) : undefined
      const config = modelConfig(choice)
      return JSON.stringify([config.protocol, config.base, config.model])
    } catch {
      return undefined
    }
  }

  function recordTurn(session: Session, modelKey: string, userTurn: Turn, assistantText: string) {
    const key = conversationKey(session)
    const previous = conversations.get(key)
    const turns = previous && previous.modelKey === modelKey && previous.expires > Date.now() ? previous.turns : []
    const next: Turn[] = [...turns, userTurn, { role: 'assistant', content: assistantText }]
    conversations.delete(key)
    if (conversations.size >= 100) conversations.delete(conversations.keys().next().value!)
    conversations.set(key, { turns: next.slice(-8), expires: Date.now() + halfHour, modelKey })
  }

  function rememberToolTurn(session: Session, userText: string, assistantText: string) {
    const modelKey = currentModelKey(session)
    if (!modelKey) return
    recordTurn(session, modelKey, { role: 'user', content: userText }, assistantText)
  }

  function manage(session: Session | undefined, action: () => string, deniedHint = '哼哼，这条管理指令只对机器人主人本人开放哦～') {
    if (!canManage(session)) return deny(session, deniedHint)
    try {
      return h.text(action())
    } catch (error) {
      return error instanceof PublicError ? h.text(error.message) : '噗哟……小本子翻不开了，模型配置读取失败！'
    }
  }

  ctx.setInterval(() => {
    const now = Date.now()
    for (const [key, conversation] of conversations) {
      if (conversation.expires <= now) conversations.delete(key)
    }
    for (const [key, until] of cooldowns) {
      if (until <= now) cooldowns.delete(key)
    }
    for (const [key, until] of deniedCooldowns) {
      if (until <= now) deniedCooldowns.delete(key)
    }
  }, 60_000)

  function syncBudgetDate() {
    const date = new Date().toISOString().slice(0, 10)
    if (date !== budgetDate) {
      callsToday = 0
      userCallsToday.clear()
      budgetDate = date
    }
  }

  function chargeCall(session: Session) {
    syncBudgetDate()
    if (callsToday >= 100) throw new PublicError('噗哟……今天的星星能量（100 次共用额度）用完啦，明天再继续冒险吧！')
    if (!isOwner(session)) {
      const userKey = session.platform + ':' + session.userId
      const used = userCallsToday.get(userKey) ?? 0
      const limit = settings.get().userDailyLimit
      if (used >= limit) throw new PublicError('噗哟！你今天的聊天额度已用完，明天再来找卡比玩吧～')
      userCallsToday.set(userKey, used + 1)
    }
    callsToday++
  }

  async function request<T extends string | h>(session: Session, action: () => Promise<T>, metered = false) {
    const user = session.platform + ':' + session.userId
    const ownerRequest = isOwner(session)
    const pool = ownerRequest ? ownerBusy : publicBusy
    const now = Date.now()
    if (isUserBusy(user) || (!ownerRequest && publicBusy.size >= 3) || now < (cooldowns.get(user) ?? 0)) {
      return '呼——让卡比喘口气再飞起来嘛，过一会儿再来找我，好吗？'
    }
    pool.add(user)
    cooldowns.set(user, now + 5000)
    try {
      if (metered) chargeCall(session)
      const result = await action()
      return typeof result === 'string' ? h.text(result) : result
    } catch (error) {
      return error instanceof PublicError ? h.text(error.message) : '噗哟～服务暂时打瞌睡了，快请主人检查一下配置吧！'
    } finally {
      pool.delete(user)
    }
  }

  // Keep the inspect plugin's diagnostic fields and help's command syntax copyable.
  ctx.i18n.define('$zh-CN', 'commands.inspect', {
    usage: '想看自己的编号就发 inspect 哦！想看群友或频道的话，试试下面两种写法：\ninspect @user\ninspect #channel',
    messages: {
      user: '噗哟！找到这位朋友的用户 ID 啦：{id}',
      channel: '卡比帮你瞄了一眼，频道 ID 是 {id} 哦！',
      message: '噗哟！我把这条消息上的编号都抄好啦，给你～★\n平台名：{platform}\n消息 ID：{messageId}\n频道 ID：{channelId}\n群组 ID：{guildId}\n用户 ID：{userId}\n自身 ID：{selfId}',
    },
  })
  ctx.i18n.define('$zh-CN', 'commands.help.messages', {
    'global-prolog': '噗哟！卡比能帮忙做这些事{0}：',
    'global-epilog': '想知道哪条怎么用？发「{0}help 指令名」，卡比讲给你听～',
    'subcommand-prolog': '还可以这样叫卡比帮忙{0}：',
    'command-title': '和卡比说「{0}」就好啦。',
    'command-aliases': '这些叫法我也认得：{0}。',
    'command-examples': '你可以这样喊我：',
    'command-authority': '这条需要的最低权限是 {0} 级哦。',
    'available-options': '还可以加上这些小开关：',
    'available-options-with-authority': '还可以加上这些小开关，括号里是需要的权限等级：',
    'hint-authority': '我把最低权限等级写在括号里啦',
    'hint-subcommand': '看到星号就可以继续往下看子指令哦',
  })

  ctx.before?.('command/execute', ({ command, session }) => {
    if (command?.name !== 'inspect') return
    if (!isOwner(session)) return deny(session, '哼哼，这条诊断指令只对机器人主人本人开放哦～')
  })

  const isKirby = !process.env.BOT_PERSONA_FILE?.trim()
  const pingReply = isKirby ? '噗哟！接住你的 ping 啦，蹦跶着回你一个 pong～★' : '我在，回你一个 pong。'
  ctx.command('ping', '喊卡比一声，看看在不在').action(({ session }) => {
    if (!isOwner(session)) return deny(session, '哼哼，这条测试指令只对机器人主人本人开放哦～')
    return pingReply
  })

  const modelDenied = '哼哼，这几条模型指令，我得听机器人主人本人的哦～'
  ctx.command('model-list', '看看卡比能用哪些模型和预设').alias('模型列表')
    .action(({ session }) => manage(session, listModels, modelDenied))
  ctx.command('model-current', '看看卡比现在用哪个模型陪你聊').alias('当前模型')
    .action(({ session }) => manage(session, () => {
      const choice = preferences.get(preferenceKey(session!))
      const config = modelConfig(choice)
      return `噗哟！我现在用 ${config.name} / ${config.model}${choice ? '' : '（默认）'} 陪你聊天～`
    }, modelDenied))
  ctx.command('model-switch [name:string] [model:string]', '帮卡比换个聊天模型').alias('切换模型')
    .action(({ session }, name, model) => manage(session, () => {
      if (!name) return '噗哟？想让我换哪个模型呀？发「切换模型 预设名」或「切换模型 厂商 模型ID」就好，也可以用「切换模型 默认」换回去哦～'
      if (isUserBusy(session!.platform + ':' + session!.userId)) return '噗哟！我还在忙你刚才那件事呢，等我忙完再来找我换模型吧～'
      const user = preferenceKey(session!)
      if (name === '默认') {
        if (model) return '想换回原来那个呀？只要跟我说「切换模型 默认」就好啦～'
        preferences.set(user)
        return '好耶！卡比换回服务器默认的模型啦～'
      }
      const config = modelConfig({ name, model })
      preferences.set(user, { name: config.name, model })
      return `变身完成！接下来卡比用 ${config.name} / ${config.model} 和你聊～★`
    }, modelDenied))

  ctx.command('bot-config', '查看当前权限与指令配置').alias('权限配置')
    .action(({ session }) => manage(session, () => {
      syncBudgetDate()
      const cfg = settings.get()
      const totalGroups = new Set([...groups, ...cfg.allowedGroups]).size
      return [
        `噗哟！卡比的权限小本子在这里～★`,
        `说明：.env 信任群（${groups.size} 个）默认开放聊天/识图/联网/天气/摸摸头/模组/快递`,
        `以下开关控制动态群与普通白名单用户：`,
        `群聊普通成员 @ 聊天：${cfg.groupChat ? '开启' : '关闭'}`,
        `其他群图片识别：${cfg.publicVision ? '开启' : '关闭'}`,
        `其他群联网搜索：${cfg.publicWebSearch ? '开启' : '关闭'}`,
        `其他群天气查询：${cfg.publicWeather ? '开启' : '关闭'}`,
        `其他群摸摸头：${cfg.publicMotou ? '开启' : '关闭'}`,
        `其他群 MC 模组搜索：${cfg.publicMcMods ? '开启' : '关闭'}`,
        `其他群快递查询：${cfg.publicParcel ? '开启' : '关闭'}`,
        `普通用户网络测速：${cfg.publicNetPing ? '开启' : '关闭'}`,
        `普通用户每日聊天上限：${cfg.userDailyLimit} 次/人`,
        `授权群数：${totalGroups}（配置 ${groups.size} / 动态 ${cfg.allowedGroups.length}）｜私聊白名单人数：${users.size}｜今日已用总额度：${callsToday}/100`,
      ].join('\n')
    }))

  ctx.command('bot-feature [feature:string] [state:string]', '开关指令或功能权限').alias('配置指令')
    .action(({ session }, feature, state) => manage(session, () => {
      const featureName = feature?.trim().toLowerCase()
      const key = featureName && Object.hasOwn(featureKeys, featureName)
        ? featureKeys[featureName as keyof typeof featureKeys]
        : undefined
      const stateName = state?.trim().toLowerCase()
      const enabled = stateName && Object.hasOwn(stateValues, stateName)
        ? stateValues[stateName as keyof typeof stateValues]
        : undefined
      if (!key || enabled === undefined) return '噗哟？写法是：/配置指令 <群聊|识图|联网|天气|摸摸头|模组|快递|测速> <开|关> ～'
      settings.update({ [key]: enabled })
      return `好耶！已${enabled ? '开启' : '关闭'}${featureLabels[key]}～`
    }))

  ctx.command('bot-limit [count:string]', '设置普通用户每人每日聊天上限').alias('设置限额')
    .action(({ session }, count) => manage(session, () => {
      if (!count?.trim()) return '噗哟？写法是：/设置限额 <1-100> ～'
      const limit = parseDailyLimit(count)
      settings.update({ userDailyLimit: limit })
      return `记在小本子上啦！已将普通用户每日聊天上限设为 ${limit} 次/人～`
    }))

  ctx.command('group-allow', '把当前群加入卡比的动态白名单')
    .alias('授权本群')
    .alias('允许本群')
    .action(({ session }) => {
      if (!session || !isOwner(session)) return deny(session, '哼哼，只有机器人主人本人才能给群发通行证哦～')
      if (session.isDirect || !session.guildId) return '噗哟？这条指令要在群里 @卡比 发送，才能把当前群加进小本子哦～'
      const key = session.platform + ':' + session.guildId
      try {
        if (groups.has(key) || !settings.allowGroup(key)) {
          return '噗哟～这个群本来就已经在卡比的通行证名单里啦！'
        }
        return '好耶！卡比已经把当前群记进小本子啦，现在群里的大家也可以 @我 聊天咯～★'
      } catch (error) {
        return error instanceof PublicError ? error.message : '噗哟……权限小本子写入失败，请检查数据目录权限！'
      }
    })

  ctx.command('group-revoke', '把当前群从卡比的动态白名单移除')
    .alias('取消授权本群')
    .alias('取消本群授权')
    .action(({ session }) => {
      if (!session || !isOwner(session)) return deny(session, '哼哼，只有机器人主人本人才能收回群通行证哦～')
      if (session.isDirect || !session.guildId) return '噗哟？这条指令要在群里 @卡比 发送，才能收回当前群的通行证哦～'
      const key = session.platform + ':' + session.guildId
      try {
        const removed = settings.revokeGroup(key)
        if (removed) {
          return groups.has(key)
            ? '收到！已从动态白名单移除，但这个群还写在环境配置 BOT_ALLOWED_GROUPS 里哦～'
            : '收到！卡比已经把当前群从动态白名单里划掉啦～'
        }
        if (groups.has(key)) {
          return '噗哟～这个群是写在环境配置 BOT_ALLOWED_GROUPS 里的静态白名单，需要去环境文件里移除并重启哦！'
        }
        return '噗哟？这个群本来就不在卡比的通行证名单里呀～'
      } catch (error) {
        return error instanceof PublicError ? error.message : '噗哟……权限小本子写入失败，请检查数据目录权限！'
      }
    })

  function quotedText(session: Session) {
    const quote = session.quote
    if (!quote || (quote.channel?.id && quote.channel.id !== session.channelId)
      || (quote.guild?.id && quote.guild.id !== session.guildId)) return
    const elements = quote.elements ?? h.parse(quote.content || '')
    return elements.map(el => el.type === 'text' ? el.attrs.content : ' ').join('').trim().slice(0, 512) || undefined
  }

  function quotedImageSources(session: Session): string[] {
    const quote = session.quote
    if (!quote || (quote.channel?.id && quote.channel.id !== session.channelId)
      || (quote.guild?.id && quote.guild.id !== session.guildId)) return []
    const elements = quote.elements ?? h.parse(quote.content || '')
    return extractImageSources(elements, 2)
  }

  function replyToChat(session: Session, message: string) {
    if (message?.length > 4096) {
      return isKirby ? '哇！这么大一块，卡比一口吞不下啦！分几段给我吧，每条最多 4096 个字符哦～'
        : '这段有点长，分几条发给我好吗？每条最多 4096 个字符。'
    }
    if (!message?.trim()) return '噗哟！我蹦过来啦～你说，卡比竖起耳朵听着呢！'
    const elements = h.parse(message)
    if (elements.some(element => element.type !== 'text' && element.type !== 'img' && element.type !== 'image')) {
      return '噗哟？我现在只读得懂文字和图片呀，发文字或图片告诉我好不好～'
    }
    const directImages = extractImageSources(elements, 2)
    const text = elements.filter(element => element.type === 'text').map(element => String(element.attrs.content || '')).join('').trim()
    if (directImages.length > 0 && !canUseFeature(session, 'publicVision')) {
      return deny(session, '哼哼，看图说话功能还没在这里开放呢，请机器人主人用 /配置指令 识图 开 放开吧～')
    }
    if (!text && !directImages.length) return '噗哟！我蹦过来啦～你说，卡比竖起耳朵听着呢！'

    return request(session, async () => {
      const key = conversationKey(session)
      const choice = isOwner(session) ? preferences.get(preferenceKey(session)) : undefined
      const config = modelConfig(choice)
      const modelKey = JSON.stringify([config.protocol, config.base, config.model])
      const previous = conversations.get(key)
      const turns = previous && previous.modelKey === modelKey && previous.expires > Date.now() ? previous.turns : []
      persona ??= loadPersona()
      const quote = quotedText(session)
      const quoteImages = directImages.length || !canUseFeature(session, 'publicVision') ? [] : quotedImageSources(session)
      const imageUrls = directImages.length ? directImages : quoteImages
      const images = imageUrls.length ? await Promise.all(imageUrls.map(fetchImageInput)) : []
      const userPrompt = text || '请看看这张图片，用可爱的语气告诉我你看到了什么。'
      const webSearch = canUseFeature(session, 'publicWebSearch')
      const answer = await chat(persona, turns, userPrompt, config, quote, { images, webSearch })
      const historyText = images.length ? (text ? `${text} [附带图片]` : '[图片]') : text
      recordTurn(session, modelKey, { role: 'user', content: historyText, quote }, answer)
      return answer
    }, true)
  }

  ctx.command('ai <message:text>', '来找卡比聊聊天').alias('聊天').action(({ session }, message) => {
    if (!session || !canChat(session)) return deny(session, accessHint)
    return replyToChat(session, message)
  })

  ctx.middleware((session, next) => {
    if (!canChat(session) || session.argv?.command) return next()
    const { atSelf, content } = session.stripped
    if (!content) return next()
    if (!session.isDirect && !atSelf) return next()
    return replyToChat(session, content)
  })

  ctx.command('forget', '让卡比忘掉这次会话的聊天记录').alias('忘记聊天').action(({ session }) => {
    if (!session || !canChat(session)) return deny(session, accessHint)
    if (isUserBusy(session.platform + ':' + session.userId)) return '噗哟！我还在忙刚才那件事呢，等我忙完再喊「忘记聊天」好吗～'
    conversations.delete(conversationKey(session))
    return '噗哟！我把咱们这次的聊天记录甩掉啦～来，从哪句话重新聊起？'
  })

  ctx.command('weather [city:text]', '帮卡比看看当地的天气').alias('天气').action(({ session }, city) => {
    if (!session || !canChat(session)) return deny(session, accessHint)
    if (!canUseFeature(session, 'publicWeather')) return deny(session, '哼哼，天气查询指令目前还没在这里开放哦，请机器人主人用 /配置指令 天气 开 放开～')
    if (!city?.trim()) return '噗哟？想知道哪座城的天气呀？试试输入 /weather 杭州 或 /天气 北京 ～'
    return request(session, async () => {
      const result = await weather(city)
      if (result.includes('°C')) rememberToolTurn(session, `查询天气：${city.trim().slice(0, 48)}`, result)
      return result
    }, true)
  })

  ctx.command('parcel [arg1:string] [arg2:string]', '告诉卡比单号，帮你看看包裹到哪了').alias('快递').action(({ session }, arg1, arg2) => {
    if (!session || !canChat(session)) return deny(session, accessHint)
    if (!canUseFeature(session, 'publicParcel')) return deny(session, '哼哼，查包裹功能目前还没在这里开放哦，请机器人主人用 /配置指令 快递 开 放开～')
    if (!arg1?.trim()) return '噗哟？是哪家的包裹呀？试试 /parcel 韵达 运单号，或者直接发 /parcel 运单号 也行！'
    return request(session, async () => {
      const result = await track(arg1, arg2)
      const tail = /尾号\s*([A-Za-z0-9]{1,4})/.exec(result)?.[1]
      if (tail) rememberToolTurn(session, `查询快递（尾号 ${tail}）`, result)
      return result
    }, true)
  })

  ctx.command('mmt [target:text]', '生成软乎乎的摸摸头动图').alias('摸摸头').action(({ session }, target) => {
    if (!session || !canChat(session)) return deny(session, accessHint)
    if (!canUseFeature(session, 'publicMotou')) return deny(session, '哼哼，摸摸头指令目前还没在这里开放哦，请机器人主人用 /配置指令 摸摸头 开 放开～')
    const elements = h.parse(target || '')
    const mention = elements.find(el => el.type === 'at' && el.attrs.type !== 'all'
      && typeof el.attrs.id === 'string' && el.attrs.id && el.attrs.id !== session.selfId)
    const tokens = elements
      .filter(el => el.type === 'text')
      .flatMap(el => String(el.attrs.content || '').trim().split(/\s+/))
      .filter(Boolean)
    const bot = session.bot as { config?: { id?: string } } | undefined
    const appId = String(bot?.config?.id ?? process.env.QQ_APP_ID ?? '').trim()

    let petTask: (() => Promise<Buffer>) | undefined
    if (mention) {
      const atId = String(mention.attrs.id).trim()
      const bg = tokens[0]
      if (/^[1-9]\d{4,12}$/.test(atId)) {
        petTask = () => motou(atId, bg)
      } else if (session.platform === 'qq') {
        const avatar = qqAvatarUrl(appId, atId)
        if (avatar) petTask = () => motouFromAvatarUrl(avatar, bg)
      }
      if (!petTask) return '噗哟～卡比没认出这位朋友的头像暗号呢，直接发 /mmt 对方QQ号 就能摸到啦！'
    } else if (!tokens.length || (tokens.length === 1 && isMotouBgColor(tokens[0]))) {
      const bg = tokens[0]
      if (/^[1-9]\d{4,12}$/.test(session.userId)) {
        petTask = () => motou(session.userId, bg)
      } else if (session.platform === 'qq') {
        const avatar = qqAvatarUrl(appId, session.userId)
        if (avatar) petTask = () => motouFromAvatarUrl(avatar, bg)
      }
      if (!petTask) return '噗哟？这里拿不到你的 QQ 头像呢，直接发 /mmt QQ号 [white|black|transparent] 给我就好～'
    } else if (tokens[0].startsWith('@')) {
      return '噗哟～QQ 没把 TA 的头像暗号传给卡比呢，直接发 /mmt 对方QQ号 就能摸到啦！'
    } else {
      petTask = () => motou(tokens[0], tokens[1])
    }

    return request(session, async () => {
      const gif = await petTask!()
      return h('template', [h.text('噗哟！软乎乎地摸摸头，不许躲哦～★'), h.image(gif, 'image/gif')])
    }, true)
  })

  ctx.command('mcmod [query:text]', '去方块仓库搜索 MC 模组或插件')
    .alias('mc模组')
    .alias('模组')
    .option('source', '-s <source:string> 搜索来源 (all|modrinth|spigotmc)')
    .option('type', '-t <type:string> 资源类型 (mod|plugin)')
    .action(({ session, options = {} }, query) => {
      if (!session || !canChat(session)) return deny(session, accessHint)
      if (!canUseFeature(session, 'publicMcMods')) return deny(session, '哼哼，MC 模组搜索指令目前还没在这里开放哦，请机器人主人用 /配置指令 模组 开 放开～')
      if (!query?.trim()) return '噗哟？想找什么 MC 模组呀？试试 /mcmod sodium 或 /模组 jei ～'
      return request(session, async () => {
        const result = await searchMcMods(query, options.source, options.type)
        if (result.includes('搜寻结果')) {
          rememberToolTurn(session, `搜索 MC 模组：${query.trim().slice(0, 64)}`, result)
        }
        return result
      }, true)
    })

  ctx.command('netping [host:string]', '顺着网线探测目标主机的延迟')
    .alias('测速')
    .alias('网络检测')
    .alias('nping')
    .action(({ session }, host) => {
      if (!session || !canChat(session)) return deny(session, accessHint)
      if (!canUseFeature(session, 'publicNetPing')) return deny(session, '哼哼，网络测速指令目前只对机器人主人开放哦～')
      if (!host?.trim()) return '噗哟？要测哪台主机呀？试试 /netping cn.bing.com 或 /测速 github.com ～'
      return request(session, async () => {
        const result = await networkPing(host)
        if (result.includes('平均延迟')) {
          rememberToolTurn(session, `网络测速：${host.trim().slice(0, 128)}`, result)
        }
        return result
      }, true)
    })
}
