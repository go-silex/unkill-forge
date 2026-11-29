import type { Config } from '../../config'
import { manageHeaders } from '../origin'

export const localClientPath = '/oauth/clients/local.json'

export function localClientDocument(config: Config): Response {
  const response = manageHeaders(
    Response.json({
      client_id: config.manageOrigin + localClientPath,
      client_name: 'Local MCP client',
      redirect_uris: ['http://127.0.0.1/callback', 'http://localhost/callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  )
  response.headers.set('Cache-Control', 'public, max-age=300')
  return response
}
