import { recordGrantRevocation } from '../../core/oauth-grants'

// RFC 7009 answers 503 when the server cannot handle a revocation; the client keeps its token and retries.
export class UnrecordedRevocation extends Error {
  response(headers: Headers): Response {
    const body = {
      error: 'temporarily_unavailable',
      error_description: 'Revocation unavailable; retry later',
    }
    return Response.json(body, { status: 503, headers })
  }
}

// OAuth Provider 1.4.0 deletes `grant:<user>:<grant>` only when it revokes that grant: RFC 7009
// revocation, a validated code replay, or `invalid_grant` from Forge's token callback.
// Record the grant in D1 before each deletion so later checks refuse it from D1.
export function recordRevokedGrants(kv: KVNamespace, db: D1Database, form: FormData | null): KVNamespace {
  // The provider treats a body with `token` and without `grant_type` as an RFC 7009 revocation.
  const revocation = !!form && !form.get('grant_type') && !!form.get('token')
  return new Proxy(kv, {
    get(target, key) {
      const value = Reflect.get(target, key)
      if (key !== 'delete') return typeof value === 'function' ? value.bind(target) : value
      const remove: KVNamespace['delete'] = async (name) => {
        const parts = name.split(':')
        if (parts.length === 3 && parts[0] === 'grant' && parts[2]) {
          try {
            await recordGrantRevocation(db, parts[2], Date.now())
          } catch (error) {
            console.warn('OAuth grant revocation could not be recorded')
            // Never acknowledge a revocation without its record; the grant and its refresh token stay.
            if (revocation)
              throw new UnrecordedRevocation('OAuth grant revocation unavailable', { cause: error })
            // Other paths answer an error anyway; KV deletion is still their denial.
          }
        }
        await target.delete(name)
      }
      return remove
    },
  })
}
