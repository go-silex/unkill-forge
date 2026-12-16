import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'

const migrations = new URL('../migrations/', import.meta.url)
const cleanup = readFileSync(
  new URL('../docs/clear-robot-upload-authorizations.sql', import.meta.url),
  'utf8',
)
const count = cleanup.slice(cleanup.indexOf(';') + 1)

function seed(db: Database) {
  db.run('PRAGMA foreign_keys = ON')
  for (const migration of readdirSync(migrations)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    db.run(readFileSync(new URL(migration, migrations), 'utf8'))
  }
  db.run(`
    INSERT INTO members (id, name, kind, role, status, created_at, generation) VALUES
      ('human', 'Human', 'human', 'admin', 'active', 1, 1),
      ('admin', 'Admin robot', 'bot', 'admin', 'active', 1, 2),
      ('member', 'Member robot', 'bot', 'publisher', 'active', 1, 3),
      ('legacy', 'Legacy Member robot', 'bot', 'viewer', 'active', 1, 4),
      ('removed', 'Removed robot', 'bot', 'publisher', 'removed', 1, 5);
    INSERT INTO groups (id, slug, name, affiliation, created_by, created_at)
      VALUES ('team', 'team', 'Team', 'internal', 'human', 1);
    INSERT INTO artefacts (id, slug, title, visibility, current_revision, created_by, created_at, updated_at,
      owner_id, internal_access)
      VALUES ('document', 'document', 'Document', 'private', 2, 'admin', 1, 2, 'admin', 'none');
    INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
      VALUES ('document', 'team', 'reader', 'human', 1);
    INSERT INTO revisions (artefact_id, number, created_by, created_at)
      VALUES ('document', 1, 'admin', 1), ('document', 2, 'member', 2);
    INSERT INTO files (artefact_id, revision, path, sha256, size, content_type)
      VALUES ('document', 1, 'index.txt', 'first-blob', 5, 'text/plain'),
             ('document', 2, 'index.txt', 'second-blob', 6, 'text/plain');
  `)
  const deadline = Date.now() + 60_000
  db.run(
    `WITH cases (label, state, generation_shift, expiry) AS (VALUES
      ('pending', 'pending', 0, ?1), ('receiving', 'receiving', 0, ?1),
      ('fresh', 'stored', 0, ?1), ('stale-generation', 'stored', -1, ?1),
      ('expired', 'stored', 0, 1), ('failed', 'failed', 0, 1),
      ('published', 'consumed', 0, ?1)
    )
    INSERT INTO uploads (token_hash, upload_id, member_id, member_generation, slug, path,
      sha256, size, content_type, state, expires_at, created_at)
    SELECT id || '-' || label, id || '-' || label, id, generation + generation_shift, 'document', 'index.txt',
      'first-blob', 5, 'text/plain', state, expiry, 1
    FROM members CROSS JOIN cases WHERE kind = 'bot' OR label = 'fresh'`,
    [deadline],
  )
}

test.each(['D1 restore', 'Worker rollback'] as const)('%s clears only unfinished robot receipts', (path) => {
  using db = new Database(':memory:')
  seed(db)
  if (path === 'Worker rollback') {
    db.run("UPDATE members SET role = 'publisher', generation = 6 WHERE id = 'admin'")
  }
  const preserved = [
    'SELECT * FROM members ORDER BY id',
    'SELECT * FROM artefacts',
    'SELECT * FROM artefact_grants',
    'SELECT * FROM revisions ORDER BY number',
    'SELECT * FROM files ORDER BY revision, path',
  ].map((sql) => [db.query(sql), db.query(sql).all()] as const)

  const sources = ['worker-http', 'worker-background']
  const closure = `${path}-after-operator-exception`
  const report = (inFlight: number) => ({
    closure,
    writers: sources.map((source) => ({
      source,
      admission: 'closed',
      inFlight: source === 'worker-http' ? inFlight : 0,
    })),
  })
  function tryCleanup(evidence: unknown) {
    const { exitCode } = Bun.spawnSync(
      [
        process.execPath,
        'run',
        new URL('./recovery-drain.ts', import.meta.url).pathname,
        closure,
        ...sources,
      ],
      { stdin: new TextEncoder().encode(JSON.stringify(evidence)) },
    )
    if (exitCode === 0) db.run(cleanup)
    return exitCode
  }

  expect(tryCleanup({ ...report(0), closure: 'before-operator-exception' })).toBe(1)
  expect(tryCleanup({ ...report(0), writers: report(0).writers.slice(0, 1) })).toBe(1)
  expect(tryCleanup(report(1))).toBe(1)
  expect(db.query(count).get()).toEqual({ remaining: 24 })

  // The admitted upload can still write after admission closes.
  db.run("UPDATE uploads SET state = 'stored' WHERE upload_id = 'member-receiving'")
  expect(tryCleanup(report(0))).toBe(0)
  expect(db.query(count).get()).toEqual({ remaining: 0 })
  expect(db.query('SELECT upload_id FROM uploads ORDER BY upload_id').values()).toEqual([
    ['admin-published'],
    ['human-fresh'],
    ['legacy-published'],
    ['member-published'],
    ['removed-published'],
  ])
  for (const [query, before] of preserved) expect(query.all()).toEqual(before)
})
