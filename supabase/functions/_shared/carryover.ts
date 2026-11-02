// What earlier replies were based on, carried into the next turn (migration
// 027). Retrieval runs on the current message only; without this the prompt
// held the bot's earlier answers but not the chunks they came from, and the
// model took its own correct answers for made-up ones and retracted them.
// Shared by chat, public-chat (turn.ts) and the WhatsApp webhook (turn.ts).

import type { SupabaseClient } from 'npm:@supabase/supabase-js'
import { APPOINTMENT_CHECK_TOOL_NAME } from './appointments.ts'

// Sources of the last N assistant replies, at most this many extra chunks.
export const CARRIED_REPLIES = 3
export const MAX_CARRIED_CHUNKS = 6

// Read-only tools whose result stays true later in the conversation. Request
// tools are left out: which requests were sent comes from the leads table
// (conversationLeads), the only authority on that.
const CARRIED_TOOLS = new Set([APPOINTMENT_CHECK_TOOL_NAME])

export const HISTORY_COLUMNS = 'role, content, source_chunk_ids, tool_results'

export interface StoredToolResult {
  name: string
  ok: boolean
  message: string
}

export interface CarriedChunk {
  id: string
  content: string
  source_name: string | null
}

interface HistoryRow {
  role: 'user' | 'assistant'
  source_chunk_ids?: string[] | null
  tool_results?: unknown
}

const isToolResult = (v: unknown): v is StoredToolResult =>
  typeof v === 'object' && v !== null &&
  typeof (v as StoredToolResult).name === 'string' &&
  typeof (v as StoredToolResult).ok === 'boolean' &&
  typeof (v as StoredToolResult).message === 'string'

// History oldest first. Chunk ids: newest reply first, without duplicates;
// tool results: oldest first (the order they happened in).
export function recentContext(history: HistoryRow[]): { chunkIds: string[]; toolResults: StoredToolResult[] } {
  const replies = history.filter((m) => m.role === 'assistant').slice(-CARRIED_REPLIES)
  const chunkIds: string[] = []
  for (const m of [...replies].reverse()) {
    for (const id of m.source_chunk_ids ?? []) if (!chunkIds.includes(id)) chunkIds.push(id)
  }
  const toolResults = replies.flatMap((m) =>
    Array.isArray(m.tool_results) ? m.tool_results.filter(isToolResult).map(({ name, ok, message }) => ({ name, ok, message })) : []
  )
  return { chunkIds, toolResults }
}

// The bot's live chunks with these ids (deleted documents drop out). The bot
// filter matters in public-chat (service_role). Never throws: on failure the
// turn goes on with the new search only.
export async function loadChunks(supabase: SupabaseClient, botId: string, ids: string[]): Promise<CarriedChunk[]> {
  if (ids.length === 0) return []
  const { data, error } = await supabase
    .from('documents')
    .select('id, content, source_name')
    .eq('bot_id', botId)
    .is('deleted_at', null)
    .in('id', ids.slice(0, CARRIED_REPLIES * 5))
  if (error) {
    console.error('Carried chunks failed:', error)
    return []
  }
  return (data ?? []) as CarriedChunk[]
}

// In `ids` order, minus what the new search already found, capped.
export function carriedChunks(ids: string[], loaded: CarriedChunk[], fresh: Array<{ id: string }>): CarriedChunk[] {
  const freshIds = new Set(fresh.map((c) => c.id))
  const byId = new Map(loaded.map((c) => [c.id, c]))
  return ids
    .filter((id) => !freshIds.has(id))
    .map((id) => byId.get(id))
    .filter((c): c is CarriedChunk => c !== undefined)
    .slice(0, MAX_CARRIED_CHUNKS)
}

// Only the new search's chunks are stored, so carried ones fall out after
// CARRIED_REPLIES replies instead of being passed on forever. Unlike
// messages.sources they are kept on a no-match reply too: the model saw them,
// and such a reply often adds a document fact after the no-match sentence
// (measured: "bilmiyorum … ama hafta sonu kahvaltı 09–14" was retracted in
// the next turn when its chunk was not carried). None on a refusal.
export function chunkIdsToStore(chunks: Array<{ id: string }>, refused: boolean): string[] | null {
  if (refused || chunks.length === 0) return null
  return chunks.map((c) => c.id)
}

export function toolResultsToStore(calls: Array<{ name: string; ok: boolean; message: string }>): StoredToolResult[] | null {
  const kept = calls.filter((c) => CARRIED_TOOLS.has(c.name)).map(({ name, ok, message }) => ({ name, ok, message }))
  return kept.length > 0 ? kept : null
}
