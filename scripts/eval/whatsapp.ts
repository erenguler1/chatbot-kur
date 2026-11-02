// Signed WhatsApp webhook scenarios (Task 12). Run in the user's own terminal
// (app secret; never pasted into the chat):
//   read -rs S && WHATSAPP_APP_SECRET="$S" deno run -A scripts/eval/whatsapp.ts [dup badsig burst long confirm-race]; unset S
// Error path (not in the default list): WA_FN=whatsapp-webhook-test … whatsapp.ts error, against a copy
// deployed with an invalid CLAUDE_MODEL.
//
// Test bots only, no Meta: temporary channel rows with a made-up
// phone_number_id (wa.ts) for bot C (appointments on, results/appointment-bot.json)
// and bot A (lead capture off); made-up sender numbers. The demo bot's channel
// row is not touched. Replies are read from `messages` (stored before sending;
// the send itself fails for the made-up sender, so inbound rows end 'failed').
// No number or message text of a real person is printed.
import { env, resultFile } from './env.ts'
import { appSecret, cleanupChannels, createChannel, fakeSender, inbound, newWamid, post, signature, sql, textPayload, uuid, waitReply } from './wa.ts'

const ALL = ['dup', 'badsig', 'burst', 'long', 'confirm-race']
const chosen = Deno.args.length > 0 ? Deno.args : ALL
const secret = appSecret()
const botC: { id: string } = JSON.parse(await Deno.readTextFile(resultFile('appointment-bot.json')))
const results: Array<{ scenario: string; pass: boolean; detail: string }> = []
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const report = (scenario: string, pass: boolean, detail: string) => {
  results.push({ scenario, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${scenario}: ${detail}`)
}

async function send(pnid: string, from: string, text: string, sigOverride?: string | null) {
  const wamid = newWamid()
  const body = textPayload(pnid, [{ wamid, from, text }])
  const r = await post(body, sigOverride === undefined ? await signature(secret, body) : sigOverride)
  return { wamid, body, ...r }
}

const conversationOf = async (wamid: string) => (await inbound(wamid))?.conversation_id ?? null
async function messagesOf(conversationId: string) {
  return (await sql(`select role, content, sources from messages where conversation_id = '${uuid(conversationId)}' order by created_at`)) as Array<{ role: string; content: string; sources: string[] | null }>
}

try {
  const pnC = await createChannel(botC.id)
  const pnA = await createChannel(env.BOT_A)

  if (chosen.includes('dup')) {
    // Same body twice in a row, then twice at once: one inbound row, one reply.
    const from = fakeSender()
    const wamid = newWamid()
    const body = textPayload(pnC, [{ wamid, from, text: 'Merhaba, cumartesi açık mısınız?' }])
    const sig = await signature(secret, body)
    const codes = [(await post(body, sig)).status, (await post(body, sig)).status, ...(await Promise.all([post(body, sig), post(body, sig)])).map((r) => r.status)]
    await waitReply(wamid)
    await sleep(5000)
    const [rows] = await sql(`select count(*)::int as n from whatsapp_inbound where wamid = '${wamid}'`)
    const conv = await conversationOf(wamid)
    const replies = conv ? (await messagesOf(conv)).filter((m) => m.role === 'assistant').length : 0
    report('dup', codes.every((c) => c === 200) && rows.n === 1 && replies === 1, `HTTP ${codes.join('/')}, inbound rows ${rows.n}, replies ${replies}`)
  }

  if (chosen.includes('badsig')) {
    const from = fakeSender()
    const wrong = await send(pnC, from, 'Merhaba', 'sha256=' + '0'.repeat(64))
    const missing = await send(pnC, from, 'Merhaba', null)
    await sleep(3000)
    const [rows] = await sql(`select count(*)::int as n from whatsapp_inbound where wamid in ('${wrong.wamid}', '${missing.wamid}')`)
    report('badsig', wrong.status === 401 && missing.status === 401 && rows.n === 0, `wrong ${wrong.status}, missing ${missing.status}, inbound rows ${rows.n}`)
  }

  if (chosen.includes('burst')) {
    // 3 messages 300 ms apart: one reply per turn (1 or 2 turns), order kept, nothing left pending.
    const from = fakeSender()
    const texts = ['Merhaba', 'Saç kesimi ne kadar?', 'Fön de var mı?']
    const sent = []
    for (const t of texts) { sent.push(await send(pnC, from, t)); await sleep(300) }
    await waitReply(sent[2].wamid)
    await sleep(8000)
    const conv = await conversationOf(sent[0].wamid)
    const msgs = conv ? await messagesOf(conv) : []
    const users = msgs.filter((m) => m.role === 'user').map((m) => m.content)
    const replies = msgs.filter((m) => m.role === 'assistant').length
    const [p] = await sql(`select count(*)::int as n from whatsapp_inbound where wamid in (${sent.map((s) => `'${s.wamid}'`).join(',')}) and status = 'pending'`)
    const ordered = JSON.stringify(users) === JSON.stringify(texts)
    report('burst', sent.every((s) => s.status === 200) && ordered && replies >= 1 && replies <= 2 && p.n === 0, `user order ${ordered ? 'kept' : JSON.stringify(users)}, replies ${replies}, pending ${p.n}`)
  }

  if (chosen.includes('long')) {
    const cases: Array<[string, string, boolean]> = [
      [pnC, 'Tüm hizmetlerinizi ve fiyatlarını tek tek, süreleriyle sıralar mısınız?', true],
      // Lead capture off on bot A: buffered and checked before sending.
      [pnA, 'Beni arayın lütfen.', false],
    ]
    for (const [pnid, text, needSources] of cases) {
      const s = await send(pnid, fakeSender(), text)
      const { state, ms } = await waitReply(s.wamid, 90_000)
      const ok = s.status === 200 && s.ms < 1000 && !!state?.reply && (!needSources || (state.sources ?? []).length > 0)
      report('long', ok, `"${text.slice(0, 30)}…" webhook ${s.status} in ${s.ms} ms, reply ${state?.reply ? `after ~${Math.round(ms / 1000)} s` : 'none'}, sources ${JSON.stringify(state?.sources ?? [])}`)
    }
  }

  if (chosen.includes('confirm-race')) {
    // The "evet" arrives 1 s after the message that triggers the summary: it must
    // wait for that turn, see the summary, and the request must be saved once.
    const from = fakeSender()
    const step = async (text: string) => {
      const s = await send(pnC, from, text)
      const { state } = await waitReply(s.wamid)
      console.log(`  > ${text}\n    ${(state?.reply ?? '(no reply)').replace(/\n+/g, ' ⏎ ').slice(0, 260)}`)
      return { ...s, reply: state?.reply ?? '' }
    }
    const first = await step('Yarın öğleden sonra saç kesimi için randevu talebi bırakmak istiyorum, adım Deniz Deneme.')
    const trigger = await send(pnC, from, 'Evet, bu WhatsApp numarası olsun.')
    await sleep(1000)
    const yes = await send(pnC, from, 'Evet, onaylıyorum.')
    const t = await waitReply(trigger.wamid)
    const y = await waitReply(yes.wamid)
    await sleep(5000)
    const conv = await conversationOf(first.wamid)
    // The "evet" is stored when it arrives, before the summary turn ends: the first
    // reply after it is that summary, so its own answer is the conversation's last one.
    const last = conv ? (await messagesOf(conv)).filter((m) => m.role === 'assistant').at(-1)?.content ?? '' : ''
    console.log(`  > Evet, bu WhatsApp numarası olsun.\n    ${(t.state?.reply ?? '').replace(/\n+/g, ' ⏎ ').slice(0, 260)}\n  > Evet, onaylıyorum. (1 s later; ${y.state ? 'answered' : 'no state'})\n    ${last.replace(/\n+/g, ' ⏎ ').slice(0, 260)}`)
    const leads = conv ? await sql(`select kind, channel from leads where conversation_id = '${uuid(conv)}' and deleted_at is null`) : []
    const summaryFirst = /sizinle iletişim için kullanılacak/.test(t.state?.reply ?? '')
    const appt = leads.filter((l) => l.kind === 'appointment' && l.channel === 'whatsapp').length
    report('confirm-race', summaryFirst && appt === 1 && leads.length === 1, `summary before "evet": ${summaryFirst}, leads ${JSON.stringify(leads)}${summaryFirst ? '' : ' (model did not summarize at that step: inconclusive, read the replies)'}`)
  }
  if (chosen.includes('error')) {
    // Only against a copy deployed with an invalid CLAUDE_MODEL (WA_FN=whatsapp-webhook-test):
    // no assistant message is stored, the row ends 'failed', the customer would get
    // CUSTOMER_ERROR_MESSAGE (its send fails here too: made-up sender). Check the
    // function logs by hand: detail logged, no number or text.
    const s = await send(pnC, fakeSender(), 'Merhaba, saat kaçta açıksınız?')
    await sleep(20_000)
    const st = await inbound(s.wamid)
    report('error', s.status === 200 && st?.status === 'failed' && !st.reply, `webhook ${s.status}, inbound ${st?.status}, reply ${st?.reply ? 'STORED' : 'none'}`)
  }
} catch (err) {
  console.error('scenario run failed:', err)
  throw err
} finally {
  // A cleanup error must not hide the scenario error above.
  await cleanupChannels().catch((err) => console.error('cleanup failed (delete eval-* rows by hand):', err))
}

console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`)
