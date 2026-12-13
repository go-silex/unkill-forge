// One browser worker, inside a network-isolated container.
export const httpsPort = 8443

export type Mode = 'default' | 'off' | 'themed'
export type Command =
  | { op: 'seed' }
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
