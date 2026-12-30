/**
 * Runs one chat completion with streaming and returns the full answer text.
 * Long answers are streamed because the gateway times out non-streaming
 * responses that take minutes. Handles chat-completions and Responses events.
 */
export async function completeText(provider, body, signal) {
  return (await streamText(provider, body, signal)).text
}

/** Total tokens a chat-completions or Responses usage object reports, or null when it is missing. */
function usageTotal(usage) {
  if (!usage || typeof usage !== 'object') return null
  const total = usage.total_tokens ?? ((usage.prompt_tokens ?? usage.input_tokens ?? 0) + (usage.completion_tokens ?? usage.output_tokens ?? 0))
  return Number.isSafeInteger(total) && total > 0 ? total : null
}

/**
 * completeText with each text delta passed to onDelta as it arrives. Also returns the
 * provider's reported token total (null when the stream carried no usage).
 */
export async function streamText(provider, body, signal, onDelta) {
  const response = await provider.completion({ ...body, stream: true }, signal)
  if (!response.ok) throw new Error(`model request failed (${response.status})`)
  // A provider (or a test double) may still answer with plain JSON.
  if (!/event-stream/.test(response.headers.get('content-type') || '')) {
    const data = await response.json()
    const text = String(data.choices?.[0]?.message?.content ?? data.output_text ?? (data.output || []).flatMap(item => item.content || []).map(part => part.text || '').join(''))
    if (text) onDelta?.(text)
    return { text, totalTokens: usageTotal(data.usage) }
  }
  let text = '', buffer = '', totalTokens = null
  const decoder = new TextDecoder()
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (!data || data === '[DONE]') continue
      try {
        const event = JSON.parse(data)
        const delta = event.choices?.[0]?.delta?.content ?? (event.type === 'response.output_text.delta' ? event.delta : '') ?? ''
        if (delta) { text += delta; onDelta?.(delta) }
        totalTokens = usageTotal(event.usage ?? event.response?.usage) ?? totalTokens
      } catch { /* keep-alive or partial line */ }
    }
  }
  return { text, totalTokens }
}

/** The first {...} object in a model answer, tolerating code fences around it. */
export function parseJsonObject(text) {
  return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
}
