import { GRAPH_API_VERSION } from './whatsapp.ts'

export interface GraphConfig {
  token: string
  phoneNumberId: string
  fetch?: typeof fetch
}

// Carries only the HTTP status and Meta's error code. The response body is
// never copied into the message: it can contain the customer's phone number.
export class GraphError extends Error {
  status: number
  code: number | null
  constructor(status: number, code: number | null) {
    super(`WhatsApp Graph API error (status ${status}, code ${code ?? 'unknown'})`)
    this.name = 'GraphError'
    this.status = status
    this.code = code
  }
}

async function post(cfg: GraphConfig, payload: unknown): Promise<void> {
  const doFetch = cfg.fetch ?? fetch
  let res: Response
  try {
    res = await doFetch(`https://graph.facebook.com/${GRAPH_API_VERSION}/${cfg.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    // Timeout or network failure: the original error is dropped on purpose
    // (it may echo the request URL or body); status 0 means no HTTP response.
    throw new GraphError(0, null)
  }
  if (res.ok) {
    await res.body?.cancel()
    return
  }
  let code: number | null = null
  try {
    const body: unknown = await res.json()
    if (typeof body === 'object' && body !== null && 'error' in body) {
      const err = (body as { error: unknown }).error
      if (typeof err === 'object' && err !== null && 'code' in err) {
        const c = (err as { code: unknown }).code
        if (typeof c === 'number') code = c
      }
    }
  } catch { /* unparseable body: code stays null */ }
  throw new GraphError(res.status, code)
}

export function sendText(cfg: GraphConfig, to: string, text: string): Promise<void> {
  return post(cfg, { messaging_product: 'whatsapp', to, type: 'text', text: { body: text, preview_url: false } })
}

export function markReadTyping(cfg: GraphConfig, wamid: string): Promise<void> {
  return post(cfg, { messaging_product: 'whatsapp', status: 'read', message_id: wamid, typing_indicator: { type: 'text' } })
}
