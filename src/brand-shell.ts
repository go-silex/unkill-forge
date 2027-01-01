export const shellStyle = `
  .forge-shell { min-height: 100vh }
  .forge-tray { display: flex; flex-direction: column; gap: var(--forge-space); background: var(--forge-sidebar); border-bottom: 1px solid var(--forge-hairline); padding: var(--forge-space) calc(2 * var(--forge-space)) }
  .forge-tray__sections { display: none; flex: 1; flex-direction: column; gap: calc(3 * var(--forge-space)) }
  .forge-bar { position: relative }
  :where(.forge-bar .forge-brand) { max-inline-size: 70% }
  .forge-drawer { display: block }
  summary.forge-menu { list-style: none; position: absolute; inset-block-start: 0; inset-inline-end: 0; white-space: nowrap }
  .forge-drawer__panel { margin-block-start: var(--forge-space); padding: var(--forge-space); border: 1px solid var(--forge-hairline); border-radius: var(--forge-radius); overflow-wrap: anywhere }
  :where(.forge-drawer__panel) .forge-nav { margin-block-end: calc(2 * var(--forge-space)) }
  @media (width > 45rem) {
    .forge-shell { display: grid; grid-template-columns: clamp(12rem, 19vw, 15rem) minmax(0, 1fr) }
    .forge-tray { position: sticky; top: 0; height: 100vh; height: 100dvh; overflow-y: auto; border-inline-end: 1px solid var(--forge-hairline); border-bottom: 0; padding-block: calc(2 * var(--forge-space)); gap: calc(3 * var(--forge-space)) }
    :where(.forge-bar .forge-brand) { max-inline-size: none }
    /* The document list scrolls alone; on a very short window the whole bar does. */
    .forge-tray__sections { display: flex; min-block-size: 24rem }
    .forge-tray__sections .forge-nav { flex: 1; min-block-size: 0 }
    .forge-drawer { display: none }
  }
  .forge-brand__icon { display: none }
  .forge-search { position: relative; display: flex; align-items: center; max-inline-size: 40rem; margin-block-end: calc(2 * var(--forge-space)) }
  .forge-search__icon { position: absolute; inset-inline-start: calc(1.5 * var(--forge-space)); color: var(--forge-muted); pointer-events: none }
  .forge-search__input { flex: 1; min-inline-size: 0; padding-inline: calc(2.5 * var(--forge-space) + 16px) calc(1.5 * var(--forge-space)) }
  @media (hover: hover) { :where(.forge-search[data-forge-shortcut]) .forge-search__input { padding-inline-end: 4.5em } }
  .forge-search__key { position: absolute; inset-inline-end: calc(1.5 * var(--forge-space)); color: var(--forge-muted); font: inherit; font-size: var(--forge-text-small); pointer-events: none }
  .forge-search__key[hidden] { display: none }
  @media (hover: none) { .forge-search__key { display: none } }
`
export const roomStyle = `
  .forge-room { display: flex; flex-direction: column; height: 100vh; height: 100dvh; overflow: hidden }
  .forge-room [hidden] { display: none }
  .forge-room__bar { flex: none; display: flex; align-items: center; gap: calc(.25 * var(--forge-space)); height: 2.875rem; padding-inline: calc(.5 * var(--forge-space)); border-block-end: 1px solid var(--forge-hairline); background: var(--forge-surface); font-size: var(--forge-text-small) }
  .forge-room__button { flex: none; display: inline-flex; align-items: center; justify-content: center; gap: calc(.75 * var(--forge-space)); min-width: 2.25rem; height: 2.25rem; padding: 0 var(--forge-space); border: 0; border-radius: var(--forge-radius); background: none; color: var(--forge-ink); font: inherit; text-decoration: none; white-space: nowrap; cursor: pointer }
  .forge-room__button:where(:hover, [aria-expanded="true"]) { background: color-mix(in srgb, var(--forge-ink) 8%, transparent) }
  .forge-room__button:where(:disabled) { color: var(--forge-muted); background: none; cursor: default }
  .forge-room__home { display: block; width: 1.25rem; height: 1.25rem; object-fit: contain }
  .forge-room__heading { flex: 1; min-inline-size: 0; display: flex; align-items: center; gap: var(--forge-space); padding-inline: var(--forge-space) }
  .forge-room__heading .forge-title { margin: 0; overflow: hidden; font-size: var(--forge-text-base); letter-spacing: normal; line-height: 1.4; text-overflow: ellipsis; white-space: nowrap }
  .forge-room__access { flex: none; display: flex; gap: calc(.5 * var(--forge-space)); white-space: nowrap }
  .forge-room__navigation { display: flex; align-items: center; gap: calc(.25 * var(--forge-space)); white-space: nowrap }
  .forge-room > .forge-notice { flex: none; margin: var(--forge-space) }
  .forge-room__body { flex: 1; display: flex; min-height: 0 }
  .forge-room__document { position: relative; flex: 1; min-width: 0; min-height: 0; background: var(--forge-page) }
  .forge-room__frame { display: block; width: 100%; height: 100%; border: 0; background: white }
  .forge-room__loading { position: absolute; inset-block-start: var(--forge-space); inset-inline: var(--forge-space); display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: var(--forge-space); pointer-events: none }
  .forge-room__loading > * { pointer-events: auto }
  .forge-room__status { padding: calc(.5 * var(--forge-space)) var(--forge-space); border-radius: var(--forge-radius); background: var(--forge-surface); color: var(--forge-muted) }
  .forge-room__status:empty { display: none }
  .forge-room__status[data-state="ready"] { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0 }
  .forge-room__panel { flex: none; width: clamp(18rem, 27%, 24rem); overflow-y: auto; padding: calc(2 * var(--forge-space)); border-inline-start: 1px solid var(--forge-hairline); background: var(--forge-surface) }
  /* The panel is already a surface: its parts are sections, not boxes. */
  .forge-room__panel .forge-panel-card { padding: calc(2 * var(--forge-space)) 0 0; border-width: 1px 0 0; border-radius: 0; background: none }
  .forge-room__panel-head { display: flex; align-items: center; justify-content: space-between; gap: var(--forge-space); margin-block-end: calc(1.5 * var(--forge-space)) }
  .forge-room__panel-head h2 { margin: 0; font-size: var(--forge-text-heading) }
  .forge-room__button [data-count]:empty { display: none }
  @media (scripting: none) { .forge-room__frame, .forge-comments > :not(noscript) { display: none } }
  @media (max-width: 75rem) {
    .forge-room__label { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap }
  }
  @media (max-width: 45rem) {
    .forge-room__bar { gap: 0; padding-inline: 0 }
    .forge-room__bar .forge-room__button { padding-inline: calc(.5 * var(--forge-space)) }
    .forge-room__heading { flex-direction: column; align-items: start; gap: 0; padding-inline: calc(.5 * var(--forge-space)) }
    .forge-room__heading .forge-title { max-width: 100%; font-size: var(--forge-text-small) }
    .forge-room__access { max-width: 100%; overflow: hidden; font-size: .6875rem; line-height: 1.3 }
    .forge-room__access .forge-badge { padding-block: 0 }
    .forge-room__navigation { position: fixed; inset: auto 0 0; justify-content: center; height: 2.875rem; border-block-start: 1px solid var(--forge-hairline); background: var(--forge-surface) }
    .forge-room:has(.forge-room__navigation:not([hidden])) { padding-block-end: 2.875rem }
    .forge-room__body { flex-direction: column }
    .forge-room__panel { width: auto; height: 60%; border-inline-start: 0; border-block-start: 1px solid var(--forge-hairline) }
  }
`

// Console previews are sized and scaled by the console script through the CSSOM.
export const presenterStyle = `
  .forge-presenter { display: grid; grid-template-columns: minmax(0, 3fr) minmax(16rem, 2fr); gap: calc(2 * var(--forge-space)) calc(3 * var(--forge-space)); align-items: start; align-content: start; min-height: 100vh; min-height: 100dvh; padding: calc(2 * var(--forge-space)) clamp(1rem, 3vw, 2rem); overflow-wrap: anywhere }
  .forge-presenter [hidden] { display: none }
  .forge-presenter__bar { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: var(--forge-space) calc(2 * var(--forge-space)) }
  .forge-presenter__bar .forge-title { flex: 1 1 16rem; margin: 0; font-size: var(--forge-text-heading); letter-spacing: normal; line-height: 1.25 }
  :where(.forge-presenter__bar .forge-title) a { color: inherit }
  .forge-presenter__times { display: flex; gap: calc(2 * var(--forge-space)); margin: 0; font-variant-numeric: tabular-nums }
  :where(.forge-presenter__times) dd { margin: 0; font-size: var(--forge-text-heading); font-weight: 600 }
  .forge-presenter__link { color: var(--forge-muted) }
  .forge-presenter__link:where([data-state="linked"]) { color: var(--forge-ink) }
  .forge-presenter__link:where([data-state="lost"]) { color: var(--forge-ink); font-weight: 600; box-shadow: inset .2em 0 var(--forge-accent); padding-inline-start: var(--forge-space) }
  .forge-presenter__help { grid-column: 1 / -1; margin: 0; color: var(--forge-muted); font-size: var(--forge-text-small) }
  :where(.forge-presenter__stage) .forge-presenter__help { margin-block: var(--forge-space) }
  .forge-presenter__stage, .forge-presenter__side { min-inline-size: 0 }
  .forge-presenter__position { margin: 0 0 var(--forge-space); font-weight: 600 }
  .forge-presenter__screen { position: relative; overflow: hidden; aspect-ratio: 16 / 9; border: 1px solid var(--forge-hairline); background: white }
  .forge-presenter__frame { position: absolute; top: 0; left: 0; width: 1280px; height: 720px; border: 0; transform-origin: 0 0; pointer-events: none }
  .forge-presenter__nav { display: flex; gap: var(--forge-space); margin-block-start: var(--forge-space) }
  :where(.forge-presenter__side) h2 { margin-block: 0 var(--forge-space) }
  :where(.forge-presenter__side) > * + * { margin-block-start: calc(2 * var(--forge-space)) }
  :where(.forge-presenter__notes) li > p { margin-block: 0 }
  @media (max-width: 50rem) { .forge-presenter { grid-template-columns: minmax(0, 1fr) } }
  .forge-audience { overflow: hidden; background: black }
  .forge-audience__frame { display: block; width: 100vw; height: 100vh; height: 100dvh; border: 0; background: white }
  .forge-audience__link { position: fixed; inset-block-end: var(--forge-space); inset-inline-end: var(--forge-space); margin: 0; padding: var(--forge-space) calc(2 * var(--forge-space)); border-radius: var(--forge-radius); background: var(--forge-surface); color: var(--forge-ink); font-size: var(--forge-text-small) }
  .forge-audience__link[hidden] { display: none }
`

export const shellNavStyle = `
  .forge-nav { display: flex; flex-direction: column; gap: calc(2 * var(--forge-space)) }
  .forge-nav__new { justify-content: center; gap: var(--forge-space) }
  .forge-nav .forge-nav__new[aria-current] { background: var(--forge-nav-current); border-color: currentColor; color: var(--forge-on-nav-current) }
  .forge-nav__documents { flex: 1 1 auto; min-block-size: 0; overflow-y: auto; margin: -4px; padding: 4px }
  .forge-drawer .forge-nav__documents { max-block-size: 60vh }
  .forge-nav__folders { margin-block-start: calc(2 * var(--forge-space)) }
  .forge-nav__label { margin: 0; padding: calc(.5 * var(--forge-space)) calc(1.25 * var(--forge-space)); color: var(--forge-muted); font-size: var(--forge-text-small) }
  .forge-nav__folders .forge-nav__link:not([aria-current]) .forge-nav__icon { color: var(--forge-folder) }
  .forge-nav__folders .forge-nav__icon path { fill: currentColor }
  .forge-nav__admin { padding-block-start: var(--forge-space); border-block-start: 1px solid var(--forge-hairline) }
  .forge-nav:has(.forge-nav__admin) + .forge-account { border: 0; padding: 0 }
  .forge-nav__link { display: flex; align-items: center; gap: calc(1.25 * var(--forge-space)); min-height: var(--forge-control-height); padding-inline: calc(1.25 * var(--forge-space)); border-radius: var(--forge-radius); color: var(--forge-ink); text-decoration: none; font-weight: 500; overflow-wrap: anywhere }
  .forge-nav__link:where(:hover) { background: color-mix(in srgb, var(--forge-ink) 5%, transparent) }
  .forge-nav__link:where([aria-current]) { background: var(--forge-nav-current); color: var(--forge-on-nav-current) }
  .forge-nav__link:where(:not([aria-current])) .forge-nav__icon { color: var(--forge-muted) }
  .forge-nav__icon { flex: none }
  .forge-nav__pending { flex: none; inline-size: .5rem; block-size: .5rem; margin-inline-start: auto; border-radius: 50%; background: var(--forge-accent) }
  .forge-places { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr)); gap: calc(2 * var(--forge-space)); margin: 0; padding: 0; list-style: none }
  .forge-places > li { padding: calc(1.5 * var(--forge-space)) calc(2 * var(--forge-space)); border: 1px solid var(--forge-hairline); border-radius: var(--forge-radius); background: var(--forge-surface); overflow-wrap: anywhere }
  .forge-places a { display: inline-flex; align-items: center; min-block-size: var(--forge-control-height); margin-inline-end: var(--forge-space); font-weight: 600 }
  .forge-places p { margin: 0 }
  .forge-account { margin-block-start: auto; padding-block-start: calc(2 * var(--forge-space)); border-block-start: 1px solid var(--forge-hairline); overflow-wrap: anywhere }
  :where(.forge-account__trigger, .forge-account-menu__item, .forge-account-menu__group button) {
    min-height: var(--forge-control-height); padding: var(--forge-space); border: 0; border-radius: var(--forge-radius);
    font: inherit; color: inherit; background: transparent; text-align: start; cursor: pointer;
  }
  .forge-account__trigger, .forge-account-menu__item { display: flex; align-items: center; width: 100% }
  .forge-account__trigger { gap: var(--forge-space) }
  .forge-account__trigger:where(:hover, :focus-visible), .forge-account-menu__item:where(:hover, :focus-visible, [aria-current]) { background: var(--forge-page) }
  .forge-account__identity { flex: 1; min-inline-size: 0 }
  :where(.forge-account__identity) > span { overflow-wrap: anywhere }
  .forge-account__name { display: block; font-weight: 600 }
  .forge-account__role, .forge-account-menu__email { display: block; color: var(--forge-muted); font-size: var(--forge-text-small) }
  .forge-account__chevron { flex: none; color: var(--forge-muted) }
  .forge-account-menu {
    padding: var(--forge-space); border: 1px solid var(--forge-hairline); border-radius: calc(1.5 * var(--forge-radius));
    background: var(--forge-surface); color: var(--forge-ink); box-shadow: 0 .35rem 1.3rem rgb(0 0 0 / .22);
    font: inherit; overflow-wrap: anywhere;
  }
  .forge-account-menu__header { padding: var(--forge-space); margin-block-end: calc(.5 * var(--forge-space)); border-block-end: 1px solid var(--forge-hairline) }
  .forge-account-menu__item { text-decoration: none }
  .forge-account-menu__item:where([aria-current]) { box-shadow: inset .2em 0 var(--forge-accent) }
  .forge-account-menu__group { display: flex; min-inline-size: 0; margin: var(--forge-space) 0 0; padding: 0 var(--forge-space); border: 0 }
  :where(.forge-account-menu__group) > legend { padding: 0; color: var(--forge-muted); font-size: var(--forge-text-small); font-weight: 600 }
  :where(.forge-account-menu__group) > button { flex: 1; border: 1px solid var(--forge-hairline); font-size: var(--forge-text-small); font-weight: 600; text-align: center }
  :where(.forge-account-menu__group) > button:where(:not(:last-of-type)) { border-start-end-radius: 0; border-end-end-radius: 0 }
  :where(.forge-account-menu__group) > button:where(:not(:first-of-type)) { border-start-start-radius: 0; border-end-start-radius: 0; border-inline-start: 0 }
  :where(.forge-account-menu__group button) > svg { vertical-align: middle }
  :where(.forge-account-menu__group) > button:where(:hover, :focus-visible) { background: var(--forge-page) }
  :where(.forge-account-menu__group) > button:where([aria-pressed="true"]) { background: var(--forge-accent); color: var(--forge-on-accent) }
  @media (forced-colors: active) {
    :where(.forge-account-menu__group) > button:where([aria-pressed="true"]) {
      background: Highlight; color: HighlightText; border-color: Highlight; forced-color-adjust: none;
    }
  }
  .forge-account-menu__separator { margin: var(--forge-space) 0 calc(.5 * var(--forge-space)); border: 0; border-block-start: 1px solid var(--forge-hairline) }
  @supports selector(:popover-open) {
    .forge-account-menu {
      position: fixed; inset: auto auto var(--forge-space) var(--forge-space); margin: 0;
      width: min(18rem, calc(100vw - 2 * var(--forge-space)));
      max-height: calc(100vh - 2 * var(--forge-space)); max-height: calc(100dvh - 2 * var(--forge-space)); overflow: auto;
    }
    @supports (anchor-name: --a) and (position-area: block-start span-inline-end) and (position-try-fallbacks: flip-block) {
      :where(.forge-tray__sections) .forge-account__trigger { anchor-name: --forge-account-tray }
      :where(.forge-drawer__panel) .forge-account__trigger { anchor-name: --forge-account-drawer }
      :where(.forge-tray__sections) .forge-account-menu { position-anchor: --forge-account-tray }
      :where(.forge-drawer__panel) .forge-account-menu { position-anchor: --forge-account-drawer }
      .forge-account-menu {
        inset: auto; position-area: block-start span-inline-end; justify-self: start; margin-block: var(--forge-space);
        width: min(calc(100vw - 2 * var(--forge-space)), max(14rem, anchor-size(width, 14rem)));
        position-try-fallbacks: flip-block, --forge-account-viewport;
      }
      @position-try --forge-account-viewport {
        position-area: none; inset: auto auto var(--forge-space) var(--forge-space); margin: 0;
        width: min(18rem, calc(100vw - 2 * var(--forge-space)));
      }
    }
  }
  @supports not selector(:popover-open) {
    .forge-account__trigger { display: none }
    .forge-account-menu { box-shadow: none }
  }
`
