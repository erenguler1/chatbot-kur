// Date, time and opening hours (Tool Use v0.2). Pure: everything takes `now`.
//
// - The model never works out the date or whether the business is open: the
//   prompt states the current Istanbul time, the next 7 days and the open/closed
//   status (hoursSection), all computed here.
// - Appointment requests: the customer's own words ("yarın", "cumartesi",
//   "öğleden sonra", "14-16") are turned into a real date and time range by
//   resolveSlot, and checked against the opening hours on the server.
// Local times are minutes from the day's midnight; past 1440 = the next day
// (hours that close after midnight, e.g. 18:00–02:00).

import { fold } from './text.ts'

const TZ = 'Europe/Istanbul'

export interface DayHours {
  open: string // "HH:MM"
  close: string // "HH:MM"; <= open → closes the next day
}

export interface BusinessHours {
  days: Array<DayHours | null> // 0 = Pazartesi … 6 = Pazar; null = closed
  note: string | null // free text from the owner (holidays)
}

export interface LocalDate {
  y: number
  m: number // 1–12
  d: number
}

export const WEEKDAYS = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar']
export const MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık']
const MAX_NOTE_CHARS = 300
// How far ahead an appointment request may be.
export const MAX_DAYS_AHEAD = 60

// ---- Parsing the stored value (bots.business_hours, migration 025) ----------

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

export function toMinutes(hhmm: string): number | null {
  const m = HHMM.exec(hhmm)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

// null when unset or malformed: the bot then falls back to documents / Q&A.
export function parseBusinessHours(raw: unknown): BusinessHours | null {
  if (!raw || typeof raw !== 'object') return null
  const { days, note } = raw as { days?: unknown; note?: unknown }
  if (!Array.isArray(days) || days.length !== 7) return null
  const parsed: Array<DayHours | null> = []
  for (const day of days) {
    if (day === null) {
      parsed.push(null)
      continue
    }
    const { open, close } = (day ?? {}) as { open?: unknown; close?: unknown }
    if (typeof open !== 'string' || typeof close !== 'string') return null
    const o = toMinutes(open)
    const c = toMinutes(close)
    if (o === null || c === null || o === c) return null
    parsed.push({ open, close })
  }
  const cleanNote = typeof note === 'string' ? note.replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE_CHARS) : ''
  if (parsed.every((d) => d === null) && !cleanNote) return null
  return { days: parsed, note: cleanNote || null }
}

// ---- Istanbul calendar ------------------------------------------------------

const PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ,
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
})

export function istanbulParts(at: Date): LocalDate & { minutes: number } {
  const p = Object.fromEntries(PARTS.formatToParts(at).map((x) => [x.type, x.value]))
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), minutes: Number(p.hour) * 60 + Number(p.minute) }
}

const utcDay = (date: LocalDate) => Date.UTC(date.y, date.m - 1, date.d)

export function addDays(date: LocalDate, n: number): LocalDate {
  const t = new Date(utcDay(date) + n * 86_400_000)
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }
}

export const daysBetween = (a: LocalDate, b: LocalDate) => Math.round((utcDay(b) - utcDay(a)) / 86_400_000)

// 0 = Pazartesi … 6 = Pazar
export const weekday = (date: LocalDate) => (new Date(utcDay(date)).getUTCDay() + 6) % 7

// The instant of a local Istanbul time (minutes may exceed 1440).
export function toInstant(date: LocalDate, minutes: number): Date {
  const guess = utcDay(date) + minutes * 60_000
  const p = istanbulParts(new Date(guess))
  const offset = Date.UTC(p.y, p.m - 1, p.d) + p.minutes * 60_000 - guess
  return new Date(guess - offset)
}

const pad = (n: number) => String(n).padStart(2, '0')
export const formatMinutes = (min: number) => `${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}`
export const formatDate = (date: LocalDate) => `${date.d} ${MONTHS[date.m - 1]} ${date.y} ${WEEKDAYS[weekday(date)]}`
const formatShortDate = (date: LocalDate) => `${date.d} ${MONTHS[date.m - 1]} ${WEEKDAYS[weekday(date)]}`

// ---- Opening hours ----------------------------------------------------------

interface Interval {
  start: number
  end: number
}

function dayInterval(hours: BusinessHours, date: LocalDate): Interval | null {
  const day = hours.days[weekday(date)]
  if (!day) return null
  const start = toMinutes(day.open)!
  const close = toMinutes(day.close)!
  return { start, end: close > start ? close : close + 1440 }
}

const dayHoursText = (hours: BusinessHours, date: LocalDate) => {
  const i = dayInterval(hours, date)
  return i ? `${formatMinutes(i.start)}–${formatMinutes(i.end)}` : 'kapalı'
}

export type OpenStatus =
  | { open: true; closesAt: number } // minutes in today's frame (may be > 1440)
  | { open: false; next: { date: LocalDate; at: number } | null }

export function openStatus(hours: BusinessHours, now: Date): OpenStatus {
  const p = istanbulParts(now)
  const today: LocalDate = { y: p.y, m: p.m, d: p.d }
  const yesterday = dayInterval(hours, addDays(today, -1))
  if (yesterday && yesterday.end > 1440 && p.minutes < yesterday.end - 1440) {
    return { open: true, closesAt: yesterday.end - 1440 }
  }
  const t = dayInterval(hours, today)
  if (t && p.minutes >= t.start && p.minutes < t.end) return { open: true, closesAt: t.end }
  for (let i = 0; i <= 7; i++) {
    const date = addDays(today, i)
    const iv = dayInterval(hours, date)
    if (iv && (i > 0 || iv.start > p.minutes)) return { open: false, next: { date, at: iv.start } }
  }
  return { open: false, next: null }
}

function relativeName(today: LocalDate, date: LocalDate): string {
  const diff = daysBetween(today, date)
  return diff === 0 ? 'bugün' : diff === 1 ? 'yarın' : formatShortDate(date)
}

// The prompt section: current time always; the weekly program and open/closed
// status only when the owner set hours (otherwise the bot uses its knowledge base).
export function hoursSection(hours: BusinessHours | null, now: Date, noMatchRule: string): string {
  const p = istanbulParts(now)
  const today: LocalDate = { y: p.y, m: p.m, d: p.d }
  const nextDays = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(today, i)
    const label = i === 0 ? ' (bugün)' : i === 1 ? ' (yarın)' : ''
    return `- ${formatShortDate(date)}${label}${hours ? `: ${dayHoursText(hours, date)}` : ''}`
  })
  const clock = `TARİH VE SAAT (sunucudan, Türkiye saati; kesin bilgidir, tarihi veya günü kendin hesaplama, buradan al):
Şu an: ${formatDate(today)}, saat ${formatMinutes(p.minutes)}
Önümüzdeki 7 gün${hours ? ' ve o günlerin çalışma saatleri' : ''}:
${nextDays.join('\n')}`

  if (!hours) {
    return `${clock}

ÇALIŞMA SAATLERİ: işletme panelde tanımlamadı. Açılış, kapanış veya "şu an açık mısınız" sorularında bilgi tabanına bak; orada da yoksa ${noMatchRule} Saat uydurma.`
  }

  const status = openStatus(hours, now)
  const statusText = status.open
    ? `AÇIK (bugün ${formatMinutes(status.closesAt)}'de kapanıyor)`
    : status.next
      ? `KAPALI (sonraki açılış: ${relativeName(today, status.next.date)}${daysBetween(today, status.next.date) > 1 ? '' : `, ${formatShortDate(status.next.date)}`} ${formatMinutes(status.next.at)})`
      : 'KAPALI'
  const week = WEEKDAYS.map((name, i) => {
    const day = hours.days[i]
    return `- ${name}: ${day ? `${day.open}–${day.close}` : 'kapalı'}`
  })
  return `${clock}

ÇALIŞMA SAATLERİ (işletmenin panelde girdiği bilgi; açılış/kapanış sorularında bunu kullan, bilgi tabanıyla çelişirse bu geçerlidir):
${week.join('\n')}${hours.note ? `\nİşletmenin notu (haftalık programdan önce gelir; bugünü veya sorulan günü kapsıyorsa onu esas al): ${hours.note}` : ''}
Şu an: ${statusText}`
}

// ---- Customer expressions → real date and time range ------------------------

const FOLDED_MONTHS = MONTHS.map(fold)
// Longer names first: "pazartesi" before "pazar", "cumartesi" before "cuma".
const WEEKDAY_RE = /(?:^|[^a-z])(pazartesi|sali|carsamba|persembe|cumartesi|cuma|pazar)/
const WEEKDAY_INDEX: Record<string, number> = { pazartesi: 0, sali: 1, carsamba: 2, persembe: 3, cuma: 4, cumartesi: 5, pazar: 6 }

export type DayResult = { ok: true; date: LocalDate } | { ok: false; reason: string }

export function resolveDay(text: string, now: Date): DayResult {
  const p = istanbulParts(now)
  const today: LocalDate = { y: p.y, m: p.m, d: p.d }
  const t = fold(text)

  if (/yarindan sonra|obur gun|ertesi gun/.test(t)) return { ok: true, date: addDays(today, 2) }
  if (/yarin/.test(t)) return { ok: true, date: addDays(today, 1) }
  if (/bugun|bu aksam|bu sabah|bu ogle/.test(t)) return { ok: true, date: today }

  // "2 Kasım", "2 kasim 2026"
  const named = new RegExp(`(\\d{1,2})\\s*(${FOLDED_MONTHS.join('|')})[a-z]*(?:\\s+(\\d{4}))?`).exec(t)
  // "2.11", "02/11/2026"
  const numeric = /(?:^|\D)(\d{1,2})\s*[./-]\s*(\d{1,2})(?:\s*[./-]\s*(\d{2,4}))?(?!\d)/.exec(t)
  if (named || numeric) {
    const d = Number((named ?? numeric)![1])
    const m = named ? FOLDED_MONTHS.indexOf(named[2]) + 1 : Number(numeric![2])
    const yRaw = (named ?? numeric)![3]
    let y = yRaw ? Number(yRaw.length === 2 ? `20${yRaw}` : yRaw) : today.y
    const valid = (yy: number) => {
      const c = addDays({ y: yy, m, d: 1 }, d - 1)
      return m >= 1 && m <= 12 && d >= 1 && c.m === m ? c : null
    }
    let date = valid(y)
    if (!date) return { ok: false, reason: 'tarih anlaşılamadı' }
    if (!yRaw && daysBetween(today, date) < 0) {
      y += 1
      date = valid(y)!
    }
    return { ok: true, date }
  }

  const wd = WEEKDAY_RE.exec(t)
  if (wd) {
    const target = WEEKDAY_INDEX[wd[1]]
    const nextWeek = /haftaya|gelecek hafta|onumuzdeki hafta|sonraki hafta/.test(t)
    let diff = (target - weekday(today) + 7) % 7 // this week's, today included
    if (nextWeek) {
      // The given weekday of next week (Monday-based).
      diff = 7 - weekday(today) + target
    }
    return { ok: true, date: addDays(today, diff) }
  }

  if (/hafta sonu|haftasonu|hafta ici|haftaici/.test(t)) {
    return { ok: false, reason: 'hangi gün olduğu belli değil (hafta sonu / hafta içi birden fazla gün)' }
  }
  return { ok: false, reason: 'gün anlaşılamadı' }
}

// Parts of the day, in order of specificity ("öğleden sonra" before "öğle").
const PERIODS: Array<[RegExp, Interval]> = [
  [/ogleden sonra|oglenden sonra|ogle sonrasi|oglen sonrasi/, { start: 13 * 60, end: 18 * 60 }],
  [/ogleden once|oglenden once|ogle oncesi/, { start: 9 * 60, end: 12 * 60 }],
  [/ogle|oglen/, { start: 12 * 60, end: 14 * 60 }],
  [/aksamustu|aksam ustu|ikindi/, { start: 16 * 60, end: 19 * 60 }],
  [/aksam/, { start: 17 * 60, end: 21 * 60 }],
  [/sabah/, { start: 9 * 60, end: 12 * 60 }],
]
const ANY_TIME = /fark etmez|farketmez|herhangi|her saat|tum gun|butun gun|gun boyu|musait oldugu|uygun oldugu|siz bilirsiniz/

// "14", "14:30", "2", "saat 3" → minutes. "sabah" / "akşam" decide a.m. or
// p.m.; otherwise the reading that falls in the opening hours wins, and
// without hours 1–7 mean the afternoon (nobody books a haircut at 2 a.m.).
// Past 1440 = after midnight (18:00–02:00 places).
function clockTimes(t: string, open: Interval | null): number[] {
  const out: number[] = []
  for (const m of t.matchAll(/(?:^|[^\d])(\d{1,2})(?:[:.](\d{2}))?(?!\d)/g)) {
    const h = Number(m[1]) % 24
    const min = m[2] ? Number(m[2]) : 0
    if (Number(m[1]) > 24 || min > 59) continue
    let readings: number[]
    if (/sabah/.test(t)) readings = [h]
    else if (/gece/.test(t) && h <= 5) readings = [h + 24]
    else if (/aksam|ogleden sonra|gece/.test(t) && h < 12) readings = [h + 12]
    else if (h >= 1 && h <= 7) readings = [h + 12, h, h + 24]
    else if (h >= 8 && h <= 11) readings = [h, h + 12, h + 24]
    else readings = [h, h + 24]
    const x = readings.map((r) => r * 60 + min)
    out.push(x.find((v) => open && v >= open.start && v < open.end) ?? x[0])
  }
  return out
}

export type SlotResult =
  | {
    ok: true
    date: LocalDate
    start: number
    end: number // == start for a single time
    startAt: Date
    endAt: Date
    text: string // "31 Ekim 2026 Cumartesi, 13:00–18:00"
    dateKey: string // "31 ekim": must appear in the bot's summary
    hoursChecked: boolean
    clipped: boolean
  }
  | { ok: false; reason: string }

export function formatSlot(date: LocalDate, start: number, end: number): string {
  return `${formatDate(date)}, ${start === end ? formatMinutes(start) : `${formatMinutes(start)}–${formatMinutes(end)}`}`
}

// Messages go back to the model as the tool result, so they say what to tell
// the customer / ask next.
export function resolveSlot(dayText: string, timeText: string, now: Date, hours: BusinessHours | null): SlotResult {
  const day = resolveDay(dayText, now)
  if (!day.ok) {
    return { ok: false, reason: `Gün belirlenemedi (${day.reason}). Müşteriden hangi günü istediğini sor (ör. yarın, cumartesi, 5 Kasım).` }
  }
  const { date } = day
  const p = istanbulParts(now)
  const today: LocalDate = { y: p.y, m: p.m, d: p.d }
  const ahead = daysBetween(today, date)
  if (ahead < 0) return { ok: false, reason: `${formatDate(date)} geçmiş bir tarih. Müşteriden ileri bir gün iste.` }
  if (ahead > MAX_DAYS_AHEAD) {
    return { ok: false, reason: `${formatDate(date)} çok ileri bir tarih; en fazla ${MAX_DAYS_AHEAD} gün sonrası için talep alınabilir.` }
  }

  const open = hours ? dayInterval(hours, date) : null
  if (hours && !open) {
    const openDays = WEEKDAYS.filter((_, i) => hours.days[i]).join(', ')
    return {
      ok: false,
      reason: `İşletme ${formatDate(date)} günü kapalı. Müşteriye nazikçe bunu söyle ve başka bir gün öner${openDays ? ` (açık günler: ${openDays})` : ''}.`,
    }
  }

  const t = fold(timeText)
  let want: Interval
  const times = clockTimes(t, open)
  if (times.length >= 2) {
    want = { start: Math.min(times[0], times[1]), end: Math.max(times[0], times[1]) }
  } else if (times.length === 1) {
    const x = times[0]
    if (/sonra|sonrasi|itibaren/.test(t) && !/ogleden sonra/.test(t)) want = { start: x, end: open ? open.end : 24 * 60 }
    else if (/once|oncesi|kadar/.test(t) && !/ogleden once/.test(t)) want = { start: open ? open.start : 0, end: x }
    else want = { start: x, end: x }
  } else {
    const period = PERIODS.find(([re]) => re.test(t))
    if (period) want = { ...period[1] }
    else if (ANY_TIME.test(t) && open) want = { ...open }
    else {
      return { ok: false, reason: 'Saat tercihi belirsiz. Müşteriden yaklaşık bir saat veya aralık iste (ör. 14:00, 14:00–16:00, öğleden sonra).' }
    }
  }

  let clipped = false
  if (open) {
    const point = want.start === want.end
    const inside = point
      ? want.start >= open.start && want.start < open.end
      : want.end > open.start && want.start < open.end
    if (!inside) {
      return {
        ok: false,
        reason: `İstenen saat (${point ? formatMinutes(want.start) : `${formatMinutes(want.start)}–${formatMinutes(want.end)}`}) ${formatDate(date)} günkü çalışma saatlerinin (${formatMinutes(open.start)}–${formatMinutes(open.end)}) dışında. Müşteriye nazikçe bunu söyle ve bu saatler içinde bir saat öner.`,
      }
    }
    if (!point) {
      const s = Math.max(want.start, open.start)
      const e = Math.min(want.end, open.end)
      clipped = s !== want.start || e !== want.end
      want = { start: s, end: e }
    }
  }

  if (ahead === 0) {
    const endsAt = want.start === want.end ? want.start : want.end
    if (endsAt <= p.minutes) {
      return { ok: false, reason: `Bugün için istenen saat (${formatMinutes(endsAt)}) geçti. Müşteriden daha ileri bir saat veya gün iste.` }
    }
    if (want.start < p.minutes) {
      want.start = Math.ceil(p.minutes / 15) * 15
      clipped = true
    }
  }

  return {
    ok: true,
    date,
    start: want.start,
    end: want.end,
    startAt: toInstant(date, want.start),
    endAt: toInstant(date, want.end),
    text: formatSlot(date, want.start, want.end),
    dateKey: fold(`${date.d} ${MONTHS[date.m - 1]}`),
    hoursChecked: open !== null,
    clipped,
  }
}

// "31 Ekim 2026 Cumartesi, 13:00–18:00" from stored instants (prompt list).
export function formatStoredSlot(startIso: string, endIso: string): string {
  const s = istanbulParts(new Date(startIso))
  const e = istanbulParts(new Date(endIso))
  const sameDay = s.y === e.y && s.m === e.m && s.d === e.d
  const date: LocalDate = { y: s.y, m: s.m, d: s.d }
  return formatSlot(date, s.minutes, sameDay ? e.minutes : e.minutes + 1440)
}
