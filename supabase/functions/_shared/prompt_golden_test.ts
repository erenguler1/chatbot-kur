// Golden system prompts for the web channel: buildSystemPrompt's output must
// stay byte-for-byte the same (public-chat → _shared/turn.ts move, WhatsApp).
// Regenerate on purpose only: UPDATE_GOLDEN=1 deno test -A _shared/prompt_golden_test.ts
// (text imports: plain `deno test _shared/` needs no read permission; a new
// case needs its file to exist before the module loads).

import { assertEquals } from 'jsr:@std/assert@1'
import { type Bot, buildSystemPrompt, type QAPair } from './prompt.ts'
import type { RetrievalResult } from './retrieval.ts'
import goldenWeb from './testdata/prompt-web.golden.txt' with { type: 'text' }
import goldenToolsOff from './testdata/prompt-web-tools-off.golden.txt' with { type: 'text' }
import goldenNoDocuments from './testdata/prompt-web-no-documents.golden.txt' with { type: 'text' }

const bot: Bot = {
  id: '00000000-0000-4000-8000-000000000001',
  user_id: '00000000-0000-4000-8000-000000000002',
  name: 'Makas Kuaför',
  description: 'Kadıköy’de kadın ve erkek kuaförü',
  business_type: 'hair_barber',
  welcome_message: 'Merhaba! Size nasıl yardımcı olabilirim?',
  no_match_message: 'Bu konuda bilgim yok, salonu arayabilirsiniz.',
  tone: 'friendly',
  brand_color: '#7c3aed',
  widget_position: 'bottom_right',
  status: 'active',
  lead_capture_enabled: true,
  appointment_capture_enabled: true,
  business_hours: {
    days: [
      { open: '09:00', close: '19:00' },
      { open: '09:00', close: '19:00' },
      { open: '09:00', close: '19:00' },
      { open: '09:00', close: '19:00' },
      { open: '09:00', close: '20:00' },
      { open: '10:00', close: '17:00' },
      null,
    ],
    note: '29 Ekim Cumhuriyet Bayramı’nda kapalıyız.',
  },
  contact_phone: '0216 555 12 12',
  contact_email: 'info@makaskuafor.test',
  contact_address: 'Moda Cad. No: 5, Kadıköy',
  contact_whatsapp: '+90 532 000 00 00',
  created_at: '2026-10-01T10:00:00Z',
  updated_at: '2026-10-01T10:00:00Z',
  deleted_at: null,
}

const qaPairs = [
  { question: 'Erkek saç kesimi ne kadar?', answer: '450 TL' },
  { question: 'Kart geçiyor mu?', answer: 'Evet, tüm kartlar geçer.' },
].map((qa, i): QAPair => ({
  id: `qa-${i}`,
  bot_id: bot.id,
  sort_order: i,
  created_at: '2026-10-01T10:00:00Z',
  updated_at: '2026-10-01T10:00:00Z',
  deleted_at: null,
  ...qa,
}))

const withDocument: RetrievalResult = {
  chunks: [{
    id: 'chunk-1',
    content: 'Makas Kuaför › Kadın\nFön 300 TL. Boya 1.200 TL’den başlar.',
    source_name: 'fiyatlar.pdf',
    chunk_index: 0,
    similarity: 0.62,
  }],
  hasDocuments: true,
  ms: 0,
  scores: [0.62],
}

const noDocuments: RetrievalResult = { chunks: [], hasDocuments: false, ms: 0, scores: [] }

// Saturday 31 October 2026, 12:00 Istanbul.
const NOW = new Date('2026-10-31T09:00:00Z')

const cases: Array<[string, string, () => string]> = [
  ['prompt-web', goldenWeb, () => buildSystemPrompt(bot, qaPairs, withDocument, [], NOW)],
  [
    'prompt-web-tools-off',
    goldenToolsOff,
    () => buildSystemPrompt({ ...bot, lead_capture_enabled: false, appointment_capture_enabled: false }, qaPairs, withDocument, [], NOW),
  ],
  ['prompt-web-no-documents', goldenNoDocuments, () => buildSystemPrompt(bot, qaPairs, noDocuments, [], NOW)],
]

const update = (() => {
  try {
    return Deno.env.get('UPDATE_GOLDEN') === '1'
  } catch {
    return false // no env permission: compare only
  }
})()

for (const [name, golden, build] of cases) {
  Deno.test(`golden: ${name}`, async () => {
    const actual = build()
    if (update) {
      await Deno.writeTextFile(new URL(`./testdata/${name}.golden.txt`, import.meta.url), actual)
      return
    }
    assertEquals(actual, golden)
  })
}
