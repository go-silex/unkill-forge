import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { readRequestBody } from '@modelcontextprotocol/sdk/server/requestBody.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { isJsonContentType } from '@modelcontextprotocol/sdk/shared/mediaType.js'
import { ErrorCode, isInitializeRequest, LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import type { Runtime } from '../../config'
import { contextualInstructions, mcpInstructions } from './instructions'

function requestError(status: number, code: ErrorCode, message: string, error: string) {
  return Response.json({ jsonrpc: '2.0', id: null, error: { code, message, data: { error } } }, { status })
}

// This only budgets allocations; JSON.parse still validates syntax.
// Count container openings, primitive starts, and strings that are not object keys.
function exceedsJsonBudget(text: string) {
  let depth = 0
  let values = 0
  let string = false
  let afterString = false
  let primitive = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (string) {
      if (char === '\\') i++
      else if (char === '"') {
        string = false
        afterString = true
      }
      continue
    }
    if (char === ' ' || char === '\t' || char === '\r' || char === '\n') {
      primitive = false
      continue
    }
    if (afterString) {
      if (char !== ':') values++
      afterString = false
    }
    if (char === '"' || char === '{' || char === '[') {
      if (char === '"') string = true
      else {
        values++
        if (++depth > 32) return true
      }
      primitive = false
    } else if (char === '}' || char === ']') {
      depth--
      primitive = false
    } else if (char === ':' || char === ',') {
      primitive = false
    } else if (!primitive) {
      values++
      primitive = true
    }
    if (values > 64_000) return true
  }
  return values + Number(afterString) > 64_000
}

export async function prepareMcpRequest(request: Request, config: Runtime['config']) {
  let parsedBody: unknown
  const accept = request.headers.get('accept')
  // Keep the SDK's HTTP header checks ahead of body parsing.
  if (
    request.method === 'POST' &&
    accept?.includes('application/json') &&
    accept.includes('text/event-stream') &&
    isJsonContentType(request.headers.get('content-type'))
  ) {
    const maxBody = Math.ceil((config.maxInlineBytes * 4) / 3) + 512 * 1024
    try {
      const body = await readRequestBody(request, maxBody)
      if (body.tooLarge) {
        return requestError(413, ErrorCode.InvalidRequest, `MCP body exceeds ${maxBody} bytes`, 'too_large')
      }
      if (exceedsJsonBudget(body.text)) {
        return requestError(
          413,
          ErrorCode.InvalidRequest,
          'MCP body has too many JSON values or nesting levels',
          'too_large',
        )
      }
      parsedBody = JSON.parse(body.text)
    } catch {
      return requestError(400, ErrorCode.ParseError, 'Invalid JSON', 'parse_error')
    }
    if (Array.isArray(parsedBody)) {
      return requestError(
        400,
        ErrorCode.InvalidRequest,
        'MCP does not accept JSON-RPC batches',
        'invalid_request',
      )
    }
    if (isInitializeRequest(parsedBody) && parsedBody.params.protocolVersion < '2025-06-18') {
      parsedBody.params.protocolVersion = LATEST_PROTOCOL_VERSION
    }
  }

  const server = new Server(
    { name: config.name, version: '0.0.0' },
    {
      capabilities: { tools: {} },
      instructions:
        config.contractVersion !== '1'
          ? contextualInstructions(config.manageOrigin, config.contractVersion)
          : mcpInstructions(config.shortOrigin !== undefined, config.authority.mode === 'delegated'),
    },
  )
  return { server, parsedBody }
}

export async function serveMcp(
  request: Request,
  { server, parsedBody }: { server: Server; parsedBody: unknown },
) {
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })
  await server.connect(transport)
  try {
    return await transport.handleRequest(request, { parsedBody })
  } finally {
    await server.close()
  }
}
