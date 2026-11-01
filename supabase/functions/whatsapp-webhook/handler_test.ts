import { assert, assertEquals, assertFalse } from 'jsr:@std/assert@1'
import { CUSTOMER_ERROR_MESSAGE } from '../_shared/errors.ts'
import { GraphError } from '../_shared/whatsappGraph.ts'
import { NON_TEXT_REPLY } from '../_shared/whatsapp.ts'
import type { TurnInput } from '../_shared/turn.ts'
import {
  type Channel,
  handleRequest,
  INACTIVE_REPLY,
  type PendingRow,
  RATE_LIMITED_REPLY,
  type TurnResult,
  type WebhookDeps,
} from './handler.ts'

const APP_SECRET = 'app-secret'
const VERIFY_TOKEN = 'verify-token'
const SESSION_SECRET = 'session-secret'
const NOW = new Date('2026-11-01T10:00:00Z')
const PNID = 'PNID1'
const FROM_A = '905321234567'
const FROM_B = '905559876543'

const enc = new TextEncoder()
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
async function sign(body: string, secret = APP_SECRET): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return `sha256=${hex(await crypto.subtle.sign('HMAC', key, enc.encode(body)))}`
}

async function post(body: string, signature?: string | null): Promise<Request> {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  const sig = signature === undefined ? await sign(body) : signature
  if (sig !== null) headers.set('X-Hub-Signature-256', sig)
  return new Request('https://example.test/whatsapp-webhook', { method: 'POST', body, headers })
}

const secondsAgo = (s: number) => String(Math.floor(NOW.getTime() / 1000) - s)

function text(id: string, from: string, body: string, ageSec = 60) {
  return { id, from, timestamp: secondsAgo(ageSec), type: 'text', text: { body } }
}
function media(id: string, from: string, type: string, ageSec = 60) {
  return { id, from, timestamp: secondsAgo(ageSec), type, [type]: { id: 'MEDIA' } }
}

function payload(messages: unknown[], phoneNumberId = PNID): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA',
      changes: [{
        field: 'messages',
        value: { messaging_product: 'whatsapp', metadata: { phone_number_id: phoneNumberId }, messages },
      }],
    }],
  })
}

interface InboundRow {
  wamid: string
  channelId: string
  type: string
  sentAt: Date
  status: 'pending' | 'replied' | 'ignored' | 'failed'
  conversationId: string | null
  messageId: string | null
}

interface Sent {
  phoneNumberId: string
  to: string
  text: string
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

// Fake deps with an in-memory DB that behaves like migration 026's RPCs.
function harness() {
  const channels: Channel[] = [{ id: 'ch-1', botId: 'bot-1', phoneNumberId: PNID }]
  const inbound = new Map<string, InboundRow>()
  const messages = new Map<string, { conversationId: string; text: string }>()
  const conversations = new Map<string, string>() // botId:sessionId → id
  const locks = new Set<string>()
  const sends: Sent[] = []
  const typing: string[] = []
  const turns: TurnInput[] = []
  const counted: string[] = []
  const tasks: Promise<unknown>[] = []
  const dbCalls: string[] = []
  let seq = 0
  const id = (p: string) => `${p}-${++seq}`

  const h = {
    inbound,
    sends,
    typing,
    turns,
    counted,
    tasks,
    dbCalls,
    sendImpl: (_s: Sent): Promise<void> => Promise.resolve(),
    typingImpl: (_wamid: string): Promise<void> => Promise.resolve(),
    turnImpl: (_input: TurnInput): Promise<TurnResult> => Promise.resolve({ ok: true, content: 'Merhaba!' }),
    deps: undefined as unknown as WebhookDeps,
    statuses: () => [...inbound.values()].map((r) => [r.wamid, r.status] as const),
    settle: async () => {
      // tasks can grow while awaiting
      for (let i = 0; i < tasks.length; i++) await tasks[i]
    },
  }

  h.deps = {
    appSecret: APP_SECRET,
    verifyToken: VERIFY_TOKEN,
    sessionSecret: SESSION_SECRET,
    now: () => NOW,
    waitUntil: (p) => { tasks.push(p) },
    db: {
      findChannel: (phoneNumberId) => {
        dbCalls.push('findChannel')
        return Promise.resolve(channels.find((c) => c.phoneNumberId === phoneNumberId) ?? null)
      },
      recordInbound: (wamid, channelId, type, sentAt) => {
        dbCalls.push('recordInbound')
        // atomic like ON CONFLICT DO NOTHING
        if ([...inbound.values()].some((r) => r.wamid === wamid)) return Promise.resolve(null)
        const rid = id('in')
        inbound.set(rid, { wamid, channelId, type, sentAt, status: 'pending', conversationId: null, messageId: null })
        return Promise.resolve(rid)
      },
      setInbound: (ids, patch) => {
        dbCalls.push('setInbound')
        for (const rid of ids) {
          const row = inbound.get(rid)
          if (!row) throw new Error('unknown inbound')
          if (patch.status) row.status = patch.status
          if (patch.conversation_id) row.conversationId = patch.conversation_id
          if (patch.message_id) row.messageId = patch.message_id
        }
        return Promise.resolve()
      },
      countType: (_channelId, type) => {
        dbCalls.push('countType')
        counted.push(type)
        return Promise.resolve()
      },
      conversation: (botId, sessionId) => {
        dbCalls.push('conversation')
        const key = `${botId}:${sessionId}`
        if (!conversations.has(key)) conversations.set(key, id('conv'))
        return Promise.resolve(conversations.get(key)!)
      },
      insertUserMessage: (conversationId, t) => {
        dbCalls.push('insertUserMessage')
        const mid = id('msg')
        messages.set(mid, { conversationId, text: t })
        return Promise.resolve(mid)
      },
      acquireTurn: (conversationId) => {
        dbCalls.push('acquireTurn')
        if (locks.has(conversationId)) return Promise.resolve(false)
        locks.add(conversationId)
        return Promise.resolve(true)
      },
      releaseTurn: (conversationId) => {
        dbCalls.push('releaseTurn')
        const pending = [...inbound.values()].some((r) => r.conversationId === conversationId && r.status === 'pending')
        if (pending) return Promise.resolve(false)
        locks.delete(conversationId)
        return Promise.resolve(true)
      },
      pending: (conversationId) => {
        dbCalls.push('pending')
        const rows: PendingRow[] = []
        for (const [rid, r] of inbound) {
          if (r.conversationId !== conversationId || r.status !== 'pending' || !r.messageId) continue
          rows.push({ inboundId: rid, wamid: r.wamid, messageId: r.messageId, text: messages.get(r.messageId)!.text, sentAt: r.sentAt })
        }
        rows.sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime())
        return Promise.resolve(rows)
      },
    },
    graph: (phoneNumberId) => ({
      sendText: (to, t) => {
        const s = { phoneNumberId, to, text: t }
        sends.push(s)
        return h.sendImpl(s)
      },
      markReadTyping: (wamid) => {
        typing.push(wamid)
        return h.typingImpl(wamid)
      },
    }),
    turn: (input) => {
      turns.push(input)
      return h.turnImpl(input)
    },
  }
  return h
}

// Every test runs with console.error captured, so the output stays clean and
// tests can check what was logged.
async function withErrors(fn: (errors: unknown[][]) => Promise<void>): Promise<void> {
  const original = console.error
  const errors: unknown[][] = []
  console.error = (...args: unknown[]) => { errors.push(args) }
  try {
    await fn(errors)
  } finally {
    console.error = original
  }
}

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return
    await new Promise((r) => setTimeout(r, 0))
  }
  throw new Error('condition not reached')
}

Deno.test('GET verify ok / wrong token 403', async () => {
  const h = harness()
  const ok = await handleRequest(
    new Request(`https://example.test/?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=12345`),
    h.deps,
  )
  assertEquals(ok.status, 200)
  assertEquals(await ok.text(), '12345')
  assert(ok.headers.get('Content-Type')?.startsWith('text/plain'))

  const bad = await handleRequest(
    new Request('https://example.test/?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345'),
    h.deps,
  )
  assertEquals(bad.status, 403)
  await bad.body?.cancel()
})

Deno.test('rejects bad signature with 401 and no db calls', async () => {
  await withErrors(async (errors) => {
    const h = harness()
    const body = payload([text('wamid.1', FROM_A, 'Merhaba')])
    for (const sig of [null, 'sha256=deadbeef', await sign(body, 'other-secret')]) {
      const res = await handleRequest(await post(body, sig), h.deps)
      assertEquals(res.status, 401)
      await res.body?.cancel()
    }
    assertEquals(h.dbCalls, [])
    assertEquals(h.tasks.length, 0)
    assertEquals(errors.length, 0)
  })
})

Deno.test('400 on invalid json with valid signature', async () => {
  const h = harness()
  const res = await handleRequest(await post('{not json'), h.deps)
  assertEquals(res.status, 400)
  await res.body?.cancel()
  assertEquals(h.dbCalls, [])
})

Deno.test('duplicate wamid produces one reply', async () => {
  await withErrors(async () => {
    const h = harness()
    const body = payload([text('wamid.1', FROM_A, 'Merhaba')])
    const r1 = await handleRequest(await post(body), h.deps)
    const r2 = await handleRequest(await post(body), h.deps)
    assertEquals(r1.status, 200)
    assertEquals(await r1.json(), { ok: true })
    assertEquals(r2.status, 200)
    await r2.body?.cancel()
    await h.settle()
    assertEquals(h.turns.length, 1)
    assertEquals(h.sends.length, 1)
    assertEquals(h.sends[0], { phoneNumberId: PNID, to: FROM_A, text: 'Merhaba!' })
    assertEquals(h.statuses(), [['wamid.1', 'replied']])
  })
})

Deno.test('concurrent duplicate', async () => {
  await withErrors(async () => {
    const h = harness()
    const body = payload([text('wamid.1', FROM_A, 'Merhaba')])
    const [r1, r2] = await Promise.all([handleRequest(await post(body), h.deps), handleRequest(await post(body), h.deps)])
    assertEquals([r1.status, r2.status], [200, 200])
    await r1.body?.cancel()
    await r2.body?.cancel()
    await h.settle()
    assertEquals(h.turns.length, 1)
    assertEquals(h.sends.length, 1)
  })
})

Deno.test('handles multiple messages in one payload', async () => {
  await withErrors(async () => {
    const h = harness()
    const body = payload([
      text('wamid.1', FROM_A, 'Merhaba', 120),
      text('wamid.2', FROM_A, 'Saat kaçta açıksınız?', 60),
    ])
    const res = await handleRequest(await post(body), h.deps)
    assertEquals(res.status, 200)
    await res.body?.cancel()
    await h.settle()
    assertEquals(h.turns.length, 1)
    assertEquals(h.turns[0].userMessages, ['Merhaba', 'Saat kaçta açıksınız?'])
    assertEquals(h.turns[0].storeUserMessages, false)
    const target = h.turns[0].target
    assert(target.kind === 'existing')
    assertEquals(target.excludeMessageIds.length, 2)
    assertEquals(h.sends.length, 1)
    assertEquals(h.statuses(), [['wamid.1', 'replied'], ['wamid.2', 'replied']])

    // two different customers → two separate turns
    const h2 = harness()
    h2.turnImpl = (input) => Promise.resolve({ ok: true, content: `cevap: ${input.userMessages.join('|')}` })
    const body2 = payload([text('wamid.a', FROM_A, 'A soruyor'), text('wamid.b', FROM_B, 'B soruyor')])
    const res2 = await handleRequest(await post(body2), h2.deps)
    await res2.body?.cancel()
    await h2.settle()
    assertEquals(h2.turns.length, 2)
    const byTo = Object.fromEntries(h2.sends.map((s) => [s.to, s.text]))
    assertEquals(byTo, { [FROM_A]: 'cevap: A soruyor', [FROM_B]: 'cevap: B soruyor' })
    const t0 = h2.turns[0].target
    const t1 = h2.turns[1].target
    assert(t0.kind === 'existing' && t1.kind === 'existing')
    assert(t0.conversationId !== t1.conversationId)
    assert(t0.sessionId !== t1.sessionId)
  })
})

Deno.test('queued while turn running', async () => {
  await withErrors(async () => {
    const h = harness()
    const gate = deferred<void>()
    h.turnImpl = async (input) => {
      const n = h.turns.length
      if (n === 1) await gate.promise
      return { ok: true, content: `cevap ${n}: ${input.userMessages.join('|')}` }
    }
    const r1 = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'birinci', 120)])), h.deps)
    await r1.body?.cancel()
    await until(() => h.turns.length === 1)

    const r2 = await handleRequest(await post(payload([text('wamid.2', FROM_A, 'ikinci', 60)])), h.deps)
    await r2.body?.cancel()
    await h.tasks[1] // second request: lock held → exits without a turn
    assertEquals(h.turns.length, 1)
    assertEquals(h.sends.length, 0)

    gate.resolve()
    await h.settle()
    assertEquals(h.turns.length, 2)
    assertEquals(h.turns[1].userMessages, ['ikinci'])
    assertEquals(h.sends.map((s) => s.text), ['cevap 1: birinci', 'cevap 2: ikinci'])
    assertEquals(h.statuses(), [['wamid.1', 'replied'], ['wamid.2', 'replied']])
  })
})

Deno.test('ignores messages older than 24h', async () => {
  await withErrors(async () => {
    const h = harness()
    const old = 25 * 3600
    const body = payload([text('wamid.1', FROM_A, 'eski', old), media('wamid.2', FROM_A, 'image', old)])
    const res = await handleRequest(await post(body), h.deps)
    assertEquals(res.status, 200)
    await res.body?.cancel()
    await h.settle()
    assertEquals(h.turns.length, 0)
    assertEquals(h.sends.length, 0)
    assertEquals(h.statuses(), [['wamid.1', 'ignored'], ['wamid.2', 'ignored']])
  })
})

Deno.test('ignores a text message with an empty body', async () => {
  await withErrors(async () => {
    const h = harness()
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, '   ')])), h.deps)
    await res.body?.cancel()
    await h.settle()
    assertEquals(h.turns.length, 0)
    assertEquals(h.sends.length, 0)
    assertEquals(h.statuses(), [['wamid.1', 'ignored']])
  })
})

Deno.test('non-text gets fixed reply without model', async () => {
  await withErrors(async () => {
    const h = harness()
    const types = ['image', 'audio', 'location', 'sticker']
    const body = payload(types.map((t, i) => media(`wamid.${i}`, FROM_A, t)))
    const res = await handleRequest(await post(body), h.deps)
    assertEquals(res.status, 200)
    await res.body?.cancel()
    await h.settle()
    assertEquals(h.turns.length, 0)
    assertEquals(h.counted, types)
    assertEquals(h.sends.length, 4)
    assert(h.sends.every((s) => s.text === NON_TEXT_REPLY && s.to === FROM_A))
    assertFalse(h.dbCalls.includes('insertUserMessage'))
    assertFalse(h.dbCalls.includes('conversation'))
    assert(h.statuses().every(([, s]) => s === 'replied'))
  })
})

Deno.test('reaction ignored silently', async () => {
  await withErrors(async () => {
    const h = harness()
    const reaction = { id: 'wamid.r', from: FROM_A, timestamp: secondsAgo(10), type: 'reaction', reaction: { emoji: '👍', message_id: 'x' } }
    const res = await handleRequest(await post(payload([reaction])), h.deps)
    assertEquals(res.status, 200)
    await res.body?.cancel()
    await h.settle()
    assertEquals(h.turns.length, 0)
    assertEquals(h.sends.length, 0)
    assertEquals(h.counted, [])
    assertEquals(h.statuses(), [['wamid.r', 'ignored']])
  })
})

Deno.test('statuses only payload → 200, nothing', async () => {
  const h = harness()
  const body = JSON.stringify({
    entry: [{ changes: [{ value: { metadata: { phone_number_id: PNID }, statuses: [{ id: 'wamid.x', status: 'delivered' }] } }] }],
  })
  const res = await handleRequest(await post(body), h.deps)
  assertEquals(res.status, 200)
  await res.body?.cancel()
  assertEquals(h.dbCalls, [])
  assertEquals(h.tasks.length, 0)
})

Deno.test('unknown phone_number_id → 200, nothing', async () => {
  await withErrors(async (errors) => {
    const h = harness()
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')], 'OTHER')), h.deps)
    assertEquals(res.status, 200)
    await res.body?.cancel()
    assertEquals(h.dbCalls, ['findChannel'])
    assertEquals(h.tasks.length, 0)
    assertFalse(JSON.stringify(errors).includes('OTHER'))
  })
})

Deno.test('turn server error sends CUSTOMER_ERROR_MESSAGE and marks failed', async () => {
  await withErrors(async (errors) => {
    const h = harness()
    h.turnImpl = () => Promise.resolve({ ok: false, error: { kind: 'server', where: 'assistant message', detail: 'boom' } })
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')])), h.deps)
    await res.body?.cancel()
    await h.settle()
    assertEquals(h.sends.map((s) => s.text), [CUSTOMER_ERROR_MESSAGE])
    assertEquals(h.statuses(), [['wamid.1', 'failed']])
    assert(errors.some((e) => e[0] === 'whatsapp-webhook assistant message:' && e[1] === 'boom'))
  })
})

Deno.test('turn throws → same', async () => {
  await withErrors(async (errors) => {
    const h = harness()
    h.turnImpl = () => Promise.reject(new Error('kaboom'))
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')])), h.deps)
    await res.body?.cancel()
    await h.settle()
    assertEquals(h.sends.map((s) => s.text), [CUSTOMER_ERROR_MESSAGE])
    assertEquals(h.statuses(), [['wamid.1', 'failed']])
    assert(errors.length > 0)
  })
})

Deno.test('send failure only logs', async () => {
  await withErrors(async (errors) => {
    const h = harness()
    const body = 'Gizli müşteri metni'
    h.turnImpl = () => Promise.resolve({ ok: true, content: 'Cevap metni burada' })
    h.sendImpl = () => Promise.reject(new GraphError(400, 131047))
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, body)])), h.deps)
    assertEquals(res.status, 200)
    await res.body?.cancel()
    await h.settle() // no rejection escapes
    assertEquals(h.sends.length, 1) // no retry
    assertEquals(h.statuses(), [['wamid.1', 'failed']])
    const sendLog = errors.find((e) => e[0] === 'whatsapp-webhook send:')
    assert(sendLog)
    assertEquals(sendLog.slice(1), [400, 131047, 'wamid.1'])
    const logged = JSON.stringify(errors.map((e) => e.map(String)))
    assertFalse(logged.includes(FROM_A))
    assertFalse(logged.includes('5321234567'))
    assertFalse(logged.includes(body))
    assertFalse(logged.includes('Cevap metni'))
  })
})

Deno.test('typing indicator failure is swallowed', async () => {
  await withErrors(async (errors) => {
    const h = harness()
    h.typingImpl = () => Promise.reject(new GraphError(0, null))
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')])), h.deps)
    await res.body?.cancel()
    await h.settle()
    assertEquals(h.typing, ['wamid.1'])
    assertEquals(h.sends.length, 1)
    assert(errors.length === 1)
    assertFalse(JSON.stringify(errors.map((e) => e.map(String))).includes(FROM_A))
  })
})

Deno.test('inactive bot sends fixed sentence', async () => {
  await withErrors(async () => {
    const h = harness()
    h.turnImpl = () => Promise.resolve({ ok: false, error: { kind: 'inactive' } })
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')])), h.deps)
    await res.body?.cancel()
    await h.settle()
    assertEquals(INACTIVE_REPLY, 'Bu bot şu anda erişime kapalı')
    assertEquals(h.sends.map((s) => s.text), [INACTIVE_REPLY])
  })
})

Deno.test('rate limited sends fixed sentence', async () => {
  await withErrors(async () => {
    const h = harness()
    h.turnImpl = () => Promise.resolve({ ok: false, error: { kind: 'rate_limited' } })
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')])), h.deps)
    await res.body?.cancel()
    await h.settle()
    assertEquals(RATE_LIMITED_REPLY, 'Çok fazla mesaj gönderdin, biraz bekle')
    assertEquals(h.sends.map((s) => s.text), [RATE_LIMITED_REPLY])
  })
})

Deno.test('bot not found sends nothing', async () => {
  await withErrors(async (errors) => {
    const h = harness()
    h.turnImpl = () => Promise.resolve({ ok: false, error: { kind: 'not_found' } })
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')])), h.deps)
    await res.body?.cancel()
    await h.settle()
    assertEquals(h.sends.length, 0)
    assertEquals(h.statuses(), [['wamid.1', 'failed']])
    assert(errors.length === 1)
  })
})

Deno.test('long reply split', async () => {
  await withErrors(async () => {
    const h = harness()
    const content = 'a'.repeat(9000)
    h.turnImpl = () => Promise.resolve({ ok: true, content })
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')])), h.deps)
    await res.body?.cancel()
    await h.settle()
    assertEquals(h.sends.length, 3)
    assertEquals(h.sends.map((s) => s.text).join(''), content)
    assertEquals(h.sends.map((s) => s.text.length), [4096, 4096, 808])
  })
})

Deno.test('blank reply is not sent', async () => {
  await withErrors(async () => {
    const h = harness()
    h.turnImpl = () => Promise.resolve({ ok: true, content: '  \n\n ' })
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')])), h.deps)
    await res.body?.cancel()
    await h.settle()
    assert(h.sends.every((s) => s.text.trim() !== ''))
    assertEquals(h.sends.map((s) => s.text), [CUSTOMER_ERROR_MESSAGE])
    assertEquals(h.statuses(), [['wamid.1', 'failed']])
  })
})

Deno.test('markdown is converted for WhatsApp', async () => {
  await withErrors(async () => {
    const h = harness()
    h.turnImpl = () => Promise.resolve({ ok: true, content: '**Açık** saatler' })
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')])), h.deps)
    await res.body?.cancel()
    await h.settle()
    assertEquals(h.sends.map((s) => s.text), ['*Açık* saatler'])
  })
})

Deno.test('returns 200 before turn finishes', async () => {
  await withErrors(async () => {
    const h = harness()
    h.turnImpl = () => new Promise<TurnResult>(() => {})
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')])), h.deps)
    assertEquals(res.status, 200)
    await res.body?.cancel()
    assertEquals(h.tasks.length, 1)
    // the inbound row is already pending with its conversation and message
    const row = [...h.inbound.values()][0]
    assertEquals(row.status, 'pending')
    assert(row.conversationId && row.messageId)
  })
})

Deno.test('passes channel and verified phone', async () => {
  await withErrors(async () => {
    const h = harness()
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')])), h.deps)
    await res.body?.cancel()
    await h.settle()
    assertEquals(h.turns.length, 1)
    const input = h.turns[0]
    assertEquals(input.botId, 'bot-1')
    assertEquals(input.channel, { kind: 'whatsapp', phoneLast2: '67' })
    assertEquals(input.verifiedPhone, '+905321234567')
    assert(input.target.kind === 'existing')
    assert(input.target.sessionId.startsWith('wa:'))
    assertFalse(input.target.sessionId.includes(FROM_A))
  })
})

Deno.test('db failure after dedup → fixed error sentence, failed, 200', async () => {
  await withErrors(async (errors) => {
    const h = harness()
    h.deps.db.insertUserMessage = () => Promise.reject({ code: '23514', message: 'check violation', details: 'Failing row contains (Gizli metin)' })
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Gizli metin')])), h.deps)
    assertEquals(res.status, 200)
    await res.body?.cancel()
    await h.settle()
    assertEquals(h.turns.length, 0)
    assertEquals(h.sends.map((s) => s.text), [CUSTOMER_ERROR_MESSAGE])
    assertEquals(h.statuses(), [['wamid.1', 'failed']])
    assertFalse(JSON.stringify(errors.map((e) => e.map(String))).includes('Gizli metin'))
  })
})

Deno.test('db failure before dedup → 500 so Meta retries', async () => {
  await withErrors(async () => {
    const h = harness()
    h.deps.db.recordInbound = () => Promise.reject(new Error('connection refused'))
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')])), h.deps)
    assertEquals(res.status, 500)
    await res.body?.cancel()
    assertEquals(h.tasks.length, 0)
  })
})

Deno.test('drain stops after the turn limit', async () => {
  await withErrors(async (errors) => {
    const h = harness()
    let released = 0
    h.deps.db.releaseTurn = () => { released++; return Promise.resolve(false) }
    const res = await handleRequest(await post(payload([text('wamid.1', FROM_A, 'Merhaba')])), h.deps)
    await res.body?.cancel()
    await h.settle()
    assertEquals(released, 5)
    assertEquals(h.turns.length, 1)
    assert(errors.some((e) => String(e[0]).includes('turn limit')))
  })
})
