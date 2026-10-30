// Appointment requests (Tool Use v0.2). The bot never books: it collects the
// service, the preferred day and time, name and phone, and passes a REQUEST
// on; the business calls the customer to confirm. Two tools:
//   - randevu_zamani_kontrol_et: the customer's words ("yarın", "öğleden
//     sonra") → the real date and range, checked against the opening hours
//     (hours.ts resolveSlot). The model puts that date in its summary.
//   - randevu_talebi_olustur: after the summary + KVKK sentence + explicit yes.
//     The server resolves the slot again (same rules), and accepts it only if
//     the contact-request checks pass (leads.ts confirmedCustomer: name and
//     phone in the customer's own messages, shown in the summary, explicit yes)
//     and the summary showed that date. Same table, panel and per-conversation
//     limit as contact requests (leads.ts saveLead).

import type { SupabaseClient } from 'npm:@supabase/supabase-js'
import { type BusinessHours, resolveSlot } from './hours.ts'
import { confirmedCustomer, type LeadContext, MAX_NOTE_CHARS, saveLead, str, type ToolOutcome } from './leads.ts'

export const APPOINTMENT_CHECK_TOOL_NAME = 'randevu_zamani_kontrol_et'
export const APPOINTMENT_TOOL_NAME = 'randevu_talebi_olustur'
const MAX_SERVICE_CHARS = 100

const DAY_FIELD = { type: 'string', description: 'Müşterinin istediği gün, müşterinin kendi ifadesiyle (ör. "yarın", "cumartesi", "5 Kasım")' }
const TIME_FIELD = { type: 'string', description: 'Müşterinin istediği saat veya aralık, müşterinin kendi ifadesiyle (ör. "öğleden sonra", "14:00", "14-16 arası", "fark etmez")' }

export const APPOINTMENT_CHECK_TOOL = {
  name: APPOINTMENT_CHECK_TOOL_NAME,
  description:
    'Müşterinin istediği gün ve saati gerçek tarihe ve saat aralığına çevirir ve işletmenin çalışma saatlerine uyup uymadığını kontrol eder. Müşteri randevu için gün ve saat söylediğinde, özet göstermeden önce çağır. Tarihi kendin hesaplama; bu aracın döndürdüğü tarihi kullan. Hiçbir şey kaydetmez.',
  input_schema: {
    type: 'object' as const,
    properties: { day: DAY_FIELD, time: TIME_FIELD },
    required: ['day', 'time'],
  },
}

export const APPOINTMENT_TOOL = {
  name: APPOINTMENT_TOOL_NAME,
  description:
    'Müşterinin randevu TALEBİNİ işletmeye iletir; randevuyu kesinleştirmez, işletme müşteriyi arayıp onaylar. YALNIZCA müşteri; hizmet, tarih/saat, ad ve telefon özetini ve aydınlatma cümlesini gördükten sonra açıkça onay verdiyse çağır. Ad ve telefon müşterinin kendi mesajlarında yazdığı şekliyle olmalı; gün ve saat, özetteki zamanı veren müşteri ifadeleriyle aynı olmalı.',
  input_schema: {
    type: 'object' as const,
    properties: {
      service: { type: 'string', description: 'İstenen hizmet (bilgi tabanında geçen adıyla)' },
      day: DAY_FIELD,
      time: TIME_FIELD,
      name: { type: 'string', description: 'Müşterinin adı (müşterinin yazdığı şekliyle)' },
      phone: { type: 'string', description: 'Müşterinin telefon numarası' },
      note: { type: 'string', description: 'Varsa müşterinin kısa notu' },
    },
    required: ['service', 'day', 'time', 'name', 'phone'],
  },
}

const field = (input: unknown, key: string) =>
  str(((input && typeof input === 'object' ? input : {}) as Record<string, unknown>)[key])

// Never saves anything.
export function checkAppointmentTime(input: unknown, now: Date, hours: BusinessHours | null): ToolOutcome {
  const slot = resolveSlot(field(input, 'day'), field(input, 'time'), now, hours)
  if (!slot.ok) return { ok: false, message: slot.reason }
  const notes = [
    slot.hoursChecked ? 'çalışma saatleri içinde' : 'işletme çalışma saatlerini tanımlamadı, uygunluğu işletme kontrol edecek',
    slot.clipped ? 'aralık çalışma saatlerine / şu anki saate göre daraltıldı' : '',
  ].filter(Boolean)
  return {
    ok: true,
    message: `İstenen zaman: ${slot.text} (${notes.join('; ')}).${hours?.note ? ` İşletmenin notu: "${hours.note}" — bu tarih notun kapsamındaysa müşteriye söyle.` : ''} Özette tarihi tam olarak böyle yaz. Bu bir kontrol; henüz hiçbir şey kaydedilmedi.`,
  }
}

export type AppointmentCheck =
  | { ok: true; row: Record<string, unknown> & { kind: 'appointment' }; slotText: string }
  | { ok: false; reason: string }

// Pure: everything checked before an appointment request is written.
export function validateAppointment(
  input: unknown,
  ctx: LeadContext,
  businessName: string,
  now: Date,
  hours: BusinessHours | null,
): AppointmentCheck {
  const service = field(input, 'service').slice(0, MAX_SERVICE_CHARS)
  if (!service) return { ok: false, reason: 'Kaydedilmedi: hangi hizmet için randevu istendiği eksik. Müşteriye sor.' }
  if (!field(input, 'phone')) return { ok: false, reason: 'Kaydedilmedi: randevu talebi için telefon numarası gerekli. Müşteriye sor.' }
  const slot = resolveSlot(field(input, 'day'), field(input, 'time'), now, hours)
  if (!slot.ok) return { ok: false, reason: `Kaydedilmedi: ${slot.reason}` }
  const customer = confirmedCustomer(
    { name: field(input, 'name'), phone: field(input, 'phone') },
    ctx,
    businessName,
    [{
      text: slot.dateKey,
      missing: `Kaydedilmedi: özetinde istenen tarih (${slot.text}) yoktu. Önce ${APPOINTMENT_CHECK_TOOL_NAME} ile zamanı kontrol et, özeti bu tarihle yeniden göster ve onay iste. Talebin iletildiğini söyleme.`,
    }],
  )
  if (!customer.ok) return customer
  const note = field(input, 'note').slice(0, MAX_NOTE_CHARS) || null
  return {
    ok: true,
    slotText: slot.text,
    row: {
      kind: 'appointment',
      name: customer.name,
      phone: customer.phone,
      email: null,
      service,
      preferred_start: slot.startAt.toISOString(),
      preferred_end: slot.endAt.toISOString(),
      note,
    },
  }
}

// Never throws: runs as the tool, its message goes back to the model.
export function createAppointment(
  client: SupabaseClient,
  botId: string,
  conversationId: string,
  input: unknown,
  ctx: LeadContext,
  businessName: string,
  now: Date,
  hours: BusinessHours | null,
): Promise<ToolOutcome> {
  const check = validateAppointment(input, ctx, businessName, now, hours)
  if (!check.ok) return Promise.resolve({ ok: false, message: check.reason })
  return saveLead(
    client,
    conversationId,
    { bot_id: botId, ...check.row },
    `Randevu talebi kaydedildi ve işletmeye iletildi (istenen zaman: ${check.slotText}). Randevu henüz kesin değil: işletme müşteriyi arayıp uygunluğu onaylayacak. Müşteriye bunu söyle.`,
  )
}
