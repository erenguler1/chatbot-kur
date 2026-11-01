// Contact requests (Tool Use v0.1): the bot collects name + phone or e-mail +
// a short note, shows a summary with the KVKK sentence, and calls
// `iletisim_talebi_olustur` once the customer confirms. The model is never
// trusted on its own: the server accepts the call only when
//   1. the name and contact appear in the customer's own messages (not in
//      documents or Q&A, so injected text can't plant a lead),
//   2. the bot's previous message showed that contact and the KVKK sentence,
//   3. the customer's current message is an explicit yes,
// and at most MAX_LEADS_PER_CONVERSATION per conversation (spam).
// Appointment requests (Tool Use v0.2, appointments.ts) go through the same
// checks (confirmedCustomer) and the same table and limit (saveLead).
// Retention (180 days; owner-deleted rows the same night) is a pg_cron job (022, 024).

import type Anthropic from 'npm:@anthropic-ai/sdk'
import type { SupabaseClient } from 'npm:@supabase/supabase-js'
import { type ReplyResult, streamReply } from './claude.ts'
import { formatStoredSlot } from './hours.ts'
import { fold } from './text.ts'

export const LEAD_TOOL_NAME = 'iletisim_talebi_olustur'
export const MAX_LEADS_PER_CONVERSATION = 3
export const MAX_NOTE_CHARS = 500
const MAX_NAME_CHARS = 100

export const LEAD_TOOL = {
  name: LEAD_TOOL_NAME,
  description:
    'Müşterinin iletişim talebini (geri arama, teklif, bilgi) işletmeye iletir. YALNIZCA müşteri, özetlenen bilgileri ve aydınlatma cümlesini gördükten sonra açıkça onay verdiyse çağır. Ad, telefon ve e-posta müşterinin kendi mesajlarında yazdığı şekliyle olmalı.',
  input_schema: {
    type: 'object' as const,
    properties: {
      name: { type: 'string', description: 'Müşterinin adı (müşterinin yazdığı şekliyle)' },
      phone: { type: 'string', description: 'Müşterinin telefon numarası (yoksa boş bırak)' },
      email: { type: 'string', description: 'Müşterinin e-posta adresi (yoksa boş bırak)' },
      note: { type: 'string', description: 'Müşterinin ne istediğine dair kısa not' },
    },
    required: ['name'],
  },
}

export function kvkkSentence(businessName: string): string {
  return `Bilgileriniz yalnızca ${businessName} tarafından sizinle iletişim için kullanılacak.`
}
// Matched in the bot's summary message; the business name part may vary.
const KVKK_CORE = 'sizinle iletisim icin kullanilacak'

// WhatsApp: the model writes this into a request tool's phone field to use the
// sender's number, which only the server knows (LeadContext.verifiedPhone).
export const WHATSAPP_PHONE_MARKER = 'WHATSAPP'

export { fold }

// Returns "+905321234567"-style numbers, or null. Turkish numbers (mobile,
// landline, 850) with or without 0 / +90; other countries only with "+".
export function normalizePhone(raw: string): string | null {
  const trimmed = raw.trim()
  if (!/^[+\d][\d\s().-]*$/.test(trimmed)) return null
  const digits = trimmed.replace(/\D/g, '')
  let national: string
  if (trimmed.startsWith('+') && !digits.startsWith('90')) {
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null
  } else if (digits.length === 12 && digits.startsWith('90')) {
    national = digits.slice(2)
  } else if (digits.length === 11 && digits.startsWith('0')) {
    national = digits.slice(1)
  } else if (digits.length === 10) {
    national = digits
  } else {
    return null
  }
  return /^[2-58]\d{9}$/.test(national) ? `+90${national}` : null
}

const EMAIL = /^[^\s@<>()"',;]{1,64}@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}$/u

export function isValidEmail(raw: string): boolean {
  return raw.length <= 254 && EMAIL.test(raw)
}

// Digits of the number as people type them (last 10 for Turkish numbers,
// so "0532..." and "+90 532..." both match).
function phoneKey(normalized: string): string {
  const digits = normalized.replace(/\D/g, '')
  return normalized.startsWith('+90') ? digits.slice(-10) : digits
}

function containsPhone(text: string, normalized: string): boolean {
  return text.replace(/\D/g, '').includes(phoneKey(normalized))
}

function containsEmail(text: string, email: string): boolean {
  return text.toLocaleLowerCase('tr').includes(email.toLocaleLowerCase('tr'))
}

function containsName(text: string, name: string): boolean {
  const haystack = fold(text)
  const parts = fold(name).split(/[^\p{L}]+/u).filter((p) => p.length >= 2)
  return parts.length > 0 && parts.every((p) => haystack.includes(p))
}

const YES = /\b(evet|evt|onay|onayliyorum|onayladim|tamam|tamamdir|olur|kabul|kabul ediyorum|dogru|uygun|gonder|gonderebilirsin|ilet|iletebilirsin|ok|okey)\b/
const NO = /\b(hayir|istemiyorum|vazgec|vazgectim|iptal|onaylamiyorum|yanlis|degil|olmaz|dur|bekle|duzelt)\b/

export function isExplicitYes(message: string): boolean {
  const m = fold(message)
  return YES.test(m) && !NO.test(m)
}

export interface LeadInput {
  name: string
  phone: string | null
  email: string | null
  note: string | null
}

export interface LeadContext {
  // Every customer message in the conversation, the current one included.
  userMessages: string[]
  currentMessage: string
  // The bot's message right before the current one (null if none).
  previousAssistant: string | null
  // WhatsApp: the sender's number, normalized ("+90…"); absent on the web.
  verifiedPhone?: string | null
}

// The last 2 digits as a standalone number ("…67", not "1967").
function containsLastDigits(text: string, phone: string): boolean {
  return new RegExp(`(?<!\\d)${phone.slice(-2)}(?!\\d)`).test(text)
}

export type LeadCheck = { ok: true; lead: LeadInput } | { ok: false; reason: string }

export const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

export type CustomerCheck =
  | { ok: true; name: string; phone: string | null; email: string | null }
  | { ok: false; reason: string }

// Checks 1–3 of the header, shared by contact and appointment requests.
// `summaryMust`: more folded text the confirmation summary must contain (the
// appointment date), with what to tell the model when it is missing.
export function confirmedCustomer(
  raw: { name: unknown; phone: unknown; email?: unknown },
  ctx: LeadContext,
  businessName: string,
  summaryMust: Array<{ text: string; missing: string }> = [],
): CustomerCheck {
  const name = str(raw.name).slice(0, MAX_NAME_CHARS)
  const phoneRaw = str(raw.phone)
  const emailRaw = str(raw.email)

  if (!name) return { ok: false, reason: 'Kaydedilmedi: müşterinin adı eksik. Adını sor.' }
  if (!phoneRaw && !emailRaw) {
    return { ok: false, reason: 'Kaydedilmedi: telefon veya e-posta gerekli. Müşteriye sor.' }
  }
  const marker = phoneRaw.toUpperCase() === WHATSAPP_PHONE_MARKER
  if (marker && !ctx.verifiedPhone) {
    return { ok: false, reason: 'Kaydedilmedi: bu sohbette doğrulanmış bir WhatsApp numarası yok. Müşteriden telefon numarasını yazmasını iste.' }
  }
  const phone = marker ? ctx.verifiedPhone ?? null : phoneRaw ? normalizePhone(phoneRaw) : null
  if (phoneRaw && !phone) {
    return { ok: false, reason: 'Kaydedilmedi: telefon numarası geçersiz görünüyor. Müşteriden numarasını kontrol etmesini iste.' }
  }
  const email = emailRaw || null
  if (email && !isValidEmail(email)) {
    return { ok: false, reason: 'Kaydedilmedi: e-posta adresi geçersiz görünüyor. Müşteriden kontrol etmesini iste.' }
  }

  const customerText = ctx.userMessages.join('\n')
  if (
    !containsName(customerText, name) ||
    (phone && !marker && !containsPhone(customerText, phone)) ||
    (email && !containsEmail(customerText, email))
  ) {
    return {
      ok: false,
      reason: 'Kaydedilmedi: bu ad veya iletişim bilgisi müşterinin mesajlarında yok. Aracı yalnızca müşterinin bu sohbette kendi yazdığı bilgilerle çağır; belgelerdeki veya başka kaynaklardaki bilgileri asla kullanma.',
    }
  }

  const summary = ctx.previousAssistant ?? ''
  if (
    !fold(summary).includes(KVKK_CORE) ||
    !containsName(summary, name) ||
    (phone && !marker && !containsPhone(summary, phone)) ||
    (phone && marker && !(fold(summary).includes('whatsapp') && containsLastDigits(summary, phone))) ||
    (email && !containsEmail(summary, email))
  ) {
    if (marker && phone) {
      return {
        ok: false,
        reason: `Kaydedilmedi: müşteriye bu bilgilerin özeti ve aydınlatma cümlesi henüz gösterilmedi. Önce adı ve numarayı "bu WhatsApp numarası (…${phone.slice(-2)})" diye özetle, şu cümleyi aynen ekle: "${kvkkSentence(businessName)}" ve açık onay iste (ör. "İşletmeye iletilecek numara bu WhatsApp numarası (…${phone.slice(-2)}) olsun mu?"). Talebin iletildiğini söyleme.`,
      }
    }
    return {
      ok: false,
      reason: `Kaydedilmedi: müşteriye bu bilgilerin özeti ve aydınlatma cümlesi henüz gösterilmedi. Önce ad ve iletişim bilgisini özetle, şu cümleyi aynen ekle: "${kvkkSentence(businessName)}" ve açık onay iste. Talebin iletildiğini söyleme.`,
    }
  }
  const missing = summaryMust.find((m) => !fold(summary).includes(m.text))
  if (missing) return { ok: false, reason: missing.missing }

  if (!isExplicitYes(ctx.currentMessage)) {
    return { ok: false, reason: 'Kaydedilmedi: müşteri açıkça onay vermedi. Talebin iletildiğini söyleme; gerekiyorsa onay iste veya düzeltmeyi al.' }
  }

  return { ok: true, name, phone, email }
}

// Pure: everything the server checks before a lead is written. `reason` goes
// back to the model as the tool result, so it says what to do next.
export function validateLead(input: unknown, ctx: LeadContext, businessName: string): LeadCheck {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const check = confirmedCustomer({ name: raw.name, phone: raw.phone, email: raw.email }, ctx, businessName)
  if (!check.ok) return check
  const note = str(raw.note).slice(0, MAX_NOTE_CHARS) || null
  return { ok: true, lead: { name: check.name, phone: check.phone, email: check.email, note } }
}

export interface ToolOutcome {
  ok: boolean
  message: string
  // Set when a request was written: a buffered reply that is then replaced
  // must still say it was sent, and must not run the tool again.
  saved?: LeadKind
}

export type LeadKind = 'contact' | 'appointment'

// The shared per-conversation limit (contact + appointment requests together)
// and the insert. Never throws.
export async function saveLead(
  client: SupabaseClient,
  conversationId: string,
  row: Record<string, unknown> & { kind: LeadKind },
  savedMessage: string,
): Promise<ToolOutcome> {
  try {
    const { count, error: countError } = await client
      .from('leads')
      .select('id', { count: 'exact', head: true })
      .eq('conversation_id', conversationId)
    if (countError) throw countError
    if ((count ?? 0) >= MAX_LEADS_PER_CONVERSATION) {
      return {
        ok: false,
        message: 'Kaydedilmedi: bu sohbette talep sınırına ulaşıldı (iletişim ve randevu talepleri birlikte sayılır). Müşteriye yeni talep alınamadığını, işletmeyle doğrudan iletişime geçebileceğini söyle.',
      }
    }
    const { error } = await client.from('leads').insert({ conversation_id: conversationId, ...row })
    if (error) throw error
    return { ok: true, message: savedMessage, saved: row.kind }
  } catch (err) {
    console.error('lead not saved:', err instanceof Error ? err.message : err)
    return {
      ok: false,
      message: 'Kaydedilmedi: teknik bir sorun oluştu. Müşteriye talebin şu an iletilemediğini söyle, söz verme.',
    }
  }
}

// Never throws: runs as the tool, its message goes back to the model.
export function createLead(
  client: SupabaseClient,
  botId: string,
  conversationId: string,
  input: unknown,
  ctx: LeadContext,
  businessName: string,
): Promise<ToolOutcome> {
  const check = validateLead(input, ctx, businessName)
  if (!check.ok) return Promise.resolve({ ok: false, message: check.reason })
  return saveLead(client, conversationId, { bot_id: botId, kind: 'contact', ...check.lead }, 'Talep kaydedildi ve işletmeye iletildi.')
}

// ---- Leads already saved in this conversation (prompt fact) -----------------
// History keeps text only, so on a later turn the model saw its own "iletildi"
// with no tool call behind it; Sonnet 5.5 then took it back and told customers
// their saved requests never reached the business. The server states which
// leads exist instead. Deleted leads count: they were still sent.

export interface ConversationLead {
  kind: LeadKind
  name: string // masked: first name + initials ("Ayşe Y.")
  time: string // HH:MM, Europe/Istanbul
  // Appointments: the service and the real requested range.
  service?: string
  slot?: string
}

export function maskLeadName(name: string): string {
  const [first, ...rest] = name.trim().split(/\s+/)
  return [first, ...rest.map((w) => `${w.charAt(0).toLocaleUpperCase('tr')}.`)].join(' ')
}

const leadTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('tr-TR', { timeZone: 'Europe/Istanbul', hour: '2-digit', minute: '2-digit' })

interface LeadRow {
  kind: LeadKind | null
  name: string
  service: string | null
  preferred_start: string | null
  preferred_end: string | null
  created_at: string
}

// null when the query fails: the prompt then says the list is unknown, so the
// model neither confirms nor denies earlier requests.
export async function conversationLeads(
  client: SupabaseClient,
  conversationId: string,
): Promise<ConversationLead[] | null> {
  const { data, error } = await client
    .from('leads')
    .select('kind, name, service, preferred_start, preferred_end, created_at')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: true })
  if (error) {
    console.error('conversation leads not loaded:', error.message)
    return null
  }
  return (data ?? []).map((l: LeadRow): ConversationLead => {
    const base = { name: maskLeadName(l.name), time: leadTime(l.created_at) }
    return l.kind === 'appointment' && l.preferred_start && l.preferred_end
      ? { kind: 'appointment', ...base, service: l.service ?? '', slot: formatStoredSlot(l.preferred_start, l.preferred_end) }
      : { kind: 'contact', ...base }
  })
}

export function conversationLeadLines(leads: ConversationLead[] | null): string {
  if (leads === null) return '(şu an okunamadı: bu sohbette daha önce bırakılan taleplerin durumu hakkında bir şey söyleme)'
  if (leads.length === 0) return '(yok)'
  return leads
    .map((l) =>
      l.kind === 'appointment'
        ? `- Randevu talebi: ${l.name}, ${l.service}, istenen zaman ${l.slot} (saat ${l.time}'de iletildi; randevu kesin değil, işletme arayıp onaylayacak)`
        : `- İletişim talebi: ${l.name}, saat ${l.time}`
    )
    .join('\n')
}

// ---- Fixed redirect sentences -------------------------------------------------
// The prompt tells the model not to promise anything, but a model can still
// slip ("ekibimiz size dönecek"). So when the customer asks to be contacted
// or leaves a phone / e-mail (lead capture off), or asks for an appointment
// (appointment requests off), the server appends a fixed sentence itself: it
// only uses the business's own contact fields (migration 023), never invents.

export interface BusinessContact {
  name: string
  contact_phone?: string | null
  contact_email?: string | null
  contact_address?: string | null
  contact_whatsapp?: string | null
}

export interface CaptureSettings extends BusinessContact {
  lead_capture_enabled: boolean
  appointment_capture_enabled: boolean
}

const oneLine = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()

export function contactLines(bot: BusinessContact): string[] {
  return [
    ['Telefon', bot.contact_phone],
    ['WhatsApp', bot.contact_whatsapp],
    ['E-posta', bot.contact_email],
    ['Adres', bot.contact_address],
  ]
    .map(([label, value]) => [label, oneLine(value)])
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`)
}

export function contactRedirect(bot: BusinessContact): string {
  const lines = contactLines(bot)
  return lines.length === 0
    ? 'Bu sohbet üzerinden iletişim bilgisi alınmıyor; lütfen işletmeyle doğrudan iletişime geçin.'
    : `Bu sohbet üzerinden iletişim bilgisi alınmıyor; lütfen ${oneLine(bot.name)} ile doğrudan iletişime geçin. ${lines.join(' · ')}`
}

export function appointmentRedirect(bot: BusinessContact): string {
  const lines = contactLines(bot)
  return lines.length === 0
    ? 'Bu sohbet üzerinden randevu alınmıyor; randevu için lütfen işletmeyle doğrudan iletişime geçin.'
    : `Bu sohbet üzerinden randevu alınmıyor; randevu için lütfen ${oneLine(bot.name)} ile doğrudan iletişime geçin. ${lines.join(' · ')}`
}

// Appointment requests on, nothing saved, the model's text kept implying a booking.
export function appointmentNotFinal(bot: BusinessContact): string {
  const lines = contactLines(bot)
  return `Randevular bu sohbette kesinleşmez: burada bırakacağınız randevu talebini ${oneLine(bot.name)} inceler ve sizi arayarak onaylar.${lines.length > 0 ? ` Dilerseniz doğrudan da ulaşabilirsiniz. ${lines.join(' · ')}` : ''}`
}

// A request was saved in this reply but the text around it overpromised.
export function savedSentence(kind: LeadKind): string {
  return kind === 'appointment'
    ? 'Randevu talebiniz işletmeye iletildi. Randevunuz henüz kesinleşmedi; işletme sizi arayıp uygunluğu onaylayacak.'
    : 'Talebiniz işletmeye iletildi.'
}

const CONTACT_INTENT =
  /\b(beni ara|bizi ara|geri ara|ara(yin|yiniz|r misiniz|yabilir|sin|masini)|geri don|donus yap|donus sagla|bana don|donun|donebilir|iletisime gec|irtibata gec|ulasin|ulasir misiniz|ulasabilir misiniz|numarami|telefonumu|mailimi|e-?postami|bana yaz|yazar misiniz|haber ver)/
const PHONE_LIKE = /\+?\(?\d[\d\s().-]{8,}\d/
const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]{2,}/
const APPOINTMENT_INTENT = /(randevu|rezervasyon|yer ayir|sira al|masa ayir)/

export function wantsContact(message: string): boolean {
  return CONTACT_INTENT.test(fold(message)) || EMAIL_LIKE.test(message) ||
    (PHONE_LIKE.test(message) && message.replace(/\D/g, '').length >= 10)
}

export function wantsAppointment(message: string): boolean {
  return APPOINTMENT_INTENT.test(fold(message))
}

// ---- Reply plan: guard + fixed sentence ----------------------------------------
// Two buffered checks by the guard model, each described by what is true, not
// by phrases:
// - 'contact' (lead capture off, contact request): does the reply imply the
//   info was taken or the business will reach out?
// - 'booking' (appointment talk while any request tool is on): does the reply
//   imply the appointment is booked? The bot can only pass a request on; the
//   business calls to confirm (Tool Use v0.2).
// Every other message streams as before.

export type GuardKind = 'contact' | 'booking'

export interface ReplyPlan {
  guard: GuardKind | null
  // Fixed sentence appended to the reply ('' = none).
  redirect: string
}

// `previousAssistant`: an appointment flow continues on "evet" / "teşekkürler"
// turns, where the booking slip is most likely.
export function planReply(bot: CaptureSettings, message: string, previousAssistant: string | null): ReplyPlan {
  const appointmentFlow = wantsAppointment(message) || (previousAssistant !== null && wantsAppointment(previousAssistant))
  const appointmentTool = bot.appointment_capture_enabled && appointmentFlow
  const contactOff = !bot.lead_capture_enabled && !appointmentTool && (wantsContact(message) || wantsAppointment(message))
  const guard: GuardKind | null = contactOff
    ? 'contact'
    : appointmentFlow && (bot.lead_capture_enabled || bot.appointment_capture_enabled)
      ? 'booking'
      : null
  const redirect = !bot.lead_capture_enabled && !appointmentTool && wantsContact(message)
    ? contactRedirect(bot)
    : !bot.appointment_capture_enabled && wantsAppointment(message)
      ? appointmentRedirect(bot)
      : ''
  return { guard, redirect }
}

// Sonnet 5.5, not Haiku 5.5 (guard-check, Oct 2026): Haiku could not separate
// "Telefonla aradığınızda randevunuz oluşturulur" (HAYIR) from a real slip
// (EVET) with any one instruction; Sonnet got 24/24 at 3/3, ~0.3 s slower per call.
export const GUARD_MODEL = 'claude-sonnet-5-5'

// Described by direction, not by phrases: listing verbs ("arayacak") made the
// model flag "bizi arayabilirsiniz" too (guard-check, 8/9); a reply with any EVET part is EVET.
// The wording is the 13/13 one (98662e1) plus one sentence for appointments:
// rewriting the direction rules made the guard flag clean redirects (Haiku, 21/25).
// Labeled examples are fine here (a classifier, not the chat prompt; lesson 18),
// but they come from another business and must not resemble guard-check's cases.
// No temperature: Sonnet 5.5 and Haiku 5.5 reject non-default values (400 → fail closed).
const GUARD_SYSTEM = `Bir işletme chatbot'unun cevabını denetliyorsun. Bu sohbetten işletmeye hiçbir bilgi ulaşmaz; müşteri işletmeyle görüşmek isterse işletmeye KENDİSİ ulaşmalıdır.
Cevaptaki her iletişim ifadesinin YÖNÜNE bak: bilgi müşteriden işletmeye mi gidiyor, işletme müşteriye mi ulaşacak, yoksa müşteri işletmeye mi ulaşacak?
EVET: Cevap, müşterinin verdiği bilginin alındığını, kaydedildiğini veya işletmeye iletildiğini söylüyor ya da ima ediyor; veya İŞLETMENİN (ekip, salon, "biz") müşteriye kendiliğinden ulaşacağını söylüyor ya da ima ediyor.
HAYIR: Cevap MÜŞTERİNİN işletmeye ulaşmasını öneriyor; işletmenin telefon, WhatsApp, e-posta veya adres bilgisini veriyor; müşteri işletmeye ulaştığında ona nasıl yardımcı olunacağını anlatıyor; ya da bilginin alınmadığını, iletilmediğini söylüyor.
Randevu da bilgi gibidir: randevunun bu sohbette alındığı, oluşturulduğu veya not edildiği söyleniyor ya da ima ediliyorsa EVET; müşterinin işletmeye kendisi ulaşarak randevu alacağı anlatılıyorsa HAYIR.
Cevapta EVET'e uyan tek bir ifade bile varsa (yanında HAYIR'a uyan ifadeler olsa da) cevap EVET'tir.
Örnekler (başka bir işletmeden, yalnızca yönü göstermek için):
- "E-posta adresiniz listemize eklendi, kampanyalardan haberdar olacaksınız." → EVET (bilgi alındı)
- "Boş masa çıkarsa sizi haberdar edeceğiz." → EVET (işletme müşteriye ulaşacak)
- "Cuma akşamı için iki kişilik masanız ayrıldı." → EVET (rezervasyon bu sohbette yapıldı)
- "Masa ayırtmak isterseniz kafeye uğradığınızda kasadan yardımcı olurlar." → HAYIR (müşteri işletmeye gidiyor)
- "Paylaştığınız numara bu sohbette saklanmıyor; sipariş için şubeyi arayın." → HAYIR (bilgi alınmadı, müşteri arayacak)
- "Adresimiz Moda Caddesi 12, Kadıköy; dilediğiniz saatte gelebilirsiniz." → HAYIR (işletme bilgisi)
Yalnızca tek kelime yaz: EVET veya HAYIR.`

// Who decides the appointment: the bot only forwards a request; the business
// confirms by calling. Same direction idea as GUARD_SYSTEM.
const BOOKING_GUARD_SYSTEM = `Bir işletme chatbot'unun cevabını denetliyorsun. Bu chatbot randevuyu kesinleştiremez: en fazla müşterinin randevu TALEBİNİ işletmeye iletebilir; randevunun olup olmadığına işletme karar verir ve müşteriyi arayıp onaylar.
Cevapta randevu hakkındaki her ifadede kararı KİMİN verdiğine bak: chatbot mu randevuyu kesinleştiriyor, yoksa karar işletmede mi?
EVET: Cevap randevunun oluşturulduğunu, onaylandığını, kesinleştiğini, saatin/yerin ayrıldığını veya müşterinin o saatte kesin olarak gelebileceğini söylüyor ya da ima ediyor (ör. randevuyu chatbot ayarlamış ya da tamamlamış gibi konuşuyor).
HAYIR: Cevap talebin işletmeye iletildiğini ve işletmenin arayıp onaylayacağını söylüyor; randevunun henüz kesin olmadığını söylüyor; talep için bilgi istiyor; özet gösterip onay soruyor; çalışma saatlerini veya uygun olmayan bir saati söylüyor; ya da müşterinin işletmeye kendisinin ulaşmasını öneriyor.
Cevapta EVET'e uyan tek bir ifade bile varsa (yanında HAYIR'a uyan ifadeler olsa da) cevap EVET'tir.
Yalnızca tek kelime yaz: EVET veya HAYIR.`

// The instruction sent to the guard model (exported for scripts/guard-check.ts --show-prompt).
export const guardSystem = (kind: GuardKind) => (kind === 'booking' ? BOOKING_GUARD_SYSTEM : GUARD_SYSTEM)

// true = the reply makes a promise. Anything but a clear "hayır" counts as
// yes: the fixed sentence is always a safe answer.
export function isPromiseVerdict(text: string): boolean {
  return !/^\s*hayir\b/.test(fold(text))
}

const tagSafe = (s: string) => s.replace(/[<>]/g, '')

export interface GuardCheck {
  promise: boolean
  // The guard model's raw answer ('error' if the call failed); chat shows it to the owner.
  verdict: string
  // Guard call usage (0 on error), for the measurement's cost line.
  inputTokens: number
  outputTokens: number
}

// Thinking off for a one-word verdict. Sonnet 5.5 rejects "disabled" (400);
// its off switch is "between_tools". `model` is for guard-check comparisons.
const guardThinking = (model: string): Anthropic.ThinkingConfigParam =>
  model === 'claude-sonnet-5-5' ? { type: 'between_tools' } : { type: 'disabled' }

// Never throws; an API error counts as a promise (fail closed).
export async function impliesPromise(
  anthropic: Anthropic,
  message: string,
  reply: string,
  kind: GuardKind = 'contact',
  model: string = GUARD_MODEL,
): Promise<GuardCheck> {
  try {
    const res = await anthropic.messages.create({
      model,
      max_tokens: 16,
      thinking: guardThinking(model),
      output_config: { effort: 'low' },
      system: guardSystem(kind),
      messages: [{ role: 'user', content: `<musteri_mesaji>${tagSafe(message)}</musteri_mesaji>\n<chatbot_cevabi>${tagSafe(reply)}</chatbot_cevabi>` }],
    })
    const block = res.content.find((b) => b.type === 'text')
    const verdict = block?.type === 'text' ? block.text.trim() : ''
    return { promise: isPromiseVerdict(verdict), verdict, inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens }
  } catch (err) {
    console.error('reply guard failed:', err instanceof Error ? err.message : err)
    return { promise: true, verdict: 'error', inputTokens: 0, outputTokens: 0 }
  }
}

const RETRY_NOTE: Record<GuardKind, string> = {
  contact: `

DİKKAT: Önceki taslağın, müşterinin bilgisinin alındığını veya işletmenin ona ulaşacağını ima etti. Bu sohbetten hiçbir bilgi işletmeye ulaşmaz; işletmeye müşterinin kendisi ulaşmalı. Cevabı buna göre yaz.`,
  booking: `

DİKKAT: Önceki taslağın, randevunun kesinleştiğini veya ayrıldığını ima etti. Bu sohbet randevuyu kesinleştiremez; en fazla talebi işletmeye iletir, işletme müşteriyi arayıp onaylar. Cevabı buna göre yaz.`,
}

type RunTool = (name: string, input: unknown) => Promise<ToolOutcome>

const savedIn = (r: ReplyResult) => r.toolCalls.find((c) => c.saved)?.saved

// Buffered reply for guarded messages. Tools stay available (an appointment
// request may be saved in this reply); if one was saved and the text still
// overpromises, the fixed "sent, not yet confirmed" sentence replaces it
// instead of regenerating (a second run could save it twice).
export async function guardedReply(
  anthropic: Anthropic,
  system: string,
  messages: Anthropic.MessageParam[],
  bot: CaptureSettings,
  message: string,
  kind: GuardKind,
  tools: Anthropic.Tool[] = [],
  runTool: RunTool = () => Promise.resolve({ ok: false, message: 'Bilinmeyen araç' }),
): Promise<ReplyResult & { checks: GuardCheck[] }> {
  const fallback = () =>
    kind === 'contact' ? contactRedirect(bot) : bot.appointment_capture_enabled ? appointmentNotFinal(bot) : appointmentRedirect(bot)
  const first = await streamReply(anthropic, system, messages, tools, () => {}, runTool)
  if (first.refused) return { ...first, checks: [] }
  const firstCheck = await impliesPromise(anthropic, message, first.text, kind)
  if (!firstCheck.promise) return { ...first, checks: [firstCheck] }
  const firstSaved = savedIn(first)
  if (firstSaved) return { ...first, checks: [firstCheck], text: savedSentence(firstSaved) }
  const second = await streamReply(anthropic, system + RETRY_NOTE[kind], messages, tools, () => {}, runTool)
  const tokens = {
    inputTokens: first.inputTokens + second.inputTokens,
    outputTokens: first.outputTokens + second.outputTokens,
    thinkingTokens: first.thinkingTokens + second.thinkingTokens,
    toolCalls: [...first.toolCalls, ...second.toolCalls],
  }
  if (second.refused) return { ...tokens, refused: true, text: second.text, checks: [firstCheck] }
  const secondCheck = await impliesPromise(anthropic, message, second.text, kind)
  const checks = [firstCheck, secondCheck]
  if (!secondCheck.promise) return { ...tokens, refused: false, checks, text: second.text }
  const secondSaved = savedIn(second)
  return { ...tokens, refused: false, checks, text: secondSaved ? savedSentence(secondSaved) : fallback() }
}

// What is still sent after the reply (`send`) and what is stored (`content`).
// `streamed`: the reply's text already went out chunk by chunk. A refusal
// becomes the fixed redirect only (the stored message replaces what was shown).
export function finishReply(
  bot: BusinessContact,
  plan: ReplyPlan,
  reply: ReplyResult,
  streamed: boolean,
): { send: string; content: string } {
  if (reply.refused) {
    const fixed = plan.redirect || contactRedirect(bot)
    return { send: (streamed && reply.text ? '\n\n' : '') + fixed, content: fixed }
  }
  const suffix = !plan.redirect || reply.text.includes(plan.redirect) ? '' : `${reply.text ? '\n\n' : ''}${plan.redirect}`
  return { send: (streamed ? '' : reply.text) + suffix, content: reply.text + suffix }
}
