import { underVersion2 } from './delegated-operation-harness'

// The identity, credential, service and administration cases of ADR-0002 §10 under contract version 2.
underVersion2()
await import('./delegated-conformance-identity.test')
