import { errors, type JWTVerifyGetKey, jwtVerify } from 'jose'
import type { Authority } from '../settings'
import { type BrowserSession, type Grant, hashSecret } from './index'

type DelegatedAuthority = Extract<Authority, { mode: 'delegated' }>
type Human = { kind: 'human'; subject: string }
export type DelegatedActor =
  | Human
  | { kind: 'agent'; subject: string; represents: Human }
  | { kind: 'service'; subject: string }
// An identity is unique by instance, kind and subject. It carries no rights.
export type BoundActor = { instance: string; actor: DelegatedActor }

// Credentials as Forge's authentication already accepted them; nothing here comes from a request body.
export type AuthenticatedCredential =
  | { type: 'session'; session: Pick<BrowserSession, 'provider' | 'subject' | 'member'> }
  | { type: 'oauth'; grant: Grant & { grantId: string } }
  | { type: 'api-token'; token: { tokenId: string; memberId: string } }
  | ServiceCredential
type ServiceCredential = { type: 'service'; subject: string }

type IdentityRefusal = 'foreign_identity' | 'missing_identity' | 'local_robot'
export type Binding = { bound: BoundActor } | { refused: IdentityRefusal }

// One opaque agent per consent grant or API token, never per client or person. The hash keeps the
// grant or token ID, which also appears in bearer values, out of the provider and audit records.
async function agentSubject(instance: string, source: 'oauth' | 'api-token', id: string) {
  return hashSecret(JSON.stringify(['forge-agent', instance, source, id]))
}

export async function bindIdentity(
  db: D1Database,
  authority: DelegatedAuthority,
  credential: AuthenticatedCredential,
): Promise<Binding> {
  const { instance, identitySource } = authority
  const bound = (actor: DelegatedActor): Binding => ({ bound: { instance, actor } })
  switch (credential.type) {
    case 'session': {
      const { session } = credential
      if (session.member.kind !== 'human') return { refused: 'local_robot' }
      if (session.provider !== identitySource) return { refused: 'foreign_identity' }
      return bound({ kind: 'human', subject: session.subject })
    }
    case 'oauth': {
      const { grant } = credential
      if (grant.provider !== identitySource) return { refused: 'foreign_identity' }
      const subject = await agentSubject(instance, 'oauth', grant.grantId)
      return bound({ kind: 'agent', subject, represents: { kind: 'human', subject: grant.subject } })
    }
    case 'api-token': {
      const { token } = credential
      const holder = await db
        .prepare(`SELECT m.kind, i.subject FROM members m
          LEFT JOIN identities i ON i.member_id = m.id AND i.provider = ? WHERE m.id = ?`)
        .bind(identitySource, token.memberId)
        .first<{ kind: string; subject: string | null }>()
      if (holder?.kind === 'bot') return { refused: 'local_robot' }
      if (!holder?.subject) return { refused: 'missing_identity' }
      const subject = await agentSubject(instance, 'api-token', token.tokenId)
      return bound({ kind: 'agent', subject, represents: { kind: 'human', subject: holder.subject } })
    }
    case 'service':
      return bound({ kind: 'service', subject: credential.subject })
  }
}

const asymmetric = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA']
// Verdicts about the token itself. Any other failure, such as a key set that cannot be fetched or
// parsed, is temporary.
const invalidToken = [
  errors.JWTClaimValidationFailed,
  errors.JWTExpired,
  errors.JWTInvalid,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
  errors.JWKSNoMatchingKey,
  errors.JWKSMultipleMatchingKeys,
]

// A service presents an RFC 9068 access token from the identity source for Forge's MCP resource.
// Its subject is the application's service reference, unchanged by key or secret rotation. The
// provider confirms that the subject is a service; Forge never derives the kind from a claim.
export async function verifyServiceToken(
  token: string,
  keys: JWTVerifyGetKey,
  expected: { issuer: string; audience: string; now: number },
): Promise<ServiceCredential | null> {
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer: expected.issuer,
      audience: expected.audience,
      typ: 'at+jwt',
      algorithms: asymmetric,
      requiredClaims: ['sub', 'iat', 'exp'],
      currentDate: new Date(expected.now),
    })
    const { sub } = payload
    return typeof sub === 'string' && sub.trim() ? { type: 'service', subject: sub } : null
  } catch (error) {
    if (invalidToken.some((type) => error instanceof type)) return null
    throw error
  }
}

// The attribution an audit entry records (ADR-0002 §7): identities only, never a credential or fact.
export function auditAttribution({ instance, actor }: BoundActor) {
  return {
    subject: {
      instance,
      subject: actor.subject,
      ...(actor.kind === 'agent' && { represents: actor.represents.subject }),
    },
    kind: actor.kind,
  }
}
