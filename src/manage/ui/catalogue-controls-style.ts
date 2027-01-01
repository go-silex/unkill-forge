export const catalogueControlsStyle = `
  .forge-catalogue-controls {
    position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: var(--forge-space); width: 100%; margin: 0 0 calc(3 * var(--forge-space));
  }
  :where(.forge-catalogue-controls label) { min-width: 0; font-size: var(--forge-text-small) }
  .forge-catalogue-controls :is(input:not([type="checkbox"]), select) { width: 100%; min-width: 0 }
  .forge-catalogue-controls__search { flex: 1 1 14rem; max-inline-size: 28rem }
  .forge-catalogue-controls > .forge-button { justify-content: center }
  .forge-catalogue-controls > .forge-button[hidden] { display: none }
  .forge-catalogue-filters { min-width: 0; max-inline-size: 100% }
  .forge-catalogue-filters > summary {
    display: flex; align-items: center; gap: var(--forge-space); min-height: var(--forge-control-height); padding-inline: calc(1.5 * var(--forge-space));
    border: 1px solid var(--forge-hairline); border-radius: var(--forge-radius); background: var(--forge-surface);
    cursor: pointer; list-style: none; font-weight: 500; font-size: var(--forge-text-small); overflow-wrap: anywhere;
  }
  .forge-catalogue-filters > summary::-webkit-details-marker { display: none }
  .forge-catalogue-filters > summary::after { content: ""; flex: none; width: .4em; height: .4em; margin-block-start: -.2em; border: solid var(--forge-muted); border-width: 0 1.5px 1.5px 0; transform: rotate(45deg) }
  .forge-catalogue-filters > summary:where(:hover), .forge-catalogue-filters[open] > summary { background: color-mix(in srgb, var(--forge-ink) 5%, var(--forge-surface)) }
  .forge-catalogue-filters__fields {
    /* Below the whole toolbar, however many lines it takes: the open filters never cover Apply. */
    position: absolute; inset-block-start: 100%; z-index: 2; margin-block-start: calc(.5 * var(--forge-space)); display: grid; gap: calc(1.5 * var(--forge-space)); width: min(20rem, 100%);
    padding: calc(2 * var(--forge-space)); border: 1px solid var(--forge-hairline); border-radius: var(--forge-card-radius); background: var(--forge-surface);
    box-shadow: 0 .5rem 1.5rem color-mix(in srgb, black 12%, transparent);
  }
  .forge-catalogue-scopes { display: grid; gap: 0 }
  .forge-catalogue-scopes label { gap: var(--forge-space); min-height: 1.75rem; cursor: pointer }
  .forge-catalogue-scopes input { width: 1rem; height: 1rem; margin: 0 }
  @media (pointer: coarse) { .forge-catalogue-scopes label { min-height: var(--forge-control-height) } }
  #catalogue-tag-error { display: none; flex-basis: 100%; color: var(--forge-danger); font-size: var(--forge-text-small) }
  .forge-catalogue-filters:has(:invalid) + #catalogue-tag-error { display: block }
  .forge-catalogue-summary { flex: 1 1 auto; display: flex; flex-wrap: wrap; align-items: center; gap: var(--forge-space) calc(1.5 * var(--forge-space)); color: var(--forge-muted); font-size: var(--forge-text-small) }
  .forge-catalogue-summary p { margin: 0 }
  .forge-catalogue-summary > a { display: inline-flex; align-items: center; min-height: var(--forge-control-height) }
  .forge-catalogue-display { display: flex; align-items: center; gap: var(--forge-space); margin-inline-start: auto }
  .forge-catalogue-views { display: inline-flex; flex: none; min-inline-size: 0; margin: 0; border: 0; padding: 2px; gap: 2px; border-radius: var(--forge-radius); background: color-mix(in srgb, var(--forge-ink) 6%, var(--forge-page)) }
  .forge-catalogue-views button {
    min-width: var(--forge-control-height); min-height: calc(var(--forge-control-height) - 4px); padding-inline: calc(1.25 * var(--forge-space));
    border: 1px solid transparent; border-radius: calc(.75 * var(--forge-radius));
    font: inherit; font-weight: 500; color: var(--forge-muted); background: none; cursor: pointer;
  }
  .forge-catalogue-views [aria-pressed="true"] { background: var(--forge-surface); border-color: var(--forge-hairline); color: var(--forge-ink) }
  @media (pointer: coarse) { .forge-catalogue-views button { min-height: var(--forge-control-height) } }
  @media (forced-colors: active) {
    .forge-catalogue-views [aria-pressed="true"] { background: Highlight; color: HighlightText; border-color: Highlight; forced-color-adjust: none }
  }
  @media (max-width: 45rem) {
    .forge-catalogue-controls { margin-block-end: calc(2 * var(--forge-space)) }
    .forge-catalogue-controls__search { flex-basis: 100%; max-inline-size: none }
    .forge-catalogue-filters__fields { inset-inline: 0; width: auto }
    .forge-catalogue-filters { flex: 0 1 auto }
    .forge-catalogue-filters > summary { white-space: nowrap; overflow: hidden }
    .forge-catalogue-summary { flex: 1 1 13rem; min-width: 0 }
    .forge-catalogue-summary > a { order: 1 }
    /* The count still reaches a screen reader. */
    .forge-catalogue-summary > p { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap }
    .forge-catalogue-display { flex: 1 0 100%; min-width: 0; justify-content: end }
    .forge-catalogue-display > label { flex: 0 1 auto }
  }
`
