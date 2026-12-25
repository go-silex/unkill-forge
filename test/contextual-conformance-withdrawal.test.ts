import { underVersion2 } from './delegated-operation-harness'

// The withdrawal, rollback, in-flight, deadline and late-answer cases of ADR-0002 §10, on the same three
// clients, under contract version 2: every document has a context, and every person is attached to it.
underVersion2()
await import('./delegated-conformance.test')
