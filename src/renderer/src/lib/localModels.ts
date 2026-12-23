import { useEffect, useState } from 'react'
import { SERVER_URL_RE, type ProviderId } from '../../../shared/agents'

/** Models the local server (Ollama or LM Studio) at `url` offers; undefined while asking (or for a cloud provider), null without an answer. */
export function useLocalModels(provider: ProviderId, url: string): string[] | null | undefined {
  // Kept with what was asked: after switching provider or address the old list never shows.
  const [answer, setAnswer] = useState<{ asked: string; models: string[] | null } | null>(null)
  const asked = `${provider}|${url}`
  useEffect(() => {
    if ((provider !== 'ollama' && provider !== 'lmstudio') || !SERVER_URL_RE.test(url)) return
    // Waits while the address is being typed.
    const timer = setTimeout(() => window.api.agents.localModels(provider, url).then((models) => setAnswer({ asked, models })), 400)
    return () => clearTimeout(timer)
  }, [provider, url, asked])
  return answer?.asked === asked ? answer.models : undefined
}
