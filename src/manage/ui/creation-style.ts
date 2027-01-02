// The form that prepares a creation, and the review of its choice.
export const creationStyle = `
  .forge-choice { display: grid; gap: calc(2 * var(--forge-space)); max-inline-size: 44rem }
  :where(.forge-choice) > fieldset { display: grid; gap: var(--forge-space); min-inline-size: 0; margin: 0; padding: calc(2 * var(--forge-space)); border: 1px solid var(--forge-hairline); border-radius: var(--forge-radius); background: var(--forge-surface) }
  :where(.forge-choice legend) { padding-inline: calc(.5 * var(--forge-space)); font-weight: 600 }
  :where(.forge-choice fieldset) > p { margin: 0; color: var(--forge-muted) }
  :where(.forge-choice fieldset) > label { display: flex; align-items: center; gap: var(--forge-space); min-block-size: var(--forge-control-height); cursor: pointer }
  :where(.forge-choice label) > span { min-inline-size: 0; overflow-wrap: anywhere }
  .forge-choice input[type="radio"] { flex: none; min-height: 0; margin: 0; padding: 0; accent-color: var(--forge-accent) }
  .forge-choice__actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--forge-space) }
  .forge-choice__review th[scope="row"] { color: var(--forge-ink) }
  .forge-choice__review { display: grid; gap: calc(2 * var(--forge-space)); max-inline-size: 44rem; overflow-wrap: anywhere }
  .forge-choice__review > * { margin-block: 0 }
`
