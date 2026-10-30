// Which tools a bot gets and how they run, shared by chat and public-chat.
// New tool: definition + server-side validation in its own module, then add
// it here (AGENTS.md → Tool Use).

import type Anthropic from 'npm:@anthropic-ai/sdk'
import type { SupabaseClient } from 'npm:@supabase/supabase-js'
import {
  APPOINTMENT_CHECK_TOOL,
  APPOINTMENT_CHECK_TOOL_NAME,
  APPOINTMENT_TOOL,
  APPOINTMENT_TOOL_NAME,
  checkAppointmentTime,
  createAppointment,
} from './appointments.ts'
import type { BusinessHours } from './hours.ts'
import { createLead, LEAD_TOOL, LEAD_TOOL_NAME, type LeadContext, type ToolOutcome } from './leads.ts'

export interface ToolSettings {
  name: string
  lead_capture_enabled: boolean
  appointment_capture_enabled: boolean
}

export function botTools(bot: ToolSettings): Anthropic.Tool[] {
  return [
    ...(bot.lead_capture_enabled ? [LEAD_TOOL] : []),
    ...(bot.appointment_capture_enabled ? [APPOINTMENT_CHECK_TOOL, APPOINTMENT_TOOL] : []),
  ]
}

export function toolRunner(
  client: SupabaseClient,
  bot: ToolSettings,
  botId: string,
  conversationId: string,
  ctx: LeadContext,
  now: Date,
  hours: BusinessHours | null,
): (name: string, input: unknown) => Promise<ToolOutcome> {
  return (name, input) => {
    if (name === LEAD_TOOL_NAME && bot.lead_capture_enabled) {
      return createLead(client, botId, conversationId, input, ctx, bot.name)
    }
    if (name === APPOINTMENT_CHECK_TOOL_NAME && bot.appointment_capture_enabled) {
      return Promise.resolve(checkAppointmentTime(input, now, hours))
    }
    if (name === APPOINTMENT_TOOL_NAME && bot.appointment_capture_enabled) {
      return createAppointment(client, botId, conversationId, input, ctx, bot.name, now, hours)
    }
    return Promise.resolve({ ok: false, message: 'Bilinmeyen araç' })
  }
}
