import { CapacitorHttp } from '@capacitor/core'
import { netError, type Http } from '../data/http'
import { cookiePairs } from './cookies'
import { KandleNative } from './native'

/** Requests to the paired PC: whoever sits at its address answers, so our own native code counts bytes and time (PcPost.java). */
export const pcHttp: Http = async (url, init) => {
  const { data } = await KandleNative.pcPost({ url, body: init.body ?? '', timeoutMs: init.timeoutMs, maxBytes: init.maxBytes! }).catch((e: { message?: string; code?: string }) => {
    throw netError(e.message ?? '', e.code)
  })
  const text = data ?? ''
  // Capacitor leaves a null out of the answer.
  const ok = data != null
  return { status: ok ? 200 : 0, ok, text: async () => text, json: async () => JSON.parse(text), setCookies: [] }
}

/** Stock requests on the phone (init.maxBytes does not apply here): native HTTP, so User-Agent/Cookie headers work and CORS does not apply. */
export const capHttp: Http = async (url, init) => {
  // CapacitorHttp serializes objects itself by the content type. Parsed outside the try: a bad body is no network error.
  const data = init.body === undefined ? undefined : JSON.parse(init.body)
  let res
  try {
    res = await CapacitorHttp.request({
      url,
      method: init.method ?? 'GET',
      headers: init.headers,
      data,
      connectTimeout: init.timeoutMs,
      readTimeout: init.timeoutMs,
      disableRedirects: init.redirect === 'manual',
      responseType: 'text'
    })
  } catch (e) {
    const err = e as { message?: string; code?: string }
    throw netError(err.message ?? '', err.code)
  }
  const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? '')
  const header = Object.entries(res.headers ?? {}).find(([k]) => k.toLowerCase() === 'set-cookie')?.[1]
  return {
    status: res.status,
    ok: res.status >= 200 && res.status < 300,
    text: async () => text,
    json: async () => JSON.parse(text),
    setCookies: cookiePairs(header)
  }
}
