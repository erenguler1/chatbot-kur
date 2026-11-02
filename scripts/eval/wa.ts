// WhatsApp webhook test helpers (multiturn.ts, whatsapp.ts). Signed POSTs in
// Meta's payload format to the webhook, temporary whatsapp_channels rows with
// a made-up phone_number_id (eval-*) pointing at test bots, and database reads
// through `supabase db query --linked` (customer rows are service_role only).
// The reply is stored before it is sent; Graph rejects the made-up sender id,
// so nothing reaches a phone and inbound rows end 'failed' (send), which is
// why the checks look at stored messages, not the inbound status.
import { env, SUPABASE_URL } from './env.ts'

const root = new URL('../../', import.meta.url).pathname

export async function sql(query: string): Promise<Record<string, unknown>[]> {
  for (let attempt = 1; ; attempt++) {
    // -o json: the output format must not depend on the user's CLI settings.
    const out = await new Deno.Command('supabase', { args: ['db', 'query', '--linked', '-o', 'json', query], cwd: root, stdout: 'piped', stderr: 'piped' }).output()
    const text = new TextDecoder().decode(out.stdout)
    const start = text.indexOf('{')
    if (out.success && start >= 0) {
      try {
        return (JSON.parse(text.slice(start)).rows ?? []) as Record<string, unknown>[]
      } catch { /* not JSON: retry below */ }
    }
    if (attempt >= 4) {
      throw new Error(`db query failed (exit ${out.code}): stdout ${JSON.stringify(text.slice(0, 200))} stderr ${JSON.stringify(new TextDecoder().decode(out.stderr).slice(0, 300))}`)
    }
    await new Promise((r) => setTimeout(r, 3000 * attempt))
  }
}

// Only our own ids go into SQL text; refuse anything else.
export const uuid = (s: string) => { if (!/^[0-9a-f-]{36}$/.test(s)) throw new Error(`not a uuid: ${s}`); return s }
const safeId = (s: string) => { if (!/^[\w.:-]+$/.test(s)) throw new Error(`unsafe id: ${s}`); return s }

const enc = new TextEncoder()
export async function signature(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body)))
  return `sha256=${[...mac].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

export function appSecret(): string {
  const s = Deno.env.get('WHATSAPP_APP_SECRET')
  if (!s) throw new Error('WHATSAPP_APP_SECRET missing (read -rs in your own terminal)')
  return s
}

export const WA_FN = Deno.env.get('WA_FN') ?? 'whatsapp-webhook'

// Made-up Turkish mobile number (new conversation per number).
export const fakeSender = () => `90555${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`
export const newWamid = () => `wamid.eval.${crypto.randomUUID()}`

export function textPayload(phoneNumberId: string, messages: Array<{ wamid: string; from: string; text: string }>): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: 'eval', changes: [{ field: 'messages', value: {
      messaging_product: 'whatsapp',
      metadata: { phone_number_id: phoneNumberId },
      messages: messages.map((m) => ({ id: m.wamid, from: m.from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: m.text } })),
    } }] }],
  })
}

// The anon key lets a copy deployed with JWT verification (*-test) through
// the gateway; the signature is still the handler's only check.
export async function post(body: string, sig: string | null): Promise<{ status: number; ms: number }> {
  const t0 = performance.now()
  const r = await fetch(`${SUPABASE_URL}/functions/v1/${WA_FN}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: env.ANON, Authorization: `Bearer ${env.ANON}`, ...(sig ? { 'X-Hub-Signature-256': sig } : {}) },
    body,
  })
  await r.body?.cancel()
  return { status: r.status, ms: Math.round(performance.now() - t0) }
}

// Temporary channel rows; `cleanupChannels` in a finally.
const created: string[] = []
export async function createChannel(botId: string): Promise<string> {
  const pnid = `eval-${crypto.randomUUID().slice(0, 8)}`
  await sql(`insert into whatsapp_channels (user_id, bot_id, phone_number_id, waba_id, display_phone_number) values ('${uuid(env.UID_A)}', '${uuid(botId)}', '${pnid}', 'eval', null)`)
  created.push(pnid)
  return pnid
}
export async function cleanupChannels(): Promise<void> {
  // Rows of an earlier run that crashed before its cleanup go too (eval-* is ours only).
  await sql(`delete from whatsapp_channels where phone_number_id like 'eval-%' and waba_id = 'eval'`)
  if (created.length > 0) await sql(`delete from whatsapp_channels where phone_number_id in (${created.map((i) => `'${safeId(i)}'`).join(',')})`)
  const left = await sql(`select count(*)::int as n from whatsapp_channels where phone_number_id like 'eval-%'`)
  console.log(`eval channel rows left: ${left[0]?.n}`)
}

export interface InboundState {
  status: string
  conversation_id: string | null
  reply: string | null
  sources: string[] | null
  input_tokens: number | null
  output_tokens: number | null
}

// The inbound row of a wamid and the first assistant reply after its message.
export async function inbound(wamid: string): Promise<InboundState | null> {
  const [row] = await sql(`select i.status, i.conversation_id, a.content as reply, a.sources, a.input_tokens, a.output_tokens from whatsapp_inbound i
    left join messages u on u.id = i.message_id
    left join lateral (select content, sources, input_tokens, output_tokens from messages a where a.conversation_id = i.conversation_id and a.role = 'assistant' and a.created_at > u.created_at order by a.created_at limit 1) a on true
    where i.wamid = '${safeId(wamid)}'`)
  return (row as unknown as InboundState) ?? null
}

// Waits until the wamid's turn has a reply (or ended without one).
export async function waitReply(wamid: string, timeoutMs = 150_000): Promise<{ state: InboundState | null; ms: number }> {
  const t0 = performance.now()
  while (performance.now() - t0 < timeoutMs) {
    await new Promise((res) => setTimeout(res, 3000))
    const s = await inbound(wamid)
    if (s?.reply || (s && s.status !== 'pending')) return { state: s, ms: Math.round(performance.now() - t0) }
  }
  return { state: await inbound(wamid), ms: Math.round(performance.now() - t0) }
}
