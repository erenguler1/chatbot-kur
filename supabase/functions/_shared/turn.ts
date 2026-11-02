// One customer chat turn, channel independent: the web widget (public-chat)
// and, later, the WhatsApp webhook call the same steps. Moved from
// public-chat/index.ts without behavior change (queries, their order, the
// parallel retrieval / leads lookups and the single clock are the same).
// service_role client: the bot filter is the only isolation (AGENTS.md → RAG).

import type Anthropic from 'npm:@anthropic-ai/sdk'
import type { SupabaseClient } from 'npm:@supabase/supabase-js'
import { type Bot, buildSystemPrompt, type ChannelContext, type PreviousContext, type QAPair } from './prompt.ts'
import { type RetrievalResult, retrieveDocuments, sourcesForAnswer } from './retrieval.ts'
import { isNoMatchAnswer, recordUnanswered } from './unanswered.ts'
import { streamReply } from './claude.ts'
import { conversationLeads, finishReply, guardedReply, type LeadContext, planReply } from './leads.ts'
import { parseBusinessHours } from './hours.ts'
import { botTools, toolRunner } from './tools.ts'
import {
  carriedChunks,
  chunkIdsToStore,
  HISTORY_COLUMNS,
  loadChunks,
  recentContext,
  type StoredToolResult,
  toolResultsToStore,
} from './carryover.ts'

const RATE_LIMIT_WINDOW_MINUTES = 5
const RATE_LIMIT_MAX_MESSAGES = 30

const NEW_CONVERSATION_TITLE = 'Yeni sohbet'

export type ConversationTarget =
  // Web: the session's latest conversation, or a new one.
  | { kind: 'session'; sessionId: string }
  // WhatsApp: a conversation the caller already resolved; excludeMessageIds
  // are the pending customer messages it already stored (not history).
  | { kind: 'existing'; conversationId: string; sessionId: string; excludeMessageIds: string[] }

export interface TurnInput {
  botId: string
  target: ConversationTarget
  // Web: [message]; WhatsApp: the pending messages, in order.
  userMessages: string[]
  // Web true; WhatsApp false (stored when they arrived).
  storeUserMessages: boolean
  // WhatsApp: channel section in the prompt; web: undefined (prompt unchanged).
  channel?: ChannelContext
  // WhatsApp: the sender's normalized number for the request tools (leads.ts).
  verifiedPhone?: string | null
}

export type TurnError =
  | { kind: 'not_found' | 'inactive' | 'rate_limited' }
  | { kind: 'server'; where: string; detail: unknown }

interface HistoryMessage {
  role: 'user' | 'assistant'
  content: string
  // What an assistant reply was based on (migration 027, carryover.ts).
  source_chunk_ids?: string[] | null
  tool_results?: unknown
}

interface ConversationRow {
  id: string
  title: string
  updated_at: string
}

export interface PreparedTurn {
  supabase: SupabaseClient
  anthropic: Anthropic
  botId: string
  bot: Bot
  conversationId: string
  systemPrompt: string
  claudeMessages: Anthropic.MessageParam[]
  leadContext: LeadContext
  retrieval: RetrievalResult
  // Sources of the last replies, shown again with the new search (carryover.ts).
  previous: PreviousContext
  // One clock for the prompt and the tools (date and opening hours, hours.ts).
  now: Date
  // The customer's message(s) of this turn as one user turn.
  userText: string
}

export interface TurnOutcome {
  content: string
  sources: string[]
  inputTokens: number
  outputTokens: number
  conversationId: string
}

type Prepared = { ok: true; turn: PreparedTurn } | { ok: false; error: TurnError }

const serverFailure = (where: string, detail: unknown): Prepared => ({ ok: false, error: { kind: 'server', where, detail } })

// Everything before the model call: bot, Q&A, rate limit, conversation,
// history, retrieval, prompt, storing the customer's message, the title.
// Unexpected exceptions propagate (public-chat logs them as 'unexpected').
export async function prepareTurn(
  supabase: SupabaseClient,
  anthropic: Anthropic,
  input: TurnInput,
): Promise<Prepared> {
  const { botId, target } = input
  const sessionId = target.sessionId
  const userText = input.userMessages.join('\n')

  const { data: bot, error: botError } = await supabase
    .from('bots')
    .select('*')
    .eq('id', botId)
    .is('deleted_at', null)
    .maybeSingle()

  if (botError || !bot) {
    return { ok: false, error: { kind: 'not_found' } }
  }

  if (bot.status !== 'active') {
    return { ok: false, error: { kind: 'inactive' } }
  }

  const { data: qaPairs, error: qaError } = await supabase
    .from('qa_pairs')
    .select('*')
    .eq('bot_id', botId)
    .is('deleted_at', null)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })

  if (qaError) {
    return serverFailure('qa_pairs', qaError)
  }

  const rateLimitSince = new Date(
    Date.now() - RATE_LIMIT_WINDOW_MINUTES * 60 * 1000,
  ).toISOString()

  const { count: recentMessageCount, error: rateLimitError } = await supabase
    .from('messages')
    .select('id, conversations!inner(session_id)', {
      count: 'exact',
      head: true,
    })
    .eq('conversations.session_id', sessionId)
    .eq('role', 'user')
    .gte('created_at', rateLimitSince)

  if (rateLimitError) {
    console.error('Rate limit check failed:', rateLimitError)
  } else if ((recentMessageCount ?? 0) >= RATE_LIMIT_MAX_MESSAGES) {
    return { ok: false, error: { kind: 'rate_limited' } }
  }

  // Started after the rate limit so throttled sessions don't spend embedding
  // calls; runs in parallel with the conversation queries and never rejects.
  const retrievalPromise = retrieveDocuments(supabase, botId, userText)

  // null in `existing` mode: the caller resolved the conversation, its title
  // is checked in the title update itself.
  let conversation: ConversationRow | null = null
  let conversationId: string
  if (target.kind === 'session') {
    const { data: existing, error: findError } = await supabase
      .from('conversations')
      .select('id, title, updated_at')
      .eq('bot_id', botId)
      .eq('session_id', sessionId)
      .is('deleted_at', null)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (findError) {
      return serverFailure('find conversation', findError)
    }

    if (existing) {
      conversation = existing as ConversationRow
    } else {
      const { data: newConv, error: createError } = await supabase
        .from('conversations')
        .insert({
          bot_id: botId,
          session_id: sessionId,
          user_id: null,
          title: NEW_CONVERSATION_TITLE,
        })
        .select('id, title, updated_at')
        .single()

      if (createError || !newConv) {
        return serverFailure('create conversation', createError ?? 'no row')
      }
      conversation = newConv as ConversationRow
    }

    if (!conversation) {
      return serverFailure('conversation', 'missing')
    }

    conversationId = conversation.id
  } else {
    conversationId = target.conversationId
  }

  // Which leads this conversation already has (prompt fact, rules 6d / 7f).
  const leadsPromise = bot.lead_capture_enabled || bot.appointment_capture_enabled
    ? conversationLeads(supabase, conversationId)
    : Promise.resolve([])

  const excluded = target.kind === 'existing' ? target.excludeMessageIds : []
  let historyQuery = supabase
    .from('messages')
    .select(HISTORY_COLUMNS)
    .eq('conversation_id', conversationId)
  if (excluded.length > 0) {
    historyQuery = historyQuery.not('id', 'in', `(${excluded.join(',')})`)
  }
  const { data: previousMessages, error: histError } = await historyQuery
    .order('created_at', { ascending: false })
    .limit(20)

  if (histError) {
    return serverFailure('history', histError)
  }

  const history: HistoryMessage[] = ((previousMessages ?? []) as HistoryMessage[])
    .slice()
    .reverse()

  const recent = recentContext(history)
  const [retrieval, leads, loadedChunks] = await Promise.all([
    retrievalPromise,
    leadsPromise,
    loadChunks(supabase, botId, recent.chunkIds),
  ])
  const previous: PreviousContext = {
    chunks: carriedChunks(recent.chunkIds, loadedChunks, retrieval.chunks),
    toolResults: recent.toolResults,
  }
  // One clock for the prompt and the tools (date and opening hours, _shared/hours.ts).
  const now = new Date()
  const systemPrompt = buildSystemPrompt(bot as Bot, (qaPairs ?? []) as QAPair[], retrieval, leads, now, input.channel, previous)

  if (input.storeUserMessages) {
    for (const content of input.userMessages) {
      const { error: userMsgError } = await supabase.from('messages').insert({
        conversation_id: conversationId,
        role: 'user',
        content,
      })

      if (userMsgError) {
        return serverFailure('user message', userMsgError)
      }
    }
  }

  if (history.length === 0) {
    const title = userText.slice(0, 60)
    if (conversation) {
      if (conversation.title === NEW_CONVERSATION_TITLE) {
        await supabase
          .from('conversations')
          .update({ title })
          .eq('id', conversationId)
      }
    } else {
      await supabase
        .from('conversations')
        .update({ title })
        .eq('id', conversationId)
        .eq('title', NEW_CONVERSATION_TITLE)
    }
  }

  const claudeMessages: Anthropic.MessageParam[] = [
    ...history.map((m) => ({
      role: m.role,
      content: m.content,
    })),
    { role: 'user' as const, content: userText },
  ]

  // What the request tools may use (_shared/leads.ts): only the customer's
  // own messages, and the bot's last message must be the confirmation summary.
  const lastMessage = history.at(-1)
  const leadContext: LeadContext = {
    userMessages: [
      ...history.filter((m) => m.role === 'user').map((m) => m.content),
      ...input.userMessages,
    ],
    currentMessage: userText,
    previousAssistant: lastMessage?.role === 'assistant' ? lastMessage.content : null,
    // Only on WhatsApp, so the web context stays exactly as before.
    ...(input.verifiedPhone ? { verifiedPhone: input.verifiedPhone } : {}),
  }

  return {
    ok: true,
    turn: {
      supabase,
      anthropic,
      botId,
      bot: bot as Bot,
      conversationId,
      systemPrompt,
      claudeMessages,
      leadContext,
      retrieval,
      previous,
      now,
      userText,
    },
  }
}

// The model call and what follows it: reply (streamed through onText unless
// guarded; the final `send` text too), assistant message, updated_at,
// unanswered question. Unexpected exceptions (including from onText)
// propagate; public-chat logs them as 'stream'.
export async function runPreparedTurn(
  turn: PreparedTurn,
  onText: (text: string) => void,
): Promise<{ ok: true; outcome: TurnOutcome } | { ok: false; error: TurnError }> {
  const { supabase, anthropic, bot, botId, conversationId, systemPrompt, claudeMessages, leadContext, retrieval, previous, now, userText } =
    turn

  // Contact request with lead capture off, or appointment talk: the
  // reply is buffered and checked before it is sent (_shared/leads.ts).
  const plan = planReply(bot, userText, leadContext.previousAssistant)
  const tools = botTools(bot)
  const runTool = toolRunner(supabase, bot, botId, conversationId, leadContext, now, parseBusinessHours(bot.business_hours))
  const guarded = plan.guard !== null
  const reply = plan.guard
    ? await guardedReply(anthropic, systemPrompt, claudeMessages, bot, userText, plan.guard, tools, runTool)
    : await streamReply(anthropic, systemPrompt, claudeMessages, tools, onText, runTool)
  // Buffered text, the fixed redirect sentence, or on a refusal only
  // the redirect.
  const { send, content } = finishReply(bot, plan, reply, !guarded)
  if (send) onText(send)
  const assistantContent = content
  const sources = reply.refused
    ? []
    : sourcesForAnswer([...retrieval.chunks, ...previous.chunks], assistantContent, bot.no_match_message)
  const sourceChunkIds = chunkIdsToStore(retrieval.chunks, assistantContent, bot.no_match_message, reply.refused)
  const toolResults: StoredToolResult[] | null = toolResultsToStore(reply.toolCalls)
  const inputTokens = reply.inputTokens
  const outputTokens = reply.outputTokens

  if (!assistantContent) {
    return { ok: false, error: { kind: 'server', where: 'reply', detail: 'empty reply' } }
  }

  const { error: insertError } = await supabase.from('messages').insert({
    conversation_id: conversationId,
    role: 'assistant',
    content: assistantContent,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    sources: sources.length > 0 ? sources : null,
    source_chunk_ids: sourceChunkIds,
    tool_results: toolResults,
  })

  if (insertError) {
    return { ok: false, error: { kind: 'server', where: 'assistant message', detail: insertError } }
  }

  await supabase
    .from('conversations')
    .update({ updated_at: new Date().toISOString() })
    .eq('id', conversationId)

  // Question text only, masked; never blocks the reply on failure.
  if (isNoMatchAnswer(assistantContent, bot.no_match_message)) {
    await recordUnanswered(supabase, botId, userText, retrieval.queryEmbedding)
  }

  return { ok: true, outcome: { content: assistantContent, sources, inputTokens, outputTokens, conversationId } }
}
