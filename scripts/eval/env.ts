// Shared setup for the chat-model measurements (see README.md). Reads the test
// users written by scripts/test-users.sh (gitignored); never real accounts.
const root = new URL('../../', import.meta.url).pathname

export const env: Record<string, string> = Object.fromEntries(
  Deno.readTextFileSync(`${root}scripts/.test-users.env`).trim().split('\n')
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
)
export const SUPABASE_URL = 'https://ddsaqzfjcisakwfambmv.supabase.co'
// Test user A (scripts/test-users.sh naming); owns the eval bots and bot A.
export const TEST_USER_A = 'test-rag-a@chatbotkur.test'
// Function names: point at a temporary copy (e.g. CHAT_FN=chat-test) to
// measure a change before it reaches customers.
export const CHAT_FN = Deno.env.get('CHAT_FN') ?? 'chat'
export const PUBLIC_FN = Deno.env.get('PUBLIC_FN') ?? 'public-chat'

// Results and the eval bot ids live next to the scripts, gitignored.
export const resultFile = (name: string) => {
  Deno.mkdirSync(new URL('./results/', import.meta.url), { recursive: true })
  return new URL(`./results/${name}`, import.meta.url)
}

// One measurement run's outputs: results/runs/<EVAL_RUN>/ (e.g. 2026-10-31-pre). Required, so
// a leftover file from another run can never make e2e treat questions as already done.
export const runFile = (name: string) => {
  const run = Deno.env.get('EVAL_RUN')
  if (!run || !/^[\w.-]+$/.test(run)) throw new Error('set EVAL_RUN=<date>-<pre|post> (results/runs/<EVAL_RUN>/)')
  Deno.mkdirSync(new URL(`./results/runs/${run}/`, import.meta.url), { recursive: true })
  return new URL(`./results/runs/${run}/${name}`, import.meta.url)
}

export async function ownerToken(): Promise<string> {
  const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: env.ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: TEST_USER_A, password: env.PW }),
  })
  const body = await r.json()
  if (!body.access_token) throw new Error(`login failed: ${r.status}`)
  return body.access_token
}
