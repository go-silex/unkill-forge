// One browser worker, inside a network-isolated container.
export const httpsPort = 8443

export const longTitle =
  'Horizons 2027 — De la côte aux reliefs : douze itinéraires et un carnet de terrain pour observer les paysages au fil des saisons'

export type Theme = 'atlas' | 'press' | 'relay'
export type Mode = 'default' | 'off' | 'themed' | Theme
export type Command =
  | { op: 'seed'; longTitle?: boolean }
  | { op: 'first-use'; identity: 'publisher' | 'reader' }
  | { op: 'confirm-first-publish' }
  | { op: 'stop' }
  | {
      op: 'request'
      mode: Mode
      url: string
      method: string
      headers: Record<string, string>
      body: string | null
    }

export type Reply = { status: number; headers: Record<string, string>; body: string }
