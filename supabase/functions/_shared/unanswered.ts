// Unanswered questions (RAG v0.3): when the bot replies with its no-match
// message, chat / public-chat store the question text only, with personal
// data masked, grouped by meaning. Retention (90 days) is a pg_cron job
// (migration 020).

import type { SupabaseClient } from 'npm:@supabase/supabase-js'
import { getEmbeddings } from './voyage.ts'

const MAX_QUESTION_CHARS = 500

// The prompt asks for no_match_message verbatim, optionally after a short
// greeting ("Merhaba! 😊"). Only that counts: the message itself, starting
// within the first MAX_LEAD_IN characters. A word-overlap match (v0.3) also hit
// real answers whose sign-off shares words with the message ("Başka bir
// sorunuz varsa yardımcı olmaktan…"): their sources were hidden and the
// question was logged as unanswered.
const MAX_LEAD_IN = 60

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

export function isNoMatchAnswer(answer: string, noMatchMessage: string): boolean {
  const msg = squash(noMatchMessage)
  if (msg.length === 0) return false
  const at = squash(answer).indexOf(msg)
  return at >= 0 && at <= MAX_LEAD_IN
}

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu
const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/gi
// Runs of digits with the separators people type in numbers: "0532 123 45 67",
// "+90 (212) 555-12-12", "4111-1111-1111-1111".
const DIGIT_RUN = /\+?\(?\d[\d\s().-]*\d/g

function maskDigits(run: string): string {
  const digits = run.replace(/\D/g, '')
  if (digits.length < 10) return run
  if (/^\+?\(?(90|0)/.test(run.trim()) || (digits.length === 10 && digits.startsWith('5'))) {
    if (digits.length <= 13) return '[telefon]'
  }
  if (digits.length === 11 && /^[1-9]/.test(digits)) return '[kimlik no]'
  if (digits.length >= 13 && digits.length <= 19) return '[kart no]'
  return '[numara]'
}

export function maskPersonalData(text: string): string {
  return text
    .replace(EMAIL, '[e-posta]')
    .replace(IBAN, (m) => (/\d{10}/.test(m.replace(/\s/g, '')) ? '[IBAN]' : m))
    .replace(DIGIT_RUN, (run) => {
      // Keep trailing whitespace the run swallowed out of the replacement.
      const trimmed = run.trimEnd()
      return maskDigits(trimmed) + run.slice(trimmed.length)
    })
}

type Embed = (texts: string[], inputType: 'query') => Promise<number[][]>

// Never throws: a failed write must not break the chat reply. The embedding
// groups the question with similar open ones (record_unanswered_question,
// migration 021) and is always computed from the MASKED text, so no personal
// data is encoded in what we store. The retrieval embedding (of the raw
// question) is reused only when masking changed nothing, i.e. same input.
export async function recordUnanswered(
  client: SupabaseClient,
  botId: string,
  question: string,
  rawQueryEmbedding?: number[],
  embed: Embed = getEmbeddings,
): Promise<void> {
  const normalized = question.replace(/\s+/g, ' ').trim().slice(0, MAX_QUESTION_CHARS)
  const masked = maskPersonalData(question).replace(/\s+/g, ' ').trim().slice(0, MAX_QUESTION_CHARS)
  if (!masked) return
  try {
    let embedding: number[] | null = masked === normalized && rawQueryEmbedding ? rawQueryEmbedding : null
    if (!embedding) {
      embedding = await embed([masked], 'query').then(([e]) => e).catch(() => null)
    }
    const { error } = await client.rpc('record_unanswered_question', {
      p_bot_id: botId,
      p_question: masked,
      p_embedding: embedding,
    })
    if (error) console.error('unanswered question not saved:', error.message)
  } catch (err) {
    console.error('unanswered question not saved:', err)
  }
}
