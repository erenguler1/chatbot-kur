// WhatsApp webhook entry point. Deployed with --no-verify-jwt (Meta sends no
// Supabase JWT); the X-Hub-Signature-256 check in handler.ts is the only
// authentication. service_role client: the bot filter is the only isolation.
//
// supabase-js and Anthropic come from npm:, like _shared/turn.ts (AGENTS.md
// lesson 16: the client types must match the module that receives them).

import Anthropic from 'npm:@anthropic-ai/sdk'
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js'
import { prepareTurn, runPreparedTurn, type TurnInput } from '../_shared/turn.ts'
import { markReadTyping, sendText } from '../_shared/whatsappGraph.ts'
import { type Channel, handleRequest, type PendingRow, TURN_LOCK_TTL_SECONDS, type TurnResult, type WebhookDeps } from './handler.ts'

// Supabase Background Tasks: the instance keeps running until the promise
// given to EdgeRuntime.waitUntil settles (checked against the docs on
// 2026-11-01; the docs give no TypeScript declaration).
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void }

// Only code and message: PostgREST `details` can contain the failing row
// (for messages: the customer's text).
function dbError(where: string, error: { code?: string; message?: string }): Error {
  return new Error(`${where}: ${error.code ?? ''} ${error.message ?? ''}`.trim())
}

function realDb(supabase: SupabaseClient): WebhookDeps['db'] {
  const ttl = TURN_LOCK_TTL_SECONDS
  return {
    async findChannel(phoneNumberId) {
      const { data, error } = await supabase
        .from('whatsapp_channels')
        .select('id, bot_id, phone_number_id, bots!inner(deleted_at)')
        .eq('phone_number_id', phoneNumberId)
        .eq('status', 'active')
        .is('deleted_at', null)
        .is('bots.deleted_at', null)
        .maybeSingle()
      if (error) throw dbError('whatsapp_channels', error)
      if (!data) return null
      const row = data as { id: string; bot_id: string; phone_number_id: string }
      const channel: Channel = { id: row.id, botId: row.bot_id, phoneNumberId: row.phone_number_id }
      return channel
    },
    async recordInbound(wamid, channelId, type, sentAt) {
      const { data, error } = await supabase.rpc('whatsapp_record_inbound', {
        p_wamid: wamid,
        p_channel_id: channelId,
        p_message_type: type,
        p_sent_at: sentAt.toISOString(),
      })
      if (error) throw dbError('whatsapp_record_inbound', error)
      return typeof data === 'string' ? data : null
    },
    async setInbound(ids, patch) {
      if (ids.length === 0) return
      const { error } = await supabase.from('whatsapp_inbound').update(patch).in('id', ids)
      if (error) throw dbError('whatsapp_inbound update', error)
    },
    async countType(channelId, type) {
      const { error } = await supabase.rpc('whatsapp_count_type', { p_channel_id: channelId, p_message_type: type })
      if (error) throw dbError('whatsapp_count_type', error)
    },
    async conversation(botId, sessionId) {
      const { data, error } = await supabase.rpc('whatsapp_conversation', { p_bot_id: botId, p_session_id: sessionId })
      if (error) throw dbError('whatsapp_conversation', error)
      if (typeof data !== 'string') throw new Error('whatsapp_conversation: no id')
      return data
    },
    async insertUserMessage(conversationId, text) {
      const { data, error } = await supabase
        .from('messages')
        .insert({ conversation_id: conversationId, role: 'user', content: text })
        .select('id')
        .single()
      if (error) throw dbError('user message', error)
      return (data as { id: string }).id
    },
    async acquireTurn(conversationId) {
      const { data, error } = await supabase.rpc('whatsapp_acquire_turn', { p_conversation_id: conversationId, p_ttl_seconds: ttl })
      if (error) throw dbError('whatsapp_acquire_turn', error)
      return data === true
    },
    async releaseTurn(conversationId) {
      const { data, error } = await supabase.rpc('whatsapp_release_turn', { p_conversation_id: conversationId, p_ttl_seconds: ttl })
      if (error) throw dbError('whatsapp_release_turn', error)
      return data === true
    },
    async pending(conversationId) {
      const { data, error } = await supabase
        .from('whatsapp_inbound')
        .select('id, wamid, message_id, sent_at, messages!inner(content)')
        .eq('conversation_id', conversationId)
        .eq('status', 'pending')
        .order('sent_at', { ascending: true })
      if (error) throw dbError('whatsapp_inbound pending', error)
      type Row = { id: string; wamid: string; message_id: string; sent_at: string; messages: { content: string } | { content: string }[] }
      return ((data ?? []) as unknown as Row[]).map((r): PendingRow => {
        const message = Array.isArray(r.messages) ? r.messages[0] : r.messages
        return { inboundId: r.id, wamid: r.wamid, messageId: r.message_id, text: message?.content ?? '', sentAt: new Date(r.sent_at) }
      })
    },
  }
}

async function runTurn(supabase: SupabaseClient, anthropic: Anthropic, input: TurnInput): Promise<TurnResult> {
  const prepared = await prepareTurn(supabase, anthropic, input)
  if (!prepared.ok) return prepared
  // Nothing is streamed on WhatsApp. The stored content is what is sent: on a
  // refusal it is only the redirect sentence, while the onText stream would
  // also hold the partial text before it.
  const result = await runPreparedTurn(prepared.turn, () => {})
  if (!result.ok) return result
  return { ok: true, content: result.outcome.content }
}

Deno.serve(async (req: Request) => {
  try {
    const env = {
      supabaseUrl: Deno.env.get('SUPABASE_URL'),
      serviceRoleKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
      anthropicKey: Deno.env.get('ANTHROPIC_API_KEY'),
      appSecret: Deno.env.get('WHATSAPP_APP_SECRET'),
      verifyToken: Deno.env.get('WHATSAPP_VERIFY_TOKEN'),
      accessToken: Deno.env.get('WHATSAPP_ACCESS_TOKEN'),
      sessionSecret: Deno.env.get('WHATSAPP_SESSION_KEY'),
    }
    const missing = Object.entries(env).filter(([, v]) => !v).map(([k]) => k)
    if (missing.length > 0) {
      console.error('whatsapp-webhook config: missing env', missing.join(','))
      return new Response(JSON.stringify({ ok: false }), { status: 500, headers: { 'Content-Type': 'application/json' } })
    }
    const { supabaseUrl, serviceRoleKey, anthropicKey, appSecret, verifyToken, accessToken, sessionSecret } = env as {
      [K in keyof typeof env]: string
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey)
    const anthropic = new Anthropic({ apiKey: anthropicKey })

    const deps: WebhookDeps = {
      appSecret,
      verifyToken,
      sessionSecret,
      now: () => new Date(),
      waitUntil: (p) => EdgeRuntime.waitUntil(p),
      db: realDb(supabase),
      graph: (phoneNumberId) => ({
        sendText: (to, text) => sendText({ token: accessToken, phoneNumberId }, to, text),
        markReadTyping: (wamid) => markReadTyping({ token: accessToken, phoneNumberId }, wamid),
      }),
      turn: (input) => runTurn(supabase, anthropic, input),
    }

    return await handleRequest(req, deps)
  } catch (err) {
    // Never the body or the error object as is (could echo request data).
    console.error('whatsapp-webhook unexpected:', err instanceof Error ? err.name : 'unknown')
    return new Response(JSON.stringify({ ok: false }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
})
