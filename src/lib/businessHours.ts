// Settings form state for bots.business_hours (migration 025; the server
// parses it in supabase/functions/_shared/hours.ts).
import type { BusinessHours } from '../types/bot.ts'

export const DAY_NAMES = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar']
export const MAX_HOURS_NOTE_CHARS = 300

// Form state: every day keeps its times even while closed, so toggling a day
// off and on doesn't lose them.
export interface HoursDraft {
  days: Array<{ open: boolean; from: string; to: string }>
  note: string
}

export function draftFromHours(hours: BusinessHours | null): HoursDraft {
  return {
    days: DAY_NAMES.map((_, i) => {
      const d = hours?.days[i] ?? null
      return d ? { open: true, from: d.open, to: d.close } : { open: false, from: '09:00', to: '18:00' }
    }),
    note: hours?.note ?? '',
  }
}

// null = "not set" (no open day and no note): the bot then uses its knowledge base.
export function hoursFromDraft(draft: HoursDraft): BusinessHours | null {
  const note = draft.note.trim()
  if (!draft.days.some((d) => d.open) && !note) return null
  return {
    days: draft.days.map((d) => (d.open ? { open: d.from, close: d.to } : null)),
    note: note || null,
  }
}

// Turkish error for the first invalid open day, '' if all fine.
export function hoursError(draft: HoursDraft): string {
  const bad = draft.days.findIndex((d) => d.open && (!/^\d{2}:\d{2}$/.test(d.from) || !/^\d{2}:\d{2}$/.test(d.to) || d.from === d.to))
  return bad === -1 ? '' : `${DAY_NAMES[bad]}: açılış ve kapanış saatini gir (aynı olamaz).`
}
