export type LeadStatus = 'new' | 'contacted' | 'closed'

export type LeadKind = 'contact' | 'appointment'

export interface Lead {
  id: string
  bot_id: string
  conversation_id: string | null
  name: string
  phone: string | null
  email: string | null
  note: string | null
  kind: LeadKind
  // Appointment requests: the service and the real requested range (server-resolved).
  service: string | null
  preferred_start: string | null
  preferred_end: string | null
  status: LeadStatus
  // Where the request came from (migration 026; copied from the conversation).
  channel: 'web' | 'whatsapp'
  created_at: string
}
