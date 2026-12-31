import { type DelegatedApplication, delegatedConformance, type Policy } from './delegated-interop'
import { answer, type Query } from './synthetic-application'

// The synthetic application behind an in-process channel. Another application takes its place by
// implementing `DelegatedApplication`.
function synthetic(): DelegatedApplication {
  let policy: Policy = { people: {}, groups: {} }
  return {
    channel: {
      async fetch(input, init) {
        const { status = 200, body } = answer(
          policy,
          new URL(String(input)).pathname,
          JSON.parse(String(init?.body)) as Query,
        )
        return Response.json(body, { status })
      },
    },
    commit(next) {
      policy = structuredClone(next)
    },
  }
}

delegatedConformance('a synthetic application', synthetic)
