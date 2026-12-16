import { expect, it } from 'vitest'
import { alphaToken, betaToken, directory, disabledToken, previousToken, shortOrigin } from './directory-http'
import { manage, read, setupStorage } from './http'

setupStorage()

async function error(response: Response, status: number, code: string) {
  expect(response.status).toBe(status)
  expect(response.headers.get('content-type')).toMatch(/^application\/json;\s*charset=utf-8/i)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual({ error: { code, message: expect.any(String) } })
}

it('accepts current and previous tokens only for their own enabled provider', async () => {
  const { send } = directory()
  for (const [provider, token] of [
    ['alpha', alphaToken],
    ['alpha', previousToken],
    ['beta', betaToken],
  ]) {
    const response = await send(`/api/directory/${provider}/members`, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
  }
  for (const [provider, token] of [
    ['alpha', betaToken],
    ['beta', alphaToken],
    ['beta', previousToken],
    ['alpha', 'invalid'],
  ]) {
    const response = await send(`/api/directory/${provider}/members`, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(response.headers.get('www-authenticate')).toBe('Bearer realm="forge-directory"')
    await error(response, 401, 'unauthorized')
  }
  const missing = await send('/api/directory/alpha/members')
  expect(missing.headers.get('www-authenticate')).toBe('Bearer realm="forge-directory"')
  await error(missing, 401, 'unauthorized')
  for (const provider of ['disabled', 'unknown']) {
    await error(
      await send(`/api/directory/${provider}/members`, {
        headers: { authorization: `Bearer ${disabledToken}` },
      }),
      404,
      'not_found',
    )
  }
})

it('does not expose the directory on read or short origins and ignores browser cookies and CORS', async () => {
  const { send } = directory()
  for (const origin of [read, shortOrigin]) {
    const response = await send(`${origin}/api/directory/alpha/members`, {
      headers: { authorization: `Bearer ${alphaToken}` },
    })
    expect(response.status).toBe(404)
  }
  const headers = { origin: 'https://other.example', cookie: '__Host-forge-session=bogus' }
  const denied = await send(`${manage}/api/directory/alpha/members`, { headers })
  expect(denied.headers.get('set-cookie')).toBeNull()
  expect(denied.headers.get('access-control-allow-origin')).toBeNull()
  await error(denied, 401, 'unauthorized')
  const allowed = await send('/api/directory/alpha/members', {
    headers: { ...headers, authorization: `Bearer ${alphaToken}` },
  })
  expect(allowed.status).toBe(200)
  expect(allowed.headers.get('set-cookie')).toBeNull()
  expect(allowed.headers.get('access-control-allow-origin')).toBeNull()
  expect(allowed.headers.get('cache-control')).toBe('no-store')
  const preflight = await send('/api/directory/alpha/members', {
    method: 'OPTIONS',
    headers: { ...headers, 'access-control-request-method': 'PUT' },
  })
  expect(preflight.headers.get('access-control-allow-origin')).toBeNull()
  expect(preflight.headers.get('set-cookie')).toBeNull()
})

it('requires JSON and rejects malformed JSON, UTF-8 and unexpected fields', async () => {
  const { request, member } = directory()
  for (const contentType of ['text/plain', 'application/octet-stream']) {
    await error(
      await request('/members/example', {
        method: 'PUT',
        headers: { 'content-type': contentType },
        body: '{}',
      }),
      415,
      'unsupported_media_type',
    )
  }
  await error(
    await request('/members/example', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: '{',
    }),
    400,
    'invalid_input',
  )
  await error(
    await request('/members/example', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: new Uint8Array([0xff]),
    }),
    400,
    'invalid_input',
  )
  await error(await member('example', { unexpected: true }), 400, 'invalid_input')
  const valid = await request('/members/example', {
    method: 'PUT',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ name: 'Example', affiliation: 'internal', status: 'active' }),
  })
  expect(valid.status).toBe(201)
})

it('enforces the byte limit even for streams without a trustworthy content length', async () => {
  const { request } = directory()
  const json = JSON.stringify({ name: 'Équipe', affiliation: 'internal', status: 'active' })
  const payload = (size: number) => json + ' '.repeat(size - new TextEncoder().encode(json).length)
  const headers = { 'content-type': 'application/json' }
  expect(
    (await request('/members/exact', { method: 'PUT', headers, body: payload(256 * 1024) })).status,
  ).toBe(201)
  await error(
    await request('/members/over', { method: 'PUT', headers, body: payload(256 * 1024 + 1) }),
    413,
    'payload_too_large',
  )
  const bytes = new TextEncoder().encode(payload(256 * 1024 + 1))
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
  await error(
    await request('/members/stream', {
      method: 'PUT',
      headers: { ...headers, 'content-length': '1' },
      body: stream,
    }),
    413,
    'payload_too_large',
  )
})

it('decodes path segments once and rejects malformed encoding', async () => {
  const { request } = directory()
  const response = await request('/members/literal%252Fvalue', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Example', affiliation: 'internal', status: 'active' }),
  })
  expect(response.status).toBe(201)
  expect(await response.json()).toMatchObject({ subject: 'literal%2Fvalue' })
  await error(await request('/members/%E0%A4%A', { method: 'PUT' }), 400, 'invalid_input')
})

it('rejects reserved path segments in directory membership documents without adding aliases', async () => {
  const { put, request } = directory()
  for (const segment of ['.', '..']) {
    await error(await put('/groups/unit/team/members', { subjects: [segment] }), 400, 'invalid_input')
    await error(
      await put('/members/person/groups', { groups: [{ externalType: 'unit', externalId: segment }] }),
      400,
      'invalid_input',
    )
    await error(await request(`/members/${segment}%00`, { method: 'PUT' }), 400, 'invalid_input')
  }
})

it('rejects membership sets exceeding 5000 entries before deduplication', async () => {
  const { put } = directory()
  await error(
    await put('/groups/unit/team/members', { subjects: Array(5001).fill('same') }),
    400,
    'invalid_input',
  )
  await error(
    await put('/members/person/groups', {
      groups: Array(5001).fill({ externalType: 'unit', externalId: 'team' }),
    }),
    400,
    'invalid_input',
  )
})
