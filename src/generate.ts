/**
 * Bounded auxiliary suggestion generation: transcript framing, secret
 * redaction, route resolution, deadline-fused LLM dispatch, and output
 * sanitization. Generation is PURE with respect to durability: it returns the
 * suggestion payload and the caller persists it through the plugin's own
 * storage domain (see ./records.ts). Nothing is ever written to the session
 * log — that is what made sessions unreadable (issue #4).
 * @module @studyzy/dsh-suggest-prompt/generate
 */

import type { Context } from '@deepseek-ai/cordis'
import {
  BlockAssembler,
  createUserMessage,
  ReasoningEffortId,
} from '@deepseek-ai/dsh-llm'
import type { FinishReason, GenerateOptions, Message } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import { deadline, MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type { SuggestPromptStorageRecord } from './domain.ts'
import { cleanSuggestion, hasCJK, sanitizeSuggestion, shouldFilterSuggestion } from './sanitize.ts'
import type { SuggestPromptTranscriptState } from './types.ts'
import type { Config } from './index.ts'

/** Capability-owned timeout reason code for auxiliary suggestion requests. */
export const SUGGEST_PROMPT_TIMEOUT_CODE = 'SUGGEST_PROMPT_TIMEOUT'

/**
 * Suggestion generation is an opportunistic, must-be-fast-and-cheap auxiliary
 * call: reasoning/thinking is disabled. `off` maps to `thinking: disabled` on
 * the DeepSeek adapter and to `reasoning_effort: off` on OpenAI-compatible
 * (pi-ai) routes, so the request never spends budget on a chain of thought.
 */
const SUGGEST_REASONING_EFFORT = ReasoningEffortId('off')

/**
 * Informational purpose tag for auxiliary suggestion calls. The published
 * `GenerateOptions['purpose']` union predates the suggest-prompt capability and
 * no provider tailors transport for it yet, so the literal widens through
 * `unknown` once; the runtime value stays `'suggest-prompt'` for providers that
 * learn it later.
 */
const SUGGEST_PURPOSE = 'suggest-prompt' as unknown as Exclude<GenerateOptions['purpose'], undefined>

/**
 * Output-budget multiplier for the one retry after a thinking model spends its
 * whole budget on reasoning. `reasoningEffort: 'off'` only disables thinking on
 * adapters that honor it (the pi-ai adapter omits the option instead), so the
 * fallback must not depend on any provider-specific flag.
 */
const THINKING_RETRY_MAX_TOKENS_MULTIPLIER = 4

/** Validated immutable suggestion policy. */
export interface ResolvedSuggestPromptConfig extends Config {}

/** Complete configuration key set for direct construction validation. */
const CONFIG_KEYS: ReadonlySet<string> = new Set([
  'maxInputBytes',
  'maxOutputTokens',
  'timeoutMs',
  'maxRecentTurns',
  'maxTranscriptChars',
  'maxSuggestionChars',
  'provider',
  'model',
  'acceptKey',
])

/** Validate one positive integer limit. */
function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`suggest-prompt: ${name} must be a positive integer`)
  }
}

/**
 * Read one configuration field as plain data.
 *
 * `dsh >= 0.2.0` settings expose a `volatile()`-marked field as a live
 * reference (`{ get(), set() }`) rather than the value itself, so the loader
 * hands this plugin reference objects for exactly the fields the settings form
 * may edit live. Everything downstream wants plain JSON, so unwrap here — at
 * the one boundary where untrusted config enters — rather than at each read.
 * A non-reference value passes through unchanged, which keeps the plugin usable
 * with a plain config object (tests, direct composition).
 * @param value - a config field, possibly a volatile reference.
 * @returns the plain value.
 */
function readConfigField(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function') {
    return (value as { get(): unknown }).get()
  }
  return value
}

/**
 * Unwrap every volatile reference in a config object, dropping `undefined`
 * fields so an absent optional stays absent rather than becoming an explicit
 * undefined key.
 * @param config - the raw plugin config.
 * @returns a plain object of resolved values.
 */
function unwrapVolatileFields(config: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(config)) {
    const value = readConfigField(raw)
    if (value !== undefined) out[key] = value
  }
  return out
}

/**
 * Validate and detach the required suggestion policy.
 * @param config - untrusted plugin configuration.
 * @returns immutable policy with optional route absence preserved.
 */
export function resolveSuggestPromptConfig(config: Config): ResolvedSuggestPromptConfig {
  const candidate: unknown = config
  if (candidate === null || typeof candidate !== 'object') {
    throw new Error('suggest-prompt: configuration is required')
  }
  const value = unwrapVolatileFields(candidate as Record<string, unknown>) as unknown as Config
  for (const key of Object.keys(value)) {
    if (!CONFIG_KEYS.has(key)) throw new Error(`suggest-prompt: unknown config key "${key}"`)
  }
  assertPositiveInteger('maxInputBytes', value.maxInputBytes)
  assertPositiveInteger('maxOutputTokens', value.maxOutputTokens)
  assertPositiveInteger('timeoutMs', value.timeoutMs)
  if (value.maxRecentTurns !== undefined) assertPositiveInteger('maxRecentTurns', value.maxRecentTurns)
  assertPositiveInteger('maxTranscriptChars', value.maxTranscriptChars)
  assertPositiveInteger('maxSuggestionChars', value.maxSuggestionChars)
  if (value.timeoutMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`suggest-prompt: timeoutMs must not exceed ${MAX_TIMER_DELAY_MS}`)
  }
  // provider and model are independent per-field overrides of the session route:
  // either may be set alone and the missing member falls back to the session's
  // latest logged route (see routeOf). Only a present override is validated.
  if (value.provider !== undefined
    && (typeof value.provider !== 'string' || value.provider.length === 0)) {
    throw new Error('suggest-prompt: provider override must be a non-empty string')
  }
  if (value.model !== undefined
    && (typeof value.model !== 'string' || value.model.length === 0)) {
    throw new Error('suggest-prompt: model override must be a non-empty string')
  }
  if (value.acceptKey !== undefined
    && (typeof value.acceptKey !== 'string' || value.acceptKey.trim().length === 0)) {
    throw new Error('suggest-prompt: acceptKey must be a non-empty shortcut string')
  }
  return deepFreeze(Object.assign({}, value))
}

/**
 * Stable instruction for the suggestion extraction call. The model is bound to
 * predicting the user's next prompt in the user's own voice, forbidden from
 * generating content or meta-text; `language` constrains the reply language to
 * match the conversation.
 * @param maxSuggestionChars - visible-character cap baked into the instruction.
 * @param language - reply language ("简体中文" for CJK conversations, else "English").
 */
export function systemPrompt(maxSuggestionChars: number, language: string): string {
  if (language === '简体中文') return chineseSystemPrompt(maxSuggestionChars)
  return [
    'You are a prompt suggestion generator. Your ONLY purpose is to predict the user\'s next prompt in a coding-assistant chat — never to generate content.',
    '',
    'Your job:',
    '1. Read the user\'s most recent message and the assistant\'s final answer.',
    '2. Predict what the USER would naturally type next — not what the assistant should do.',
    '',
    'CRITICAL CONSTRAINTS:',
    '- You are NOT a code generator, writer, or task executor.',
    '- You MUST respond with ONLY the suggestion text, on a single line.',
    '- NEVER generate, implement, code, or produce any content.',
    '- NEVER provide explanations, reasoning, or extra text.',
    '- NEVER use quotes, labels, Markdown, XML, or formatting.',
    '- Be specific when you can — name files, functions, or actions.',
    '- If the next step is not obvious, reply with nothing at all.',
    '',
    'THE TEST: would the user think "I was just about to type that"?',
    '',
    'EXAMPLES:',
    'User asked "fix the bug and run tests", bug is fixed -> "run the tests"',
    'After code written -> "try it out"',
    'Assistant offers options -> pick the one the user would choose',
    'Assistant asks to continue -> "yes" or "go ahead"',
    'Task complete, obvious follow-up -> "commit this" or "push it"',
    'After an error or misunderstanding -> reply with nothing',
    '',
    'NEVER SUGGEST:',
    '- Evaluative feedback ("looks good", "thanks")',
    '- Questions ("what about...?")',
    '- Assistant-voice phrasing ("Let me...", "I\'ll...", "Here\'s...")',
    '- New ideas the user did not ask about',
    '- Multiple sentences',
    '',
    'Reply with ONLY the suggestion, 3-12 words, no quotes or explanation. If the next step is not obvious, reply with nothing.',
    '',
    `Language: ${language}`,
    `At most ${maxSuggestionChars} visible characters.`,
  ].join('\n')
}

/**
 * Chinese counterpart of the system prompt. Localizing the instructions and
 * few-shot examples — not just the final `Language:` line — keeps a model from
 * following the English examples and answering an all-Chinese conversation in
 * English.
 * @param maxSuggestionChars - visible-character cap baked into the instruction.
 */
function chineseSystemPrompt(maxSuggestionChars: number): string {
  return [
    '你是一个提示词建议生成器。你唯一的任务是在编程助手对话中预测用户接下来会输入的提示词——绝不生成内容。',
    '',
    '你的工作：',
    '1. 阅读用户最近一条消息和助手的最终回答。',
    '2. 预测用户接下来会自然输入什么——而不是助手应该做什么。',
    '',
    '关键约束：',
    '- 你不是代码生成器、写作者或任务执行器。',
    '- 你必须只输出建议文本，且只有一行。',
    '- 绝不要生成、实现、编写或产出任何内容。',
    '- 绝不要提供解释、推理或额外文字。',
    '- 绝不要使用引号、标签、Markdown、XML 或任何格式。',
    '- 尽量具体——点名文件、函数或操作。',
    '- 即使上下文或回答里包含英文代码、日志、文件名，也只输出简体中文。',
    '- 如果下一步不明显，什么都不要回复。',
    '',
    '检验标准：用户会不会想“我正打算输入这个”？',
    '',
    '示例：',
    '用户说“修好这个 bug 并跑测试”，bug 已修复 -> “跑一下测试”',
    '代码写完后 -> “试试看”',
    '助手给出选项 -> 选择用户会选的那一个',
    '助手询问是否继续 -> “好”或“继续”',
    '任务完成，明显的下一步 -> “提交这个”或“推送”',
    '遇到错误或误解 -> 不回复',
    '',
    '绝不要建议：',
    '- 评价性反馈（“看起来不错”“谢谢”）',
    '- 问句（“那……怎么样？”）',
    '- 助手口吻（“让我……”“我会……”“这是……”）',
    '- 用户没有要求的新想法',
    '- 多句话',
    '',
    '只回复建议本身，3-12 个词，不要引号或解释。如果下一步不明显，什么都不回复。',
    '',
    '语言：简体中文',
    `最多 ${maxSuggestionChars} 个可见字符。`,
  ].join('\n')
}

/**
 * Pick the reply language for the suggestion. The newest user message decides
 * when it carries CJK text; when it does not (a short English command like
 * "ok" or "run it", a pasted log, a path), the recent history breaks the tie so
 * one non-CJK message does not flip an otherwise all-Chinese conversation to
 * English. Two or more CJK user messages among the last four keep Chinese.
 * @param pairs - the window passed to the model (newest last).
 * @param history - older retained user/assistant pairs, oldest first, used only
 *   to judge the conversation language when the window is all non-CJK.
 * @returns "简体中文" for a Chinese conversation, otherwise "English".
 */
export function suggestionLanguage(
  pairs: readonly TranscriptPair[],
  history: readonly TranscriptPair[] = [],
): string {
  const users = [...history, ...pairs].filter(pair => pair.role === 'user')
  if (users.length === 0) return 'English'
  const latest = users[users.length - 1]
  if (latest !== undefined && hasCJK(latest.text)) return '简体中文'
  const recent = users.slice(-4)
  const cjkCount = recent.filter(user => hasCJK(user.text)).length
  return cjkCount >= 2 ? '简体中文' : 'English'
}

/** Frame the kept pairs as labelled blocks so the model reads them as context. */
function frameTranscript(pairs: readonly TranscriptPair[]): string {
  const blocks: string[] = []
  for (const pair of pairs) {
    blocks.push(pair.role === 'user' ? `[User Message]\n${pair.text}` : `[Assistant Response]\n${pair.text}`)
  }
  return blocks.join('\n\n')
}

/** One redacted user/assistant exchange line ready for framing. */
export interface TranscriptPair {
  readonly role: 'user' | 'assistant'
  readonly text: string
}

/** The bounded transcript handed to the model, plus its log attribution. */
export interface Transcript {
  readonly pairs: readonly TranscriptPair[]
  readonly sourceMessageSeqs: readonly number[]
  readonly baseSeq: number
}

/** Keep the newest pairs while the budget lasts; always keep the newest one. */
function keepTail(pairs: readonly TranscriptPair[], budget: number): number {
  let remaining = budget
  let kept = 0
  for (const pair of [...pairs].reverse()) {
    const cost = pair.role.length + pair.text.length + 2
    if (cost > remaining && kept > 0) break
    kept += 1
    remaining -= cost
  }
  return Math.max(1, kept)
}

/**
 * Build the model-visible transcript from the retained fold state: user and
 * assistant pairs of the last `maxRecentTurns` completed turns (default 1 —
 * only the last completed turn's user input and assistant final answer),
 * tail-trimmed to `maxTranscriptChars`.
 *
 * The state arrives pre-redacted and pre-filtered from
 * `applyTranscriptProjection`; this function only bounds the window and the
 * character budget. Reading fold state — rather than scanning session history
 * — is what keeps the plugin clear of the deprecated synchronous history
 * readers.
 * @param state - the retained `suggestPromptTranscript` fold state.
 * @param maxRecentTurns - completed-turn tail to include (1 keeps only the last turn).
 * @param maxTranscriptChars - character budget for the kept tail.
 * @returns the bounded transcript, or `undefined` when the window holds no text.
 */
export function buildTranscript(
  state: SuggestPromptTranscriptState,
  maxRecentTurns: number,
  maxTranscriptChars: number,
): Transcript | undefined {
  const lastTurn = state.lastCompletedTurn
  if (lastTurn === 0) return undefined
  const cutoffTurn = Math.max(1, lastTurn - Math.max(1, maxRecentTurns) + 1)
  const inWindow = state.entries.filter(entry => entry.turn >= cutoffTurn)
  if (inWindow.length === 0) return undefined
  const pairs: TranscriptPair[] = inWindow.map(entry => ({ role: entry.role, text: entry.text }))
  const sourceMessageSeqs = inWindow.map(entry => entry.seq)
  const keptCount = keepTail(pairs, Math.max(1, maxTranscriptChars))
  const kept = pairs.slice(pairs.length - keptCount)
  const keptSeqs = sourceMessageSeqs.slice(sourceMessageSeqs.length - keptCount)
  return {
    pairs: kept,
    sourceMessageSeqs: keptSeqs,
    // keptSeqs is a tail slice, so the newest retained seq is the baseSeq.
    baseSeq: keptSeqs[keptSeqs.length - 1] ?? 0,
  }
}

/**
 * Resolve the effective route: an explicit override wins for a member, and a
 * missing member falls back to the session's latest logged request route.
 * An override whose provider has no registered adapter is stale (a harness
 * upgrade can retire a provider name while the settings card keeps it), so the
 * whole override is dropped in favour of the session route.
 * @param ctx - context exposing the LLM adapter registry.
 * @param session - session whose logged request header supplies the fallback.
 * @param config - validated suggestion policy.
 * @returns the complete route, or throws when neither a configured pair nor a
 * logged session route supplies every member.
 */
function routeOf(
  ctx: Context,
  session: Session,
  config: ResolvedSuggestPromptConfig,
): { readonly provider: string; readonly model: string } {
  const registered = new Set(ctx.llm.listProviders().map(info => info.id))
  const staleProvider = config.provider !== undefined && !registered.has(config.provider)
  const route = session.requestHeader()?.config
  const provider = staleProvider ? route?.provider : config.provider ?? route?.provider
  const model = staleProvider ? route?.model : config.model ?? route?.model
  if (provider !== undefined && model !== undefined && provider.length > 0 && model.length > 0) {
    return { provider, model }
  }
  throw new Error('suggest-prompt: no complete route is available; configure provider and model, or run a turn that logs a session route')
}

/** Translate terminal finish reasons into an auxiliary-call failure. */
function finishError(finish: FinishReason): Error | undefined {
  switch (finish.kind) {
    case 'stop':
      return undefined
    case 'error':
    case 'aborted': {
      const error = new Error(finish.failure.message) as Error & { code?: string }
      error.code = finish.failure.code
      return error
    }
    case 'max-tokens':
      return new Error('suggest-prompt: suggestion output reached maxOutputTokens')
    case 'tool-calls':
      return new Error('suggest-prompt: suggestion model unexpectedly requested a tool')
    /* v8 ignore next 2 -- FinishReason is a closed five-member union; this default cannot be reached */
    default:
      return new Error(`suggest-prompt: unsupported finish reason "${String((finish as { kind?: unknown }).kind)}"`)
  }
}

/** One drained auxiliary call: its content blocks and terminal finish reason. */
interface DrainResult {
  readonly blocks: ReturnType<BlockAssembler['blocks']>
  readonly finish: FinishReason
}

/**
 * Whether a reply spent its output budget on reasoning and emitted no text.
 *
 * A genuine "stay silent" reply is a `stop` with an empty text block and no
 * reasoning; that stays a silent no-suggestion. Terminal errors and tool calls
 * are never masks for this miss — they remain failures.
 * @param result - one drained auxiliary call.
 * @returns true when a larger output budget is worth one retry.
 */
function isThinkingOnlyMiss(result: DrainResult): boolean {
  if (result.finish.kind !== 'stop' && result.finish.kind !== 'max-tokens') return false
  const hasText = result.blocks.some(block => block.type === 'text' && block.text.trim().length > 0)
  if (hasText) return false
  return result.blocks.some(block => block.type === 'reasoning') || result.finish.kind === 'max-tokens'
}

/**
 * Generate one suggestion for a completed turn through the shared auxiliary
 * LLM call.
 * @param ctx - context exposing the registered LLM service.
 * @param config - validated suggestion policy.
 * @param session - owning session log.
 * @param turn - completed turn whose completion this suggestion answers.
 * @param signal - cancellation forwarded to the auxiliary call.
 * @returns the generated suggestion payload, or `undefined` when the model
 * produced no usable suggestion (an empty or semantically rejectable reply —
 * the system prompt tells it to reply with nothing when the next step is not
 * obvious). Genuine failures throw. Persisting the result is the caller's job.
 */
export async function generateSuggestion(
  ctx: Context,
  config: ResolvedSuggestPromptConfig,
  session: Session,
  turn: number,
  transcriptState: SuggestPromptTranscriptState,
  signal: AbortSignal,
): Promise<SuggestPromptStorageRecord | undefined> {
  signal.throwIfAborted()
  const transcript = buildTranscript(transcriptState, config.maxRecentTurns ?? 1, config.maxTranscriptChars)
  if (transcript === undefined) {
    throw new Error('suggest-prompt: session has no model-visible transcript to suggest from')
  }
  const route = routeOf(ctx, session, config)
  const language = suggestionLanguage(
    transcript.pairs,
    transcriptState.entries.map(entry => ({ role: entry.role, text: entry.text })),
  )
  const system = systemPrompt(config.maxSuggestionChars, language)
  const framed = frameTranscript(transcript.pairs)
  const inputBytes = Buffer.byteLength(framed, 'utf8')
  if (inputBytes > config.maxInputBytes) {
    throw new Error(`suggest-prompt: input is ${inputBytes} bytes, exceeding maxInputBytes ${config.maxInputBytes}`)
  }
  const messages: Message[] = [createUserMessage({
    content: [{ type: 'text', text: framed }],
    source: { kind: 'suggest-prompt', plugin: 'dsh-suggest-prompt', form: 'transcript' },
  })]
  using callDeadline = deadline(signal, config.timeoutMs, SUGGEST_PROMPT_TIMEOUT_CODE)
  const requestOptions = (reasoningOff: boolean, maxTokens: number): GenerateOptions => deepFreeze({
    provider: route.provider,
    model: route.model,
    messages,
    system,
    maxTokens,
    sessionId: session.id,
    purpose: SUGGEST_PURPOSE,
    ...(reasoningOff ? { reasoningEffort: SUGGEST_REASONING_EFFORT } : {}),
    signal: callDeadline.signal,
  })
  // The request is tried reasoning-off first (fast and cheap); a model whose
  // adapter rejects `off` (UNSUPPORTED_REASONING_EFFORT) retries without the
  // override so a suggestion still generates. The only durable trace of the
  // exchange is the suggestion record; the thinking-model fallback below is
  // the one case that reports a warning.
  callDeadline.signal.throwIfAborted()
  const drain = async (options: GenerateOptions): Promise<DrainResult> => {
    const assembler = new BlockAssembler()
    for await (const chunk of ctx.llm.stream(options)) {
      callDeadline.signal.throwIfAborted()
      assembler.push(chunk)
    }
    callDeadline.signal.throwIfAborted()
    const result: DrainResult = { blocks: assembler.blocks(), finish: assembler.finish }
    const terminalError = finishError(result.finish)
    // A reasoning-only miss is handled by the retry below instead of failing
    // here, so the caller can inspect the blocks that explain the miss.
    if (terminalError !== undefined && !isThinkingOnlyMiss(result)) throw terminalError
    return result
  }
  let reasoningOff = true
  let result: DrainResult
  try {
    result = await drain(requestOptions(true, config.maxOutputTokens))
  } catch (error: unknown) {
    if ((error as { code?: unknown } | null)?.code !== 'UNSUPPORTED_REASONING_EFFORT') throw error
    reasoningOff = false
    result = await drain(requestOptions(false, config.maxOutputTokens))
  }
  // A thinking model can consume the entire output budget on reasoning and
  // return no text. `off` cannot prevent that on every adapter, so retry once
  // with a larger budget — provider-agnostic, and visible instead of silent.
  if (isThinkingOnlyMiss(result)) {
    ctx.logger.warn('suggest-prompt: suggestion model returned reasoning-only output; retrying with a larger output budget')
    result = await drain(requestOptions(reasoningOff, config.maxOutputTokens * THINKING_RETRY_MAX_TOKENS_MULTIPLIER))
    if (isThinkingOnlyMiss(result)) {
      throw new Error('suggest-prompt: suggestion model returned reasoning-only output even with a larger output budget')
    }
  }
  const blocks = result.blocks
  if (blocks.some(block => block.type === 'tool-call')) {
    throw new Error('suggest-prompt: suggestion output must contain text only')
  }
  const text = blocks
    .filter((block): block is Extract<(typeof blocks)[number], { type: 'text' }> => block.type === 'text')
    .map(block => block.text)
    .join(' ')
  // Filter the cleaned-but-untruncated output so verbose replies are dropped,
  // not silently truncated into a cut-off suggestion.
  const cleaned = cleanSuggestion(text)
  if (cleaned.length === 0 || shouldFilterSuggestion(cleaned)) {
    // An empty or semantically rejectable reply is a normal "no suggestion"
    // (the prompt tells the model to stay silent when the next step is not
    // obvious), not a failure. Nothing reaches the log.
    return undefined
  }
  const { text: suggestion, truncated } = sanitizeSuggestion(cleaned, config.maxSuggestionChars)
  return {
    version: 1,
    turn,
    baseSeq: transcript.baseSeq,
    text: suggestion,
    truncated,
    route,
    acceptKey: config.acceptKey ?? 'Tab',
  }
}
