export const catalogueControlsStyle = `
  .forge-catalogue-controls {
    display: grid; grid-template-columns: minmax(12rem, 1fr) 11rem 9rem 12rem auto;
    gap: var(--forge-space); width: 100%; margin: 0;
  }
  :where(.forge-catalogue-controls label) { min-width: 0; font-size: var(--forge-text-small) }
  .forge-catalogue-controls input, .forge-catalogue-controls select { width: 100%; min-width: 0 }
  .forge-catalogue-controls > .forge-button { justify-content: center }
  .forge-catalogue-summary {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: var(--forge-space); margin-block: var(--forge-space); color: var(--forge-muted); font-size: var(--forge-text-small);
  }
  .forge-catalogue-summary p { margin: 0 }
  .forge-catalogue-views { display: inline-flex; padding: 2px; gap: 2px; border-radius: var(--forge-radius); background: color-mix(in srgb, var(--forge-ink) 6%, var(--forge-page)) }
  .forge-catalogue-views button {
    min-width: 44px; min-height: max(44px, var(--forge-control-height)); padding-inline: var(--forge-space);
    border: 1px solid transparent; border-radius: calc(.8 * var(--forge-radius));
    font: inherit; color: var(--forge-muted); background: none; cursor: pointer;
  }
  .forge-catalogue-views [aria-pressed="true"] { background: var(--forge-surface); border-color: var(--forge-hairline); color: var(--forge-ink); font-weight: 600 }
  @media (forced-colors: active) {
    .forge-catalogue-views [aria-pressed="true"] { background: Highlight; color: HighlightText; border-color: Highlight; forced-color-adjust: none }
  }
  @media (max-width: 71rem) {
    .forge-catalogue-controls { grid-template-columns: repeat(2, minmax(0, 1fr)) }
    .forge-catalogue-controls__search { grid-column: 1 / -1 }
  }
  @media (max-width: 45rem) {
    .forge-catalogue-controls { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr) }
    .forge-catalogue-summary { margin-block: calc(.5 * var(--forge-space)) }
  }
`
