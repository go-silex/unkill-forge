export function refuseClientAssertion(request: Request, form: FormData | null): Response | null {
  if (!form || (!form.has('client_assertion') && !form.has('client_assertion_type'))) return null
  return Response.json(
    { error: 'invalid_client', error_description: 'Client assertions are not supported' },
    { status: 400, headers: tokenCorsHeaders(request) },
  )
}

// Keep provider discovery intact apart from the client assertion capability Forge does not accept.
export async function omitClientAssertionMetadata(response: Response): Promise<Response> {
  const metadata = await response.json<{
    token_endpoint_auth_methods_supported: string[]
    token_endpoint_auth_signing_alg_values_supported?: string[]
  }>()
  metadata.token_endpoint_auth_methods_supported = metadata.token_endpoint_auth_methods_supported.filter(
    (method) => method !== 'private_key_jwt',
  )
  delete metadata.token_endpoint_auth_signing_alg_values_supported
  return Response.json(metadata, response)
}

export function tokenCorsHeaders(request: Request): Headers {
  // Errors generated outside the provider mirror its token-endpoint CORS policy.
  const origin = request.headers.get('Origin')
  return new Headers(
    origin
      ? {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': '*',
          'Access-Control-Allow-Headers': 'Authorization, *',
          'Access-Control-Max-Age': '86400',
          'Access-Control-Expose-Headers': 'WWW-Authenticate, Retry-After',
          Vary: 'Origin',
        }
      : undefined,
  )
}
