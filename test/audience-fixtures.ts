import { base64url } from 'jose'
import { expect, vi } from 'vitest'
import {
  type Browser,
  flashNavigation,
  formValue,
  type Handle,
  location,
  manage,
  navigation,
  read,
} from './http'

export async function oauthAccess(send: Handle, browser: Browser) {
  const client = `${manage}/oauth/clients/local.json`
  const fetchProvider = fetch
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    input === client ? send(client) : fetchProvider(input, init),
  )
  const callback = 'http://127.0.0.1:41993/callback'
  const resource = `${manage}/mcp`
  const verifier = base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = base64url.encode(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
  )
  const query = new URLSearchParams({
    client_id: client,
    redirect_uri: callback,
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: challenge,
    state: 'audience-test',
    resource,
    scope: 'mcp',
  })
  const consent = await browser.request(`/authorize?${query}`)
  expect(consent.status).toBe(200)
  const approved = await browser.post('/authorize', {
    consent: formValue(await consent.text(), 'consent'),
    decision: 'approve',
  })
  const redirect = location(approved)
  expect(redirect.origin + redirect.pathname).toBe(callback)
  expect(redirect.searchParams.get('state')).toBe('audience-test')
  const code = redirect.searchParams.get('code')
  if (!code) throw new Error('Expected an OAuth authorization code')
  const exchanged = await send('/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: client,
      redirect_uri: callback,
      code,
      code_verifier: verifier,
      resource,
    }),
  })
  expect(exchanged.status).toBe(200)
  return (await exchanged.json<{ access_token: string }>()).access_token
}

export function forgeTools(send: Handle, token: string) {
  return async (name: string, args: object = {}) => {
    const response = await send('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': '2025-11-25',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    })
    expect(response.status).toBe(200)
    const { result } = await response.json<{
      result: { content: { type: string; text: string }[]; isError?: boolean }
    }>()
    expect(result.content).toEqual([{ type: 'text', text: expect.any(String) }])
    const value = JSON.parse(result.content[0].text)
    expect(result.isError ?? false).toBe(typeof value.error === 'string')
    return value
  }
}

export async function apiAccess(browser: Browser) {
  const response = await browser.post('/tokens', { action: 'create', name: 'Audience tests' })
  expect(response.status).toBe(303)
  const notice = await browser.request(location(response), { headers: flashNavigation })
  const token = /<code>(fgt_[A-Za-z0-9_-]+)<\/code>/.exec(await notice.text())?.[1]
  if (!token) throw new Error('Expected a one-use API token')
  return token
}

export async function signInToRead(browser: Browser, slug: string, status = 200) {
  const start = await browser.request(`${read}/a/${slug}/`, { headers: navigation })
  expect(start.status).toBe(302)
  const handoff = await browser.request(location(start), { headers: navigation })
  expect(handoff.status).toBe(200)
  const html = await handoff.text()
  const fields = ['code', 'state', 'nonce', 'return'].map((name) => [name, formValue(html, name)])
  const redeemed = await browser.request(`${read}/_forge/session`, {
    method: 'POST',
    body: new URLSearchParams(fields),
  })
  expect(redeemed.status).toBe(303)
  const landing = await browser.request(new URL(location(redeemed).pathname, read), { headers: navigation })
  expect(landing.status).toBe(status)
  return landing
}
