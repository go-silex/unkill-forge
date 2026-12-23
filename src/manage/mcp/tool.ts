import { ErrorCode, McpError, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { ArtefactError, CommentRateLimitError } from '../../core/artefact-error'
import { ContextRefusal } from '../../core/creation-context'
import { ExternalSharingError } from '../../core/external-sharing'
import { AuthorityUnavailable } from '../../core/operation'
import { isOpeningRefusal, openingExplanation, sharingExplanation } from '../../i18n-sharing'

export function result(value: Record<string, unknown>, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    ...(isError ? { isError } : { structuredContent: value }),
  }
}

export function tool<S extends z.ZodObject>(
  name: string,
  description: string,
  input: S,
  run: (input: z.output<S>) => Record<string, unknown> | Promise<Record<string, unknown>>,
  readOnly = false,
  checkArguments?: (args: unknown) => void,
) {
  const schema = z.toJSONSchema(input, { io: 'input' }) as Tool['inputSchema']
  const definition: Tool = {
    name,
    description,
    inputSchema: schema,
    ...(readOnly ? { annotations: { readOnlyHint: true } } : {}),
  }
  return {
    definition,
    async call(args: unknown) {
      try {
        checkArguments?.(args)
        const parsed = input.safeParse(args ?? {})
        if (!parsed.success)
          return result({ error: 'invalid_input', message: 'Arguments do not match the tool schema' }, true)
        return result(await run(parsed.data))
      } catch (error) {
        if (error instanceof ExternalSharingError) {
          const { code, message } = error
          const explanation = sharingExplanation('refused')
          return result({ error: code, reason: 'external_sharing', message, explanation }, true)
        }
        if (error instanceof ArtefactError) {
          const { code, message, extra } = error
          const explained = error instanceof ContextRefusal &&
            isOpeningRefusal(error.reason) && { explanation: openingExplanation(error.reason) }
          return result({ error: code, message, ...extra, ...explained }, true)
        }
        if (error instanceof AuthorityUnavailable) {
          const explanation = sharingExplanation('unavailable')
          return result({ error: 'unavailable', message: error.message, retryable: true, explanation }, true)
        }
        if (error instanceof CommentRateLimitError) {
          return result({ error: error.code, message: error.message }, true)
        }
        console.error('Forge MCP tool failed', name)
        throw new McpError(ErrorCode.InternalError, 'Forge is unavailable')
      }
    },
  }
}
