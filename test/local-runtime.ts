import type { LocalRuntime } from '../src/core/local-authority'

export const localRuntime = (DB: D1Database): LocalRuntime => ({
  env: { DB },
  config: { authority: { mode: 'standalone' } },
})
