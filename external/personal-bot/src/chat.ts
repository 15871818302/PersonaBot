import { modelConfig } from './models'
import { clipped, Message, modelStep } from './model-turn'
import { PublicError } from './public-error'

export type Turn = Message & { quote?: string }

export async function chat(system: string, history: Turn[], text: string, config = modelConfig(), quote?: string): Promise<string> {
  if (system.length > 8192) throw new PublicError('人设和系统提示过长，请缩短后重试。')
  if (text.length > 4096) throw new PublicError('这条消息过长，请分段发送。')
  const turns: Turn[] = history.slice(-12).map(turn => ({ ...turn, content: clipped(turn.content, 2048) }))
  turns.push({ role: 'user', content: text, quote })
  const messages = turns.map(({ role, content, quote }) => ({
    role, content: quote ? JSON.stringify({ 当前发言: content, 引用原文: clipped(quote, 512) }) : content,
  }))
  return (await modelStep(system, messages, config)).text
}
