// One browser worker, bound to loopback.
export const httpsPort = 8443

export const longTitle =
  'Horizons 2027 — De la côte aux reliefs : douze itinéraires et un carnet de terrain pour observer les paysages au fil des saisons'

export const showcaseThemes = ['editions', 'atlas', 'press', 'relay'] as const
export type Theme = Exclude<(typeof showcaseThemes)[number], 'editions'>
export type Mode =
  | 'default'
  | 'off'
  | 'themed'
  | 'facets'
  | 'bindings'
  | 'atlas-directory'
  | 'press-publication'
  | 'delegated'
  | 'contextual'
  | 'sharing'
  | Theme
// The agent that calls a tool: the person's API token, or a connection they consented to.
export type Agent = 'token' | 'connection'
export type Command =
  | {
      op: 'seed'
      sample:
        | 'references'
        | 'long-title'
        | 'demo'
        | 'showcase'
        | 'facets'
        | 'paginated'
        | 'bindings'
        | 'delegated'
        | 'delegated-admin'
        | 'delegated-opening'
        | 'delegated-member'
        | 'delegated-outage'
        | 'contextual'
        | 'contextual-withdrawn'
        | 'contextual-none'
        | 'contextual-outage'
        | 'contextual-owner'
        | 'contextual-detached'
        | 'contextual-admin'
        | 'contextual-sharing'
        | 'contextual-reduced'
        | 'inherited'
        | 'inherited-admin'
        | 'sharing'
    }
  | { op: 'first-use'; identity: 'publisher' | 'reader' }
  | { op: 'confirm-first-publish' }
  | { op: 'tool'; name: string; args: object; agent?: Agent }
  | { op: 'withdraw'; slug: string }
  | { op: 'publish'; slug: string; html: string; expectedRevision: number }
  | { op: 'stop' }
  | {
      op: 'request'
      mode: Mode
      url: string
      method: string
      headers: Record<string, string>
      body: string | null
    }

export type Reply = { status: number; headers: Record<string, string | string[]>; body: string }
