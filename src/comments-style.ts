export const commentsStyle = `
  .forge-comments { display: grid; grid-template-columns: minmax(0, 1fr); gap: calc(2 * var(--forge-space)); font-size: var(--forge-text-small) }
  .forge-comments [hidden] { display: none }
  .forge-comments h3 { margin: 0; font-size: 1rem }
  .forge-comments fieldset { display: flex; flex-wrap: wrap; min-inline-size: 0; gap: var(--forge-space) calc(2 * var(--forge-space)); margin: 0; padding: 0; border: 0 }
  .forge-comments legend { padding: 0; margin-block-end: calc(.5 * var(--forge-space)); color: var(--forge-muted); font-size: var(--forge-text-small) }
  .forge-comments fieldset > label { display: flex; align-items: center; gap: calc(.5 * var(--forge-space)); cursor: pointer }
  .forge-comments input[type="radio"] { flex: none; min-height: 0; margin: 0; padding: 0; accent-color: var(--forge-accent) }
  .forge-comments .forge-comments__filter { gap: calc(.5 * var(--forge-space)) }
  .forge-comments__filter > label { padding: calc(.5 * var(--forge-space)) var(--forge-space); border: 1px solid var(--forge-hairline); border-radius: var(--forge-radius); font-size: var(--forge-text-small) }
  .forge-comments__filter > label:has(input:checked) { border-color: var(--forge-accent); background: var(--forge-page) }
  .forge-comments__filter > label:focus-within { outline: 2px solid var(--forge-focus); outline-offset: 2px }
  :where(.forge-comments__composer) :is(textarea, select) { border-color: var(--forge-muted) }
  .forge-comments__composer [data-selection] { max-height: 5em; overflow: auto }
  .forge-comments__composer-footer { display: grid; gap: var(--forge-space) }
  .forge-comments__composer-footer label { display: grid; gap: calc(.5 * var(--forge-space)); color: var(--forge-muted); font-size: var(--forge-text-small) }
  .forge-comments__composer-footer label > select { width: 100%; min-width: 0; padding-inline: var(--forge-space) calc(2 * var(--forge-space)); font: inherit; color: var(--forge-ink) }
  .forge-comments__composer-footer button { justify-self: end }
  .forge-comments .forge-comments__outside { grid-template-columns: auto minmax(0, 1fr); align-items: start; color: var(--forge-ink); overflow-wrap: anywhere }
  .forge-comments__outside input { min-height: 0; margin: .2em 0 0; padding: 0; accent-color: var(--forge-accent) }
  .forge-comments__readers { margin: 0; overflow-wrap: anywhere }
  .forge-comments__composer:has(.forge-comments__outside input:checked) [data-readers="team"],
  .forge-comments__composer:not(:has(.forge-comments__outside input:checked)) [data-readers="outside"] { display: none }
  .forge-comment__actions .forge-button, .forge-thread__actions .forge-button { color: var(--forge-muted); font-size: var(--forge-text-small) }
  .forge-comments textarea { inline-size: 100%; resize: vertical }
  .forge-comments .forge-button { min-height: 2rem; padding-block: calc(.5 * var(--forge-space)) }
  .forge-comments__status:empty { display: none }
  .forge-comments__error { margin: 0; color: var(--forge-danger) }
  .forge-comments__empty, .forge-comments__orphans p { margin: 0; color: var(--forge-muted) }
  .forge-comments__orphans { display: grid; gap: var(--forge-space) }
  .forge-comments__threads, .forge-comments__orphans ol, .forge-thread__replies { display: grid; gap: calc(1.5 * var(--forge-space)); margin: 0; padding: 0; list-style: none }
  .forge-comments__composer, .forge-comments__form { display: grid; gap: var(--forge-space) }
  .forge-comments__composer > label { display: grid; grid-template-columns: minmax(0, 1fr); gap: calc(.5 * var(--forge-space)) }
  .forge-comment__actions, .forge-thread__actions, .forge-comments__buttons { display: flex; flex-wrap: wrap; gap: var(--forge-space) }
  .forge-thread { display: grid; gap: var(--forge-space); padding: var(--forge-space) calc(1.5 * var(--forge-space)); border: 1px solid var(--forge-hairline); border-radius: var(--forge-radius); background: var(--forge-page) }
  .forge-thread[data-place="orphaned"] { border-style: dashed }
  .forge-thread__meta, .forge-comment__head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--forge-space); margin: 0; color: var(--forge-muted); font-size: var(--forge-text-small) }
  .forge-comment__head strong { color: var(--forge-ink) }
  .forge-thread__place { padding: 0; border: 0; background: none; color: var(--forge-link); font: inherit; text-decoration: underline; cursor: pointer }
  .forge-thread__place:disabled { color: var(--forge-muted); text-decoration: none; cursor: default }
  .forge-thread__quote { margin: 0; padding-inline-start: var(--forge-space); border-inline-start: .2em solid var(--forge-accent); color: var(--forge-muted); overflow-wrap: anywhere }
  .forge-thread__replies { padding-inline-start: calc(1.5 * var(--forge-space)); border-inline-start: 1px solid var(--forge-hairline) }
  .forge-comment__body { margin-block: calc(.5 * var(--forge-space)) 0; white-space: pre-wrap; overflow-wrap: anywhere }
  .forge-comment--deleted p { margin: 0; color: var(--forge-muted); font-style: italic }
`
