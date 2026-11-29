// Checks a commit subject against Conventional Commits (commit-msg hook).
// Exit: 0 = conforming or Git-generated, 1 = not conforming or no file argument, 2 = file not found.
import { readFileSync, statSync } from 'node:fs'

const types = ['feat', 'fix', 'refactor', 'docs', 'style', 'test', 'chore', 'ci', 'perf', 'build', 'revert']
const file = process.argv[2]
if (!file) {
  console.error('usage: check-conventional-commit.ts <commit-msg-file>')
  process.exit(1)
}
if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
  console.error(`check-conventional-commit: file not found: ${file}`)
  process.exit(2)
}

// The subject is the first line that is not a comment.
const subject =
  readFileSync(file, 'utf8')
    .split('\n')
    .find((line) => line && !line.startsWith('#')) ?? ''
// Subjects that Git writes itself pass.
const generated =
  !subject || ['Merge ', 'Revert ', 'fixup! ', 'squash! '].some((prefix) => subject.startsWith(prefix))
if (!generated && !new RegExp(`^(${types.join('|')})(\\([a-zA-Z0-9._/-]+\\))?!?: .+`).test(subject)) {
  console.error(
    [
      'commit-msg: subject does not follow Conventional Commits',
      `  subject: ${subject}`,
      '  form:    <type>[(scope)][!]: <non-empty description>',
      `  types:   ${types.join(', ')}`,
    ].join('\n'),
  )
  process.exit(1)
}
