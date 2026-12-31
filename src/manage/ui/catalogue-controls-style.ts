export const catalogueControlsStyle = `
  .forge-catalogue-controls {
    display: grid; grid-template-columns: minmax(0, 1fr) auto auto;
    gap: var(--forge-space) calc(1.5 * var(--forge-space)); align-items: end; width: 100%; margin: 0;
  }
  :where(.forge-catalogue-controls label) { min-width: 0; font-size: var(--forge-text-small) }
  .forge-catalogue-controls input:not([type="checkbox"]), .forge-catalogue-controls select {
    width: 100%; min-width: 0; min-height: 44px;
  }
  .forge-catalogue-controls > .forge-button { justify-content: center; min-height: 44px }
  .forge-catalogue-controls > .forge-button[hidden] { display: none }
  .forge-catalogue-controls:has(> .forge-button[hidden]) { grid-template-columns: minmax(0, 1fr) auto }
  .forge-catalogue-scopes { display: flex; flex-wrap: wrap; column-gap: calc(2 * var(--forge-space)) }
  .forge-catalogue-scopes label { min-height: 44px; cursor: pointer }
  .forge-catalogue-scopes input { width: 1.1rem; height: 1.1rem; margin: 0 }
  .forge-catalogue-filters { grid-column: 1 / -1; min-width: 0 }
  .forge-catalogue-filters > summary {
    min-height: 44px; padding-block: .7rem; cursor: pointer; font-size: var(--forge-text-small); overflow-wrap: anywhere;
  }
  .forge-catalogue-filters__fields { display: flex; flex-wrap: wrap; gap: var(--forge-space) }
  .forge-catalogue-filters__fields label { flex: 1 1 9rem }
  .forge-catalogue-filters__fields > .forge-button { align-self: end; justify-content: center; min-height: 44px }
  #catalogue-tag-error { display: none; grid-column: 1 / -1; color: var(--forge-danger); font-size: var(--forge-text-small) }
  .forge-catalogue-filters:has(:invalid) + #catalogue-tag-error { display: block }
  @media (width > 45rem) {
    .forge-catalogue-filters[open] > summary { display: none }
  }
  .forge-catalogue-summary {
    grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center;
    gap: var(--forge-space) calc(2 * var(--forge-space)); margin-block-end: var(--forge-space); color: var(--forge-muted); font-size: var(--forge-text-small);
  }
  .forge-catalogue-summary p { margin: 0 }
  .forge-catalogue-summary > a { display: inline-flex; align-items: center; min-height: 44px }
  .forge-catalogue-display { display: flex; flex-wrap: wrap; gap: var(--forge-space); margin-inline-start: auto }
  .forge-catalogue-views { display: inline-flex; min-inline-size: 0; margin: 0; border: 0; padding: 2px; gap: 2px; border-radius: var(--forge-radius); background: color-mix(in srgb, var(--forge-ink) 6%, var(--forge-page)) }
  .forge-catalogue-views button {
    min-width: 44px; min-height: max(44px, var(--forge-control-height)); padding-inline: var(--forge-space);
    border: 1px solid transparent; border-radius: calc(.8 * var(--forge-radius));
    font: inherit; color: var(--forge-muted); background: none; cursor: pointer;
  }
  .forge-catalogue-views [aria-pressed="true"] { background: var(--forge-surface); border-color: var(--forge-hairline); color: var(--forge-ink); font-weight: 600 }
  @media (forced-colors: active) {
    .forge-catalogue-views [aria-pressed="true"] { background: Highlight; color: HighlightText; border-color: Highlight; forced-color-adjust: none }
  }
  @media (max-width: 45rem) {
    .forge-catalogue-controls { grid-template-columns: minmax(0, 1fr) auto; row-gap: calc(.5 * var(--forge-space)) }
    .forge-catalogue-controls__search { grid-column: 1 / -1 }
    .forge-catalogue-summary { margin-block-end: calc(.5 * var(--forge-space)) }
  }
`
