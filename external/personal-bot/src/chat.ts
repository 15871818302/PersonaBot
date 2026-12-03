import { modelConfig } from './models'
import { clipped, ImageInput, Message, modelStep, ToolRequestRejected } from './model-turn'
import { PublicError } from './public-error'

export type Turn = Message & { quote?: string }
export type ChatOptions = { images?: ImageInput[], webSearch?: boolean }

export async function chat(
  system: string,
  history: Turn[],
  text: string,
  config = modelConfig(),
  quote?: string,
  options: ChatOptions = {},
): Promise<string> {
  if (system.length > 8192) throw new PublicError('人设和系统提示过长，请缩短后重试。')
  if (text.length > 4096) throw new PublicError('这条消息过长，请分段发送。')
  const { images, webSearch } = options
  const messages: Message[] = history.slice(-12).map(({ role, content, quote }) => {
    const clean = clipped(content, 2048)
    return { role, content: quote ? JSON.stringify({ 当前发言: clean, 引用原文: clipped(quote, 512) }) : clean }
  })
  messages.push({
    role: 'user',
    content: quote ? JSON.stringify({ 当前发言: text, 引用原文: clipped(quote, 512) }) : text,
    ...(images?.length && { images }),
  })
  if (!webSearch) return (await modelStep(system, messages, config)).text

  const deadline = AbortSignal.timeout(60_000)
  try {
    return (await modelStep(system, messages, config, { webSearch: true, deadline })).text
  } catch (error) {
    if (!(error instanceof ToolRequestRejected)) throw error
    return (await modelStep(system, messages, config, { deadline })).text
  }
}
