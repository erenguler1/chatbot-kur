import { normalizePhone } from './leads.ts'

// Graph API version used for every WhatsApp Cloud API call. Must be checked
// against Meta's Graph API changelog before deploy.
export const GRAPH_API_VERSION = 'v25.0'

export const NON_TEXT_REPLY = 'Şu an yalnızca yazılı mesajları anlayabiliyorum, sorunuzu yazar mısınız?'
export const MAX_WHATSAPP_TEXT = 4096
export const CONVERSATION_GAP_HOURS = 24

const encoder = new TextEncoder()

async function hmacSha256(secret: string, data: Uint8Array | string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const bytes = new Uint8Array(typeof data === 'string' ? encoder.encode(data) : data)
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes))
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export async function verifySignature(appSecret: string, rawBody: Uint8Array, header: string | null): Promise<boolean> {
  if (!header || !header.startsWith('sha256=')) return false
  const given = header.slice('sha256='.length).toLowerCase()
  const expected = toHex(await hmacSha256(appSecret, rawBody))
  return safeEqual(given, expected)
}

export function verifyChallenge(params: URLSearchParams, verifyToken: string): string | null {
  if (params.get('hub.mode') !== 'subscribe') return null
  const token = params.get('hub.verify_token')
  const challenge = params.get('hub.challenge')
  if (token === null || challenge === null) return null
  return safeEqual(token, verifyToken) ? challenge : null
}

export interface InboundMessage {
  wamid: string
  from: string
  sentAt: Date
  type: string
  text: string | null
}
export interface InboundBatch {
  phoneNumberId: string
  messages: InboundMessage[]
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function parseMessage(raw: unknown): InboundMessage | null {
  if (!isRecord(raw)) return null
  const { id, from, type, timestamp } = raw
  if (typeof id !== 'string' || typeof from !== 'string' || typeof type !== 'string') return null
  const seconds = typeof timestamp === 'string' && timestamp.trim() !== '' ? Number(timestamp) : timestamp
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null
  const sentAt = new Date(seconds * 1000)
  if (Number.isNaN(sentAt.getTime())) return null
  let text: string | null = null
  if (type === 'text') {
    const t = raw.text
    if (!isRecord(t) || typeof t.body !== 'string') return null
    text = t.body.trim() === '' ? '' : t.body
  }
  return { wamid: id, from, sentAt, type, text }
}

export function parseWebhook(body: unknown): InboundBatch[] {
  const out: InboundBatch[] = []
  if (!isRecord(body) || !Array.isArray(body.entry)) return out
  for (const entry of body.entry) {
    if (!isRecord(entry) || !Array.isArray(entry.changes)) continue
    for (const change of entry.changes) {
      if (!isRecord(change) || !isRecord(change.value)) continue
      const value = change.value
      const phoneNumberId = isRecord(value.metadata) ? value.metadata.phone_number_id : undefined
      if (typeof phoneNumberId !== 'string' || phoneNumberId === '') continue
      if (!Array.isArray(value.messages)) continue
      const messages: InboundMessage[] = []
      for (const raw of value.messages) {
        const m = parseMessage(raw)
        if (m) messages.push(m)
      }
      if (messages.length > 0) out.push({ phoneNumberId, messages })
    }
  }
  return out
}

export async function sessionKey(secret: string, phoneNumberId: string, waId: string): Promise<string> {
  const mac = await hmacSha256(secret, `${phoneNumberId}:${waId}`)
  let bin = ''
  for (const b of mac) bin += String.fromCharCode(b)
  const b64url = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `wa:${b64url}`
}

export function waIdToPhone(waId: string): string | null {
  return normalizePhone(`+${waId}`)
}

export function isExpired(sentAt: Date, now: Date): boolean {
  return now.getTime() - sentAt.getTime() > CONVERSATION_GAP_HOURS * 3600 * 1000
}

export function toWhatsAppText(markdown: string): string {
  return markdown
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)')
    .replace(/^(\s*)[*] /gm, '$1- ')
    .replace(/^#{1,6}[ \t]+(.+?)[ \t]*$/gm, '*$1*')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/__(.+?)__/g, '_$1_')
}

export function splitMessage(text: string, max: number = MAX_WHATSAPP_TEXT): string[] {
  if (text.length <= max) return [text]
  const parts: string[] = []
  let current = ''
  const flush = () => {
    if (current !== '') parts.push(current)
    current = ''
  }
  for (const paragraph of text.split('\n\n')) {
    if (paragraph.length > max) {
      flush()
      let i = 0
      while (i < paragraph.length) {
        let end = Math.min(i + max, paragraph.length)
        const last = paragraph.charCodeAt(end - 1)
        if (end < paragraph.length && last >= 0xd800 && last <= 0xdbff && end - 1 > i) end--
        parts.push(paragraph.slice(i, end))
        i = end
      }
      continue
    }
    if (paragraph.trim() === '') continue
    if (current === '') current = paragraph
    else if (current.length + 2 + paragraph.length <= max) current += `\n\n${paragraph}`
    else {
      flush()
      current = paragraph
    }
  }
  flush()
  return parts.filter((p) => p.trim() !== '')
}

export type MessageKind = 'text' | 'reaction' | 'non_text'

export function messageKind(type: string): MessageKind {
  if (type === 'text') return 'text'
  if (type === 'reaction') return 'reaction'
  return 'non_text'
}
