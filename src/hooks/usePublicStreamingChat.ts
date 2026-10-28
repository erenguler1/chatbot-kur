import { useCallback, useState } from 'react'
import { WIDGET_ERROR_MESSAGE, widgetErrorMessage } from '../lib/widgetError'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string

interface StreamTokens {
  input_tokens: number
  output_tokens: number
}

interface StartStreamParams {
  botId: string
  sessionId: string
  userMessage: string
}

interface UsePublicStreamingChatResult {
  isStreaming: boolean
  streamingText: string
  error: string | null
  tokens: StreamTokens | null
  startStream: (params: StartStreamParams) => Promise<void>
  reset: () => void
}

export function usePublicStreamingChat(): UsePublicStreamingChatResult {
  const [isStreaming, setIsStreaming] = useState<boolean>(false)
  const [streamingText, setStreamingText] = useState<string>('')
  const [error, setError] = useState<string | null>(null)
  const [tokens, setTokens] = useState<StreamTokens | null>(null)

  const reset = useCallback(() => {
    setStreamingText('')
    setError(null)
    setTokens(null)
  }, [])

  const startStream = useCallback(
    async ({ botId, sessionId, userMessage }: StartStreamParams) => {
      setIsStreaming(true)
      setStreamingText('')
      setError(null)
      setTokens(null)

      try {
        const response = await fetch(
          `${SUPABASE_URL}/functions/v1/public-chat`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              apikey: SUPABASE_ANON_KEY,
            },
            body: JSON.stringify({ botId, sessionId, userMessage }),
          },
        )

        if (!response.ok) {
          const errorBody: unknown = await response.json().catch(() => null)
          setError(widgetErrorMessage(response.status, errorBody))
          return
        }

        if (!response.body) {
          throw new Error('no stream')
        }

        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''

        while (true) {
          const { done, value } = await reader.read()
          if (done) break

          buffer += decoder.decode(value, { stream: true })

          const events = buffer.split('\n\n')
          buffer = events.pop() ?? ''

          for (const event of events) {
            const line = event.trim()
            if (!line.startsWith('data:')) continue

            const jsonStr = line.slice(5).trim()
            if (!jsonStr) continue

            let payload: unknown
            try {
              payload = JSON.parse(jsonStr)
            } catch {
              continue
            }

            if (typeof payload !== 'object' || payload === null) continue
            const data = payload as Record<string, unknown>

            if (data.type === 'chunk' && typeof data.text === 'string') {
              const chunkText = data.text
              setStreamingText((prev) => prev + chunkText)
            } else if (data.type === 'done') {
              const inputTokens =
                typeof data.input_tokens === 'number' ? data.input_tokens : 0
              const outputTokens =
                typeof data.output_tokens === 'number' ? data.output_tokens : 0
              setTokens({
                input_tokens: inputTokens,
                output_tokens: outputTokens,
              })
            } else if (data.type === 'error') {
              // The detail is in the function log; the customer gets the fixed sentence.
              throw new Error('stream error')
            }
          }
        }
      } catch {
        setError(WIDGET_ERROR_MESSAGE)
      } finally {
        setIsStreaming(false)
      }
    },
    [],
  )

  return { isStreaming, streamingText, error, tokens, startStream, reset }
}
