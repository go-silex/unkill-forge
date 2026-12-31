// One browser worker, bound to loopback.
export const httpsPort = 8443

export const longTitle =
  'Horizons 2027 — De la côte aux reliefs : douze itinéraires et un carnet de terrain pour observer les paysages au fil des saisons'

export const showcaseThemes = ['editions', 'atlas', 'press', 'relay'] as const
export type Theme = Exclude<(typeof showcaseThemes)[number], 'editions'>
// An example theme, or the same one on an instance with folders.
export type Mode =
  | 'default'
  | 'off'
  | 'themed'
  | 'facets'
  | 'folders'
  | 'bindings'
  | 'delegated'
  | 'sharing'
  | Theme
  | `${Theme}-folders`
// What the application answers about the signed-in person (`delegated-journey.ts`).
export type DelegatedSample =
  | 'delegated-choices'
  | 'delegated-withdrawn'
  | 'delegated-none'
  | 'delegated-owner'
  | 'delegated-detached'
  | 'delegated-sharing'
  | 'delegated-reduced'
  | 'delegated-outage'
  | 'delegated-scoped'
  | 'delegated-external'
  | 'delegated-opening'
  | 'delegated-admin'
// The agent that calls a tool: the person's API token, or a connection they consented to.
export type Agent = 'token' | 'connection'
// `reader` is the external one, as an instance first sees them; `colleague` reads from inside.
export type Identity = 'admin' | 'publisher' | 'colleague' | 'reader'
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
        | 'roles'
        | DelegatedSample
        | 'sharing'
    }
  | { op: 'first-use'; identity: Identity }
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
