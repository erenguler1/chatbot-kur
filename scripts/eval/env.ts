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
