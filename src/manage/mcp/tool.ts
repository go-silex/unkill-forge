import { ErrorCode, McpError, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { ArtefactError, CommentRateLimitError } from '../../core/artefact-error'
import { InternalAccessRequiredError } from '../../core/artefact-grants'
import { ContextRefusal } from '../../core/creation-context'
import { ExternalSharingError } from '../../core/external-sharing'
import { AuthorityUnavailable } from '../../core/operation'
import {
  internalRequiredExplanation,
  isOpeningRefusal,
  openingExplanation,
  sharingExplanation,
} from '../../i18n-sharing'

export function result(value: Record<string, unknown>, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    ...(isError ? { isError } : { structuredContent: value }),
  }
}

// A field whose schema says so is accepted but not offered: the core answers it with its own reason, where
// the schema alone would refuse it without asking who calls.
export const unlisted = { unlisted: true }
type Listed = { unlisted?: boolean; properties?: Record<string, Listed> }
function listed<T extends Listed>(schema: T): T {
  for (const [name, field] of Object.entries(schema.properties ?? {}))
    if (field.unlisted) delete schema.properties?.[name]
    else listed(field)
  return schema
}

export function tool<S extends z.ZodObject>(
  name: string,
  description: string,
  input: S,
  run: (input: z.output<S>) => Record<string, unknown> | Promise<Record<string, unknown>>,
  readOnly = false,
  checkArguments?: (args: unknown) => void,
) {
  const schema = listed(z.toJSONSchema(input, { io: 'input' }) as Listed) as Tool['inputSchema']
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
          const explained =
            error instanceof InternalAccessRequiredError
              ? { explanation: internalRequiredExplanation }
              : error instanceof ContextRefusal &&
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
