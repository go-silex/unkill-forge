# Slide decks that keep their comments

Comments in the reading room attach to a slide or to a passage you selected. When you publish a new revision, Forge looks for each comment again in the new document. Stable slide keys let it find the right slide even after you insert, remove or reorder slides. This guide shows the two supported patterns and what happens without them. The [detection rules](../../docs/spec.md#guest-page) in the specification are the reference.

## Three different things

| Concept               | Where it comes from                                                                                                                  | What it does                                                                                                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Navigation anchor** | An element `id`, such as `<section id="method">`, used by a link or the URL hash (`#method`)                                         | Lets your deck, or the reading room on a page without slides, scroll or jump to a place. It does not identify a slide for comments or notes.                                                                      |
| **Slide identity**    | A ForgeDeck v1 key or a `data-forge-slide` value. Without a complete set of unique keys, the slide's position (1, 2, 3…)             | Decides which slide a slide comment and speaker notes belong to in the next revision.                                                                                                                             |
| **Quoted passage**    | The text you select, with up to 32 characters of context on each side, the slide it starts on and the path of the element holding it | Finds the same words with the same context again. When that no longer singles out one passage, the comment moves to the Orphaned list. Without slide keys, a copy at the old position can take its place (below). |

An `id` that matches a slide's name looks like an identity but is not one: [`positions.html`](positions.html) has an `id` on every slide and is still keyed by position.

## Supported patterns

Use one of these and give **every** slide a key that is:

- unique in the deck and nonempty, with at most 100 characters;
- stable: it stays with the slide's content when you insert, remove or reorder slides, and is never derived from the slide's position.

**ForgeDeck v1** ([`forgedeck.html`](forgedeck.html)). Your deck script declares the slides, their order and keys, and lets Forge follow and drive it:

```js
window.ForgeDeck = {
  version: 1,
  slides: () => slides.map((el) => ({ el, key: el.dataset.key })),
  current: () => current + 1, // 1-based
  go: (index) => show(index - 1),
  onChange(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}
```

**Declarative keys** ([`attribute.html`](attribute.html)). Mark each slide with `data-forge-slide`. No script is required, and you can keep an `id` for your own navigation:

```html
<section class="slide" id="method" data-forge-slide="method">
```

For comparison, [`positions.html`](positions.html) has no keys and [`duplicate-keys.html`](duplicate-keys.html) repeats `method`. With `data-forge-slide`, one empty, overlong or repeated value makes Forge key the whole deck by position. With ForgeDeck, a missing or repeated key does the same. An empty or overlong ForgeDeck key, like any other invalid declaration, makes Forge reject the declaration and detect the deck with the other rules, such as `data-forge-slide`. [`page.html`](page.html) is a scrolling page: its `section` IDs are navigation anchors, and it has no slides. On a page, the reading room offers no slide comments.

## What keys preserve

All four decks share the same three slides (Morning survey, Method, Results), each with the same footer, _Field notes from the coastal station · Questions welcome_. On revision 1 a reader leaves three comments:

1. a quote on _The tide turned an hour earlier than the chart predicted._ (slide 1);
2. a quote on _Questions welcome_ in the Method footer (slide 2), text that appears on every slide with the same context;
3. a slide comment on Method (slide 2).

Revision 2 inserts an Agenda slide in front, with the same footer, and swaps Method and Results. Revision 3 then removes the tide sentence. The [browser check](../../test/visual/decks.spec.ts) records where the reading room lists and highlights each comment:

| Comment                                  | Stable unique keys (ForgeDeck, `data-forge-slide`)                | No keys or a repeated key                      |
| ---------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------- |
| Quote on a unique passage                | Slide 2, highlighted on that sentence. Orphaned after revision 3. | Same                                           |
| Quote on text repeated on several slides | Orphaned: nothing proves which copy it named                      | Same                                           |
| Slide comment                            | Slide 4, Method                                                   | Slide 2, now Morning survey: a different slide |

**What positional fallback preserves.** A quote is found again wherever its slide moves while its exact words and saved context still single out one passage in the document. The context is up to 32 characters on each side, within the slide. Keys do not change what a quote needs. Editing the quoted words or the text right next to them orphans the comment. An orphaned comment is never drawn at a stale position.

**What only keys preserve.** Slide comments and speaker notes. Without keys Forge looks for them at their old position. After an insert or reorder they silently attach to whichever slide now sits there. A slide comment is orphaned only when its position no longer exists. With keys, a slide comment follows its slide and is orphaned when you remove that slide.

[Speaker notes](../../docs/mcp.md#speaker-notes-and-comments) follow the same rule: in a deck without stable keys, send the reordered notes in the same `publish`.

### Repeated text

When a page or deck changes, a quote keeps its highlight only if its text and saved context appeared once in the revision it was posted on and still appear once. If either holds several copies, the comment is orphaned: its thread and quoted text stay in the panel, and nothing is highlighted. A slide key or an `id` does not change this, because a revision can move it to another copy. To quote repeated text so that it survives a change, include words that differ. A quote on a document that has not changed stays where it was posted.

Forge cannot see one case: a revision that removes the only copy and adds the same text, in the same context, somewhere else.

Three limits also orphan a quote on text that appeared once:

- **The original revision is gone.** Forge keeps the last 20 revisions by default (`REVISION_RETENTION`). Past that, a quote is orphaned even if later revisions changed only images.
- **A script writes the text.** Forge compares the published HTML without running it, so after the document changes it cannot find the quoted text in the original.
- **The document is too large or unusual.** Forge does not read an original above 2 MiB, embedded images included, or above 50,000 elements, attributes and comments. It also skips the few constructs browsers read differently, such as a `select` holding more than options. Every quote on that document is then orphaned after a change.

## Selecting text in a deck that advances on click

Many decks advance when you click a slide. In the reading room, finishing a pointer selection keeps the deck on the same slide so you can comment on the passage. A plain click still advances. Both example decks advance on click and the browser check covers both gestures.

## Try it

- Open any file in this folder directly in a browser: the files are self-contained, with no external assets.
- Ask your [MCP agent](../../docs/mcp.md) to publish one as `index.html`, comment in the reading room, then publish a revision that inserts or moves a slide.
- Contributors can rerun the browser check with `bun run test:visual --examples`. It publishes these files to an isolated local Forge with synthetic content.
