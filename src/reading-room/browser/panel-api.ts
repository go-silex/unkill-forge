import { isRecord } from './panel-wire'

export function panelApi(root: HTMLElement, fetch: typeof globalThis.fetch) {
  return async function call(
    method: string,
    body?: object | null,
    query?: string,
  ): Promise<Record<string, unknown>> {
    const init: RequestInit = {
      method,
      credentials: 'same-origin',
      redirect: 'manual',
      headers: { Accept: 'application/json' },
    }
    if (body) {
      ;(init.headers as Record<string, string>)['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    const failure = (code: string) => Object.assign(new Error(code), { code })
    let response: Response
    try {
      response = await fetch(root.dataset.endpoint + (query || ''), init)
    } catch {
      throw failure('unavailable')
    }
    if (response.type === 'opaqueredirect' || response.status === 401) throw failure('session')
    const data: unknown = await response.json().catch(() => null)
    if (!response.ok || !isRecord(data))
      throw failure(isRecord(data) && typeof data.error === 'string' ? data.error : 'unavailable')
    return data
  }
}
