// WhatsApp Cloud API webhook (spec 6.3): signed POSTs from Meta, dedup by
// wamid, one ordered chat turn per conversation (lease lock, spec 6.2), the
// same turn as the web widget (_shared/turn.ts). Pure: everything with side
// effects comes in through WebhookDeps (index.ts wires the real ones).
//
// Logs never contain the sender's number (from / wa_id), message text or the
// request body; wamid, our own row ids, Graph status/code and `where` are fine.

import type { TurnError, TurnInput } from '../_shared/turn.ts'
import { CUSTOMER_ERROR_MESSAGE } from '../_shared/errors.ts'
import { GraphError } from '../_shared/whatsappGraph.ts'
import {
  type InboundMessage,
  isExpired,
  messageKind,
  NON_TEXT_REPLY,
  parseWebhook,
  sessionKey,
  splitMessage,
  toWhatsAppText,
  verifyChallenge,
  verifySignature,
  waIdToPhone,
} from '../_shared/whatsapp.ts'

// Lease of the per-conversation turn lock; below the function wall clock limit.
export const TURN_LOCK_TTL_SECONDS = 120
// Turns one drain loop may run before it gives up (messages keep arriving).
export const MAX_TURNS_PER_DRAIN = 5

// The web widget's 403 / 429 texts (public-chat), sent as fixed sentences.
export const INACTIVE_REPLY = 'Bu bot şu anda erişime kapalı'
export const RATE_LIMITED_REPLY = 'Çok fazla mesaj gönderdin, biraz bekle'

export interface Channel {
  id: string
  botId: string
  phoneNumberId: string
}

export type InboundStatus = 'pending' | 'replied' | 'ignored' | 'failed'

export interface PendingRow {
  inboundId: string
  wamid: string
  messageId: string
  text: string
  sentAt: Date
}

export interface GraphClient {
  sendText(to: string, text: string): Promise<void>
  markReadTyping(wamid: string): Promise<void>
}

export type TurnResult = { ok: true; content: string } | { ok: false; error: TurnError }

export interface WebhookDeps {
  appSecret: string
  verifyToken: string
  sessionSecret: string
  now(): Date
  waitUntil(p: Promise<unknown>): void
  db: {
    findChannel(phoneNumberId: string): Promise<Channel | null>
    // inbound row id; null = already seen (duplicate wamid)
    recordInbound(wamid: string, channelId: string, type: string, sentAt: Date): Promise<string | null>
    setInbound(ids: string[], patch: { status?: InboundStatus; conversation_id?: string; message_id?: string }): Promise<void>
    countType(channelId: string, type: string): Promise<void>
    conversation(botId: string, sessionId: string): Promise<string>
    // message id
    insertUserMessage(conversationId: string, text: string): Promise<string>
    acquireTurn(conversationId: string): Promise<boolean>
    // true = released (nothing pending); false = pending rows, lock extended
    releaseTurn(conversationId: string): Promise<boolean>
    // pending rows of the conversation, ordered by sent_at
    pending(conversationId: string): Promise<PendingRow[]>
  }
  // Graph client bound to the channel's phone_number_id (the sender of replies).
  graph(phoneNumberId: string): GraphClient
  // prepareTurn + runPreparedTurn; the reply is not streamed anywhere.
  turn(input: TurnInput): Promise<TurnResult>
}

interface ConversationWork {
  channel: Channel
  conversationId: string
  sessionId: string
  from: string
  lastWamid: string
}

interface FixedReply {
  channel: Channel
  to: string
  text: string
  inboundId: string
  wamid: string
  // row status once the sentence is sent ('failed' if sending fails)
  status: InboundStatus
}

function json(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

// Error detail without payloads: database errors can carry the failing row
// (message text) in `details`, so only code and message are kept.
export function safeDetail(detail: unknown): string {
  if (typeof detail === 'string') return detail
  if (detail instanceof GraphError) return `GraphError ${detail.status} ${detail.code ?? 'unknown'}`
  if (detail instanceof Error) return `${detail.name}: ${detail.message}`
  if (typeof detail === 'object' && detail !== null) {
    const { code, message } = detail as { code?: unknown; message?: unknown }
    if (typeof code === 'string' || typeof message === 'string') return `${code ?? ''} ${message ?? ''}`.trim()
  }
  return 'unknown error'
}

function logGraph(what: 'send' | 'typing', err: unknown, wamids: string[]): void {
  const status = err instanceof GraphError ? err.status : null
  const code = err instanceof GraphError ? err.code : null
  console.error(`whatsapp-webhook ${what}:`, status, code, wamids.join(','))
}

// Sends the parts in order; stops at the first failure (no retry).
async function sendParts(client: GraphClient, to: string, parts: string[], wamids: string[]): Promise<boolean> {
  for (const part of parts) {
    try {
      await client.sendText(to, part)
    } catch (err) {
      logGraph('send', err, wamids)
      return false
    }
  }
  return true
}

const nonBlank = (parts: string[]) => parts.filter((p) => p.trim() !== '')

export async function handleRequest(req: Request, deps: WebhookDeps): Promise<Response> {
  if (req.method === 'GET') {
    const challenge = verifyChallenge(new URL(req.url).searchParams, deps.verifyToken)
    if (challenge === null) return new Response('Forbidden', { status: 403 })
    return new Response(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } })
  }
  if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 })

  const raw = new Uint8Array(await req.arrayBuffer())
  if (!(await verifySignature(deps.appSecret, raw, req.headers.get('x-hub-signature-256')))) {
    return new Response('Unauthorized', { status: 401 })
  }

  let body: unknown
  try {
    body = JSON.parse(new TextDecoder().decode(raw))
  } catch {
    return json({ error: 'invalid json' }, 400)
  }

  const work = new Map<string, ConversationWork>()
  const fixed: FixedReply[] = []
  // A failure before the dedup row exists: Meta's retry is safe (rows already
  // recorded are skipped then), so the request answers 500.
  let retryable = false

  for (const batch of parseWebhook(body)) {
    let channel: Channel | null
    try {
      channel = await deps.db.findChannel(batch.phoneNumberId)
    } catch (err) {
      console.error('whatsapp-webhook channel:', safeDetail(err))
      retryable = true
      continue
    }
    if (!channel) {
      console.error('whatsapp-webhook: unknown phone_number_id, ignored')
      continue
    }

    for (const message of batch.messages) {
      let inboundId: string | null
      try {
        inboundId = await deps.db.recordInbound(message.wamid, channel.id, message.type, message.sentAt)
      } catch (err) {
        console.error('whatsapp-webhook record:', safeDetail(err), message.wamid)
        retryable = true
        continue
      }
      if (inboundId === null) continue

      try {
        await recordMessage(deps, channel, message, inboundId, work, fixed)
      } catch (err) {
        console.error('whatsapp-webhook inbound:', safeDetail(err), message.wamid)
        // The customer still gets the fixed sentence; the row ends as failed.
        if (!isExpired(message.sentAt, deps.now())) {
          fixed.push({ channel, to: message.from, text: CUSTOMER_ERROR_MESSAGE, inboundId, wamid: message.wamid, status: 'failed' })
        }
        try {
          await deps.db.setInbound([inboundId], { status: 'failed' })
        } catch (markErr) {
          console.error('whatsapp-webhook mark failed:', safeDetail(markErr), message.wamid)
        }
      }
    }
  }

  // Bound to the request so they are not cut off when the response returns.
  for (const reply of fixed) {
    deps.waitUntil(background('fixed reply', () => sendFixed(deps, reply)))
  }
  for (const w of work.values()) {
    deps.waitUntil(background('drain', () => runConversation(deps, w)))
  }

  return retryable ? json({ ok: false }, 500) : json({ ok: true }, 200)
}

async function background(where: string, task: () => Promise<void>): Promise<void> {
  try {
    await task()
  } catch (err) {
    console.error(`whatsapp-webhook ${where}:`, safeDetail(err))
  }
}

// Records one new inbound message. Text: stored and queued as pending for its
// conversation; non-text: counted and answered with the fixed sentence;
// reaction / expired / empty: ignored.
async function recordMessage(
  deps: WebhookDeps,
  channel: Channel,
  message: InboundMessage,
  inboundId: string,
  work: Map<string, ConversationWork>,
  fixed: FixedReply[],
): Promise<void> {
  const kind = messageKind(message.type)
  const expired = isExpired(message.sentAt, deps.now())

  if (kind === 'reaction') {
    await deps.db.setInbound([inboundId], { status: 'ignored' })
    return
  }

  if (kind === 'non_text') {
    try {
      await deps.db.countType(channel.id, message.type)
    } catch (err) {
      // Stats only; the customer is still answered.
      console.error('whatsapp-webhook count:', safeDetail(err), message.wamid)
    }
    if (expired) {
      await deps.db.setInbound([inboundId], { status: 'ignored' })
      return
    }
    fixed.push({ channel, to: message.from, text: NON_TEXT_REPLY, inboundId, wamid: message.wamid, status: 'replied' })
    return
  }

  const text = (message.text ?? '').trim()
  if (expired || text === '') {
    await deps.db.setInbound([inboundId], { status: 'ignored' })
    return
  }

  const sessionId = await sessionKey(deps.sessionSecret, channel.phoneNumberId, message.from)
  // whatsapp_conversation filters by bot_id, so this conversation belongs to
  // channel.botId: turn.ts's `existing` mode relies on that (it does not check).
  const conversationId = await deps.db.conversation(channel.botId, sessionId)
  const messageId = await deps.db.insertUserMessage(conversationId, text)
  await deps.db.setInbound([inboundId], { status: 'pending', conversation_id: conversationId, message_id: messageId })

  const existing = work.get(conversationId)
  if (existing) existing.lastWamid = message.wamid
  else work.set(conversationId, { channel, conversationId, sessionId, from: message.from, lastWamid: message.wamid })
}

async function sendFixed(deps: WebhookDeps, reply: FixedReply): Promise<void> {
  const sent = await sendParts(deps.graph(reply.channel.phoneNumberId), reply.to, [reply.text], [reply.wamid])
  await deps.db.setInbound([reply.inboundId], { status: sent ? reply.status : 'failed' })
}

async function runConversation(deps: WebhookDeps, w: ConversationWork): Promise<void> {
  const client = deps.graph(w.channel.phoneNumberId)
  // Read + typing on the latest message (marks the earlier ones read too).
  try {
    await client.markReadTyping(w.lastWamid)
  } catch (err) {
    logGraph('typing', err, [w.lastWamid])
  }
  await drain(deps, w, client)
}

// One turn at a time per conversation: the lock holder answers everything
// pending, including messages that arrive meanwhile (release says "continue").
async function drain(deps: WebhookDeps, w: ConversationWork, client: GraphClient): Promise<void> {
  if (!(await deps.db.acquireTurn(w.conversationId))) return // the holder will answer

  for (let i = 0; i < MAX_TURNS_PER_DRAIN; i++) {
    const rows = (await deps.db.pending(w.conversationId)).slice().sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime())
    const now = deps.now()
    const expired = rows.filter((r) => isExpired(r.sentAt, now))
    const live = rows.filter((r) => !isExpired(r.sentAt, now))
    if (expired.length > 0) await deps.db.setInbound(expired.map((r) => r.inboundId), { status: 'ignored' })
    if (live.length > 0) await answer(deps, w, client, live)
    if (await deps.db.releaseTurn(w.conversationId)) return
  }
  // The lock was extended by the last release; it expires by itself and the
  // remaining rows are answered with the customer's next message.
  console.error('whatsapp-webhook drain: turn limit reached', w.conversationId)
}

async function answer(deps: WebhookDeps, w: ConversationWork, client: GraphClient, rows: PendingRow[]): Promise<void> {
  const ids = rows.map((r) => r.inboundId)
  const wamids = rows.map((r) => r.wamid)

  let result: TurnResult
  try {
    result = await deps.turn({
      botId: w.channel.botId,
      // messageId values come from our own messages table (UUIDs); turn.ts
      // interpolates them into a PostgREST filter.
      target: { kind: 'existing', conversationId: w.conversationId, sessionId: w.sessionId, excludeMessageIds: rows.map((r) => r.messageId) },
      userMessages: rows.map((r) => r.text),
      storeUserMessages: false,
      channel: { kind: 'whatsapp', phoneLast2: w.from.slice(-2) },
      verifiedPhone: waIdToPhone(w.from),
    })
  } catch (err) {
    result = { ok: false, error: { kind: 'server', where: 'unexpected', detail: err } }
  }

  let parts: string[] = []
  let status: InboundStatus = 'replied'
  if (result.ok) {
    parts = nonBlank(splitMessage(toWhatsAppText(result.content)))
    if (parts.length === 0) result = { ok: false, error: { kind: 'server', where: 'reply', detail: 'blank reply' } }
  }
  if (!result.ok) {
    const { error } = result
    switch (error.kind) {
      case 'inactive':
        parts = [INACTIVE_REPLY]
        break
      case 'rate_limited':
        parts = [RATE_LIMITED_REPLY]
        break
      case 'not_found':
        console.error('whatsapp-webhook turn: bot not found', wamids.join(','))
        parts = []
        status = 'failed'
        break
      case 'server':
        console.error(`whatsapp-webhook ${error.where}:`, safeDetail(error.detail))
        parts = [CUSTOMER_ERROR_MESSAGE]
        status = 'failed'
        break
    }
  }

  const sent = await sendParts(client, w.from, parts, wamids)
  // Throws on failure: the drain stops instead of answering the same rows again.
  await deps.db.setInbound(ids, { status: sent ? status : 'failed' })
}
