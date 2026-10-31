import Anthropic from 'npm:@anthropic-ai/sdk'
import { createClient } from 'npm:@supabase/supabase-js'
import { CUSTOMER_ERROR_MESSAGE } from '../_shared/errors.ts'
import { prepareTurn, runPreparedTurn } from '../_shared/turn.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

interface PublicChatRequestBody {
  botId?: unknown
  sessionId?: unknown
  userMessage?: unknown
}

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

// Any server or model failure: the detail goes to the log, the customer gets
// the fixed sentence (never a raw database or API error).
function serverError(where: string, detail: unknown): Response {
  console.error(`public-chat ${where}:`, detail)
  return jsonResponse({ error: CUSTOMER_ERROR_MESSAGE }, 500)
}

function streamError(where: string, detail: unknown): Record<string, unknown> {
  console.error(`public-chat ${where}:`, detail)
  return { type: 'error', message: CUSTOMER_ERROR_MESSAGE }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    const anthropicKey = Deno.env.get('ANTHROPIC_API_KEY')

    if (!supabaseUrl || !serviceRoleKey || !anthropicKey) {
      return serverError('config', 'missing env')
    }

    let body: PublicChatRequestBody
    try {
      body = await req.json()
    } catch {
      return jsonResponse({ error: 'Geçersiz istek gövdesi' }, 400)
    }

    const { botId, sessionId, userMessage } = body

    if (
      typeof botId !== 'string' ||
      typeof sessionId !== 'string' ||
      typeof userMessage !== 'string'
    ) {
      return jsonResponse(
        { error: 'botId, sessionId ve userMessage gerekli' },
        400,
      )
    }

    if (sessionId.length < 8) {
      return jsonResponse({ error: 'Geçersiz session' }, 400)
    }

    const trimmedMessage = userMessage.trim()
    if (trimmedMessage.length === 0) {
      return jsonResponse({ error: 'Mesaj boş olamaz' }, 400)
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey)
    const anthropic = new Anthropic({ apiKey: anthropicKey })

    const prepared = await prepareTurn(supabase, anthropic, {
      botId,
      target: { kind: 'session', sessionId },
      userMessages: [trimmedMessage],
      storeUserMessages: true,
    })

    if (!prepared.ok) {
      const { error } = prepared
      switch (error.kind) {
        case 'not_found':
          return jsonResponse({ error: 'Bot bulunamadı' }, 404)
        case 'inactive':
          return jsonResponse({ error: 'Bu bot şu anda erişime kapalı' }, 403)
        case 'rate_limited':
          return jsonResponse(
            { error: 'Çok fazla mesaj gönderdin, biraz bekle' },
            429,
          )
        case 'server':
          return serverError(error.where, error.detail)
      }
    }

    const { turn } = prepared

    const encoder = new TextEncoder()
    const sseEvent = (payload: Record<string, unknown>): Uint8Array =>
      encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          const result = await runPreparedTurn(
            turn,
            (text) => controller.enqueue(sseEvent({ type: 'chunk', text })),
          )

          if (!result.ok) {
            // runPreparedTurn only fails with server errors ('reply', 'assistant message').
            const { error } = result
            controller.enqueue(sseEvent(error.kind === 'server' ? streamError(error.where, error.detail) : streamError('stream', error.kind)))
            return
          }

          const { inputTokens, outputTokens, sources } = result.outcome
          controller.enqueue(
            sseEvent({
              type: 'done',
              input_tokens: inputTokens,
              output_tokens: outputTokens,
              sources,
            }),
          )
        } catch (err) {
          controller.enqueue(sseEvent(streamError('stream', err)))
        } finally {
          controller.close()
        }
      },
    })

    return new Response(stream, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    })
  } catch (error) {
    return serverError('unexpected', error)
  }
})
