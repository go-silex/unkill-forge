# Changelog

## Unreleased

## v3.1.0 — 2027-01-02

**Upgrade from v3.0.1:** apply D1 migration `0037` before activating the new Worker; `bun run deploy` does both in that order. There is no new setting.

**Folder names, sharing with the client and the client preview need a folder family.** Without one in `CATALOGUE_FACETS`, Manage offers none of the three: see [Catalogue filters](docs/self-hosting.md#catalogue-filters) to set it up.

- Administrators can name each folder under **Administration → Folders**, which replaces the tag value wherever Manage shows the folder. Members see every named folder, even empty; an external person only sees a folder when they can read one of its documents.
- From a folder, **Share with the client** opens the documents you choose to the folder's client group. You review the list first, then see the result for each document. Nothing is selected in advance, a document changed since the review is not shared, and documents added to the folder later stay as they are.
- **Preview as the client**, in a folder, lists the documents its client group can read. It opens to people who manage a document of the folder, and only gives the number of the documents they cannot open themselves.
- Notices and review pages are evenly spaced, without large gaps around tables and sentences.

## v3.0.1 — 2027-01-01

No D1 migration and no new setting: deploy the new Worker over v3.0.0.

- **Documents open without a page in between.** Opening a document from Manage showed a **Continue to Forge** page every time. Forge now signs the browser in to the read host once per session, then opens the next documents directly. It signs in again after you change account, sign out or when the session has to be checked again.
- **The first opening is quieter.** The **Continue to Forge** button shows only if the page is still there after two seconds, or at once without JavaScript.
- **Documentation:** links to the repository, the demo and the Cloudflare deploy button use the repository's new address.

## v3.0.0 — 2027-01-01

Forge has a new, neutral look. It opens on recent documents, under your folders if you set them up, shows a document over the whole window, and says in plain words who can read it.

### Before you upgrade

- **Breaking, delegated mode only:** Forge speaks one [authority contract](docs/authority-contract/README.md), version 3. Versions 1 and 2 are removed. The Worker and `bun run deploy` refuse `AUTHORITY` with `"mode":"delegated"` or `"mode":"contextual"` and name the configuration to use: `"contextual-inherited"` with `"contractVersion":"3"`. Forge never switches by itself, and an installation in use on version 1 or 2 does not change version: keep it on its current release until the application answers version 3, then start a new, empty one ([upgrade note](docs/authority-contract/README.md#upgrading-from-contract-version-1-or-2)). Standalone installations are unchanged.
- **Upgrade:** apply [D1 migrations 0033 to 0036](docs/self-hosting.md#upgrades-maintenance-and-backups) in order before activating the new Worker. Documents, readers, links and supplied covers do not change. 0033 marks automatic covers for replacement, 0034 prepares archiving, 0035 prepares documents that do not follow the access of their context, and 0036 adds two indexes for **My documents**.
- **Before going back to an earlier release:** in delegated mode, its Worker ignores the choice to close a document to its context, so the people of that context can read it again. In every mode, it lists archived documents again. See the [upgrade notes](docs/self-hosting.md#upgrades-maintenance-and-backups).
- **Upgrade:** delete `MANAGE_NAVIGATION`, `PUBLIC_GALLERY_LAYOUT` and `MCP_ALLOWED_ORIGINS` from your configuration; `bun run deploy` stops and names each one still there. Manage uses the sidebar, or a menu on a narrow screen. In **Grid**, the public gallery features its first result when it has a cover and is not the only one. MCP refuses requests sent from a web page, as it already did by default.
- A theme can now set the sidebar background, the current sidebar entry, the page background image, the card corners, and the title's font, weight, case, colour and highlight. The [property list](docs/self-hosting.md#css-custom-properties) is now the whole theme contract: existing themes still load, but class names may change without notice. With a theme, the public gallery title follows the title properties too, so it is bolder unless you set `--forge-title-weight: 400`.
- **Upgrade:** your own accent and theme still apply. A theme that relied on other defaults should be checked against the [property list](docs/self-hosting.md#css-custom-properties), for example the former cream page, brick accent or 44-pixel controls.

### New look

- New default look: neutral black, white and greys, smaller controls with a mouse and 44-pixel ones on a touch screen, one toolbar for search, filters, order and view, and folders that show their latest cover. Filters stay closed until you open them, so a phone shows documents first.
- The Share and Details panels are plain sections instead of nested boxes. Lists no longer repeat the slug, version number and tag prefixes, which stay in **Details**. **Share** names the groups to your team and only tells someone outside whether an external group has access.

### Finding a document

- Open the catalogue on folders, for example one per client: add `"folders":true` to one [`CATALOGUE_FACETS`](docs/self-hosting.md#catalogue-filters) family. The home page shows a card per folder with its number of documents and latest cover, then recent documents; the catalogue's sidebar lists the same folders. Search, sort and the other filters work inside a folder, and **Unfiled** gathers the rest. A folder only shows what you can already read and never gives access. Without the setting, nothing changes.
- Cards show the whole cover in the same frame, never cropped. An automatic cover of a page to read is now a portrait view of its first page; a slide deck keeps a landscape cover. Forge replaces existing automatic covers in the background, one at a time, without republishing.
- The Manage sidebar now follows documents: **New**, all documents, **My documents**, **Favourites**, then one **Administration** entry and your account. If you are not an administrator, **Groups** and **Short links** are in your account menu. Document search is at the top of each page.
- **My documents** lists the documents you own, and combines with search, filters, sort and Favourites.
- The catalogue uses the whole width of the window: a wide screen shows more columns. **Grid** and **List** are next to the sort menu.
- The Manage catalogue shows **Apply** only when its filters cannot apply by themselves, for example without JavaScript.

### Opening and managing a document

- A document now opens over the whole window under one bar: home, back, title, who has access, Comment, Share, Details and Full screen. No panel is open at first, the keyboard goes straight to the document, and Back returns to the same filters and place in the list.
- **Share** and **Details** open beside the document, from its bar or from its card in the catalogue, each at its own address. **Share** says in one sentence who can read the document, then separates access in the team from access outside it. **Details** holds the owner, dates, versions, files and tags, and says that the link stays the same from one version to the next. Going from one panel to another keeps the slide and a comment being typed.
- A document has one page. Its former page, `/artefacts/<slug>`, now leads to the **Details** panel; **Read and comment** and **Open without comments** are gone. The result of an action appears in the panel where you started it, and restoring a deleted document keeps you on the list of deleted documents.
- **Details** now has fields for the title and, when folders or types are configured, for each of them: choose a value in use or add a new one. Your other tags stay. Moving a document to another folder does not change who can read it.
- A Manager can archive a document from **Details** and bring it back. A **Status** filter in the catalogue shows archived documents, and an archived document says so when you open it. Before archiving, Forge says that everyone who can read it keeps their access, including outside the team.
- **Details** shows Managers when and by whom a document was shared outside the team, and when that sharing ended, including past changes that Forge had recorded. In delegated mode, it does not name groups or other people.
- Restoring a version, renaming a document and transferring its ownership now ask for confirmation.

### Access and sharing

- Cards, the document page, the reading room and the catalogue filter now name who can read a document with the same words: **Private**, **Team**, **Internal** or **Public**, with **Client** and **Share link** added when they apply. These replace **Groups** and "Not public, no groups". A saved catalogue address with `visibility=groups` opens the list without that filter: choose **Team** or **Client** instead.
- Manage and the reading room say **document** instead of artefact, and name access and sharing in plain words, in English and French: **Who can access this document?**, **Manage access**, **Team link**, **Create a share link**, **Disable link** and **Your role**. URLs, MCP tools and error codes are unchanged.
- After changing access, creating or disabling a share link, or restoring a version or a deleted document, the notice says the access level now stored and what stays open outside: public access, client groups or share links. When nothing changed, it says so.
- Next to each active share link, **Open as recipient** opens the page its recipient gets, in a new tab. It counts as a visit.
- The comment form says in one sentence who will see a comment. Showing it outside the team is a checkbox, offered only when someone outside can read the document; it names those groups and starts unchecked for every comment.

### Delegated mode

- In delegated mode, a Manager chooses in the Share panel whether everyone inside keeps their usual rights on a document, or only the people and groups chosen for it can read it. The review shows this choice before and after, next to the groups, public access and links that remain. The owner and administrators can still read the document.
- In delegated mode, **Details** shows the names your application gives for the owner and the authors of versions. Without a name, it says so and shows the reference. Forge asks once each time a document opens and never stores the names.
- In delegated mode, the reference of the context and the list of your powers moved to the advanced settings in **Details**.
- In delegated mode, `get_artefact` and `set_audience` say with `inheritsAccess` whether internal people have, on a document, the rank they hold in its context.
- In delegated mode, an assistant can create a document without the access its context gives, or turn that access off or on later. Off, only the owner, the administrators and the access you add open it. Creating or restoring such a document no longer needs the power to open it to the context. The trash says what a restore will really bring back.
- In delegated mode, the MCP instructions now tell agents that short links are public and need explicit approval, as in standalone.

### MCP

- An Editor can correct a document's title through MCP without publishing a new version. The change is refused if the document changed in the meantime.
- A Manager can archive a document and bring it back through MCP. An archived document leaves the catalogue, search and the public gallery; its address, readers, links, comments and history keep working.

### Administration

- **Administration** is now one page for administrators. It lists members, groups, robots, inactive owners, deleted documents and redirects, says what each one is for, and shows what is waiting, such as access requests. Every page keeps its address.
- Instance operators can keep every document open to internal members with [`REQUIRE_INTERNAL_ACCESS`](docs/self-hosting.md). Manage and MCP then refuse to restrict a document. Documents already restricted stay so until someone changes them, and administrators can list them.

## v2.30.0 — 2026-12-30

- `GET /health` on the read origin lets a monitor confirm that a hostname is served by a live Forge engine. It does not check storage or sign-in: the [spec](docs/spec.md#7-read-host) describes the response and its limits.
- After a revision, a comment on repeated text no longer moves to another identical copy. It keeps its highlight only if its text and context appear once both in the revision it was posted on and in the current one; otherwise it is listed as orphaned with its quote, and nothing is highlighted, even if a slide key or an `id` named the passage. This applies to existing comments and to quotes added through MCP. A quote is also orphaned once its original revision is no longer retained, even if the document has not changed since, or when a script writes the quoted text and the document changes ([limits](examples/decks/README.md#repeated-text)).
- An MCP client that identifies itself with a metadata document URL (CIMD) can no longer connect if that URL redirects. The client must use the address that serves the document directly. Forge fetches each document again on first use after the upgrade.

## v2.29.0 — 2026-12-25

- In delegated mode, a global administrator can end every session, MCP connection and personal API token of one person at once under **Reset access** in Manage, even if the application has already deactivated that person. It is not a ban: [Access reset](docs/delegated-operations.md#access-reset) describes its limits and how to verify it.
- When you publish uploads and inline files together, Forge checks every upload before storing anything, so an expired or mismatched one leaves no inline file in storage. An upload still valid at that check no longer fails if its hour ends while the inline files are being stored.

## v2.28.0 — 2026-12-23

- Instance operators can restrict who opens new external access with `EXTERNAL_SHARING` ([ADR-0003](docs/adr/0003-restricted-external-sharing.md)). When on, making an artefact public, granting an external group, creating a share link, pointing a short link at one or restoring an exposed artefact from trash also needs membership of one designated internal group; the whole operation is refused otherwise. Off by default: existing instances are unchanged.
- With `EXTERNAL_SHARING` on, Manage and MCP explain in English and French what you can still do without the External sharing capability, and tell a refusal from a temporary outage. Admins see on **Groups** whether external sharing is restricted and who can open it, and manage those people in the designated group.
- In the reading room, readers can comment on selected text in a scrolling page without slides. The passage shows before posting, and choosing the thread later scrolls to and highlights it, or lists it as orphaned if a revision removed it.
- Selecting a document in the Manage catalogue now opens it in the reading room, in list and grid views. Its files, history, access and canonical address remain one click away under **Details**.
- Removing a redirect in Manage is refused as a conflict when its destination changed since the page was shown. Reload a redirects page opened before the upgrade to remove an entry from it.
- Instance operators can start a new installation in delegated mode (`AUTHORITY`), where an application decides who people are and which groups and administration they have, under contract version 1 of [ADR-0002](docs/adr/0002-delegated-authorization-contract.md). The Worker and `bun run deploy` refuse an incomplete or contradictory configuration. [Starting delegated mode](docs/delegated-operations.md#starting-delegated-mode) lists what is supported: an installation already in use cannot be converted. Installations without the setting stay standalone, unchanged.
- **Upgrade:** apply [D1 migration 0029](docs/self-hosting.md#upgrades-maintenance-and-backups) before activating the new Worker. It prepares durable creator and owner references for delegated people and services; existing members, documents and access are unchanged.
- **Upgrade:** apply [D1 migration 0030](docs/self-hosting.md#upgrades-maintenance-and-backups) before activating the new Worker. It prepares document grants to application groups for delegated mode; existing grants, groups and access are unchanged.
- **Upgrade:** apply [D1 migration 0031](docs/self-hosting.md#upgrades-maintenance-and-backups) before activating the new Worker. It prepares one-use cover addresses for delegated Manage pages, valid for at most 60 seconds; standalone and public covers are unchanged.
- **Upgrade:** apply [D1 migration 0032](docs/self-hosting.md#upgrades-maintenance-and-backups) before activating the new Worker. It prepares document contexts for a future delegated mode; existing documents get none, and their access is unchanged.
- In delegated mode, a private page opens at one revision: its resources come from that revision for at most 5 minutes, even if a new one is published meanwhile, and every navigation is decided again. After access is withdrawn, any tab of the same session can still read the files of a revision it had opened until those 5 minutes end, and nothing else. Standalone reading, public addresses, share links and retention are unchanged.
- Application developers can implement the three provider endpoints that [ADR-0002](docs/adr/0002-delegated-authorization-contract.md) now fixes: actor facts, group descriptions or search, and the people who may receive a document's ownership, over mutual TLS.
- In delegated mode, Manage shows each person their current rights and groups with the application as their source, lists and revokes their own agent connections apart from their API tokens, even while the application is unavailable, and tells a refusal from an outage. The [provider prerequisites and administrator recovery](docs/delegated-operations.md#provider-prerequisites-and-recovery) are documented. Standalone installations are unchanged.
- In delegated mode, members filter the Manage catalogue by a group they find with **Find a group**. The search offers only groups the application shows them as active; some may have no document they can read. Standalone installations keep the group menu.
- Instance operators can start a new, empty installation under the [contextual contract](docs/adr/0004-single-authority-contract.md), version 2, with `"mode":"contextual"` and `"contractVersion":"2"` in `AUTHORITY`. The Worker and `bun run deploy` refuse it without either key, or with any `EXTERNAL_SHARING`: the application gives the right to open to external groups and to anyone separately, by context. That version is [removed since](docs/adr/0004-single-authority-contract.md). Version 1 and standalone installations are unchanged.
- Instance operators can start a new, empty installation under [contract version 3](docs/authority-contract/README.md), with `"mode":"contextual-inherited"` and `"contractVersion":"3"` in `AUTHORITY`. Internal people then have the rank they currently hold in the context of each document, which the application can change at any time without a write to the document. No document stores or accepts an internal access level, and creating one or restoring one from trash needs the power to open to its context internally. Existing installations do not change.
- Under contract version 3, a new installation can reach an application Worker of the same Cloudflare account through a [private Service binding](docs/authority-contract/README.md#private-channel-to-a-worker-of-the-same-account), chosen with `service` in `AUTHORITY`, without a public authority endpoint. `bun run deploy` checks the binding's target and instance. Mutual TLS stays the default and the only channel of versions 1 and 2.
- Under the [contextual contract](docs/authority-contract/README.md#creation), agents create a document in a context the person chose: MCP lists the possible choices when one is needed and never replaces a withdrawn choice. An optional Manage form, in English and French, prepares that choice and shows the initial audience separately.
- Under the same contract, opening an existing document to anyone new needs the matching power in its own context: one for internal access, one for external groups, one for public access and links. MCP `set_audience` shows the current groups before it changes them. Editing, reducing and revoking need no such power.
- Under the same contract, Manage shows a document's context and what each person may open in it apart from its owner, visibility and audience. A Manager finds a group from the document, reviews what a change keeps, adds and removes, then confirms it. MCP `list_groups` searches in the context of one document. Both say why an option is unavailable, explain refusals in English and French, and tell them from an outage.
- An MCP client connected through OAuth stays connected as long as it is used: its authorization now ends after 90 days without use, instead of seven days after approval even when in use. Existing connections that have not expired get the new period at their next refresh. No connection dies by itself after seven days any more, even for a stolen token or a person who left: revoke the connections you no longer trust, and remove departing members or use directory sync. Before rolling back to an older Worker, read the [upgrade notes](docs/self-hosting.md#upgrades-maintenance-and-backups).
- HTML authors can follow a [guide with example decks](examples/decks/README.md) that keep comments on the right slide and passage when slides are inserted, reordered or removed, and see what a deck without stable keys loses.

## v2.27.0 — 2026-12-16

- Human administrators can change an active robot's role in **Bots and API tokens**. A role change revokes its existing tokens and requires fresh upload receipts. An Admin robot has full Forge permissions through MCP; Forge still requires at least one active human Admin.
- [Directory Sync](docs/self-hosting.md#directory-sync) provisions and offboards members, synchronizes groups and memberships, and compares directory records with Forge without waiting for browser sign-in. Each source uses its own rotatable bearer secret. OIDC still authenticates members and denies admins declared external.
- Manage filters groups by kind, affiliation and status, and marks archived grants inactive. Admins can inspect directory bindings, edit provider-owned group slugs, and link or unlink groups. Linking or unlinking clears the membership but preserves grants. Operators can disable manual group creation.
- MCP clients can filter groups by kind, status or directory binding and grant artefact access by slug or external binding.
- **Upgrade:** apply D1 migrations `0027` and `0028` before activating the Worker, and remove `groupsClaim` from `AUTH_PROVIDERS`. Existing memberships and grants survive, but sign-in no longer updates group memberships. Reconcile inherited memberships before relying on them. Directory Sync does not accept `.` or `..` as subjects or external IDs. Replace them at the source before enabling sync, and remove any affected old members through Manage.

## v2.26.0 — 2026-12-16

- Instance operators can use [one Google sign-in for a fixed list of Workspace administrators](docs/self-hosting.md#google-workspace-administrators). Forge pins each new administrator's Google subject on their first verified sign-in.
- **Upgrade:** apply [D1 migration 0026](docs/self-hosting.md#upgrades-maintenance-and-backups) before enabling Google Workspace administrator admission. Existing sign-in modes are unchanged.

## v2.25.0 — 2026-12-15

- Instance operators can [nominate verified OIDC administrators](docs/self-hosting.md#named-oidc-administrators) who each receive admin access at first sign-in. Existing installations keep the legacy `ADMIN_EMAILS` behavior unless they opt in. No new database migration is required.

## v2.24.0 — 2026-12-15

- Instance operators can [move an existing member to another sign-in provider](docs/self-hosting.md#move-a-member-to-another-sign-in-provider) without changing their documents, history or URLs. The member signs in again and reconnects their MCP clients. Matching email addresses never link accounts.
- **Upgrade:** apply [D1 migration 0025](docs/self-hosting.md#upgrades-maintenance-and-backups) before activating the new Worker. Wait for rollout to finish before moving a member. Upgrading alone does not move anyone.

## v2.23.0 — 2026-12-14

- Browse the [read-only Éditions demo](https://go-silex.github.io/unkill-forge/) without a Forge account. Follow the same shore walk from outline to internal review in the [local demo](examples/demo/README.md).
- Self-hosters can [move Manage navigation into Menu or use equal-width public cards](https://github.com/go-silex/unkill-forge/blob/v2.23.0/docs/self-hosting.md#layout-settings) independently, with or without a theme. Existing installations keep the sidebar and illustrated lead by default.
- Star documents in Manage and choose **Favourites** to find them again on any device. Only you see your selection. On small screens, **Filters** folds away without hiding your active criteria.
- Manage updates the catalogue as you change filters or pause typing. Configure [tag families](docs/self-hosting.md#catalogue-filters) to combine menus such as Client and Type with a granted group. `list_artefacts` accepts multiple exact `tags` and a `group` even without menu configuration.
- Preview the [public showcase](examples/showcase/README.md) locally with `bun run showcase`. Browse three redistributable publications in Éditions, Atlas, Press or Relay without changing a deployment.
- Run [the local demo](examples/demo/README.md) to try Forge with synthetic publications, revisions and comments, or start with an empty catalogue. The optional gallery runs only in the demo.
- Self-hosters can use the [Atlas, Press and Relay reference themes](examples/themes/README.md) to customise Forge pages with three distinct light and dark styles. Published artefact content is unchanged.
- An empty catalogue points internal members to a first publication prompt on **Connect an agent** and tells external readers how to request access. Empty searches always offer **Clear filters**.
- **Upgrade:** apply [D1 migration 0024](docs/self-hosting.md#upgrades-maintenance-and-backups) before activating the new Worker. `bun run deploy` applies migrations first. No new bindings or configuration changes are required.

## v2.22.1 — 2026-12-13

- Link inspectors, WhatsApp, X and browsers now get the same page with Open Graph and X metadata, including through short links. Public and actively shared HTML entries use the current Forge cover without a new upload. Stored files and private canonical pages are unchanged.
- Partial downloads and cache validators refer to the HTML as served, including when a generated cover becomes available.
- Upgrade: no D1 migration, binding or configuration change.

## v2.22.0 — 2026-12-13

- Public HTML pages and active share links now show Open Graph and X cards to preview fetchers such as WhatsApp and X, including after a short-link redirect. Cards reuse the supplied or automatically generated cover of the current revision. A share's image URL stops working when that share is revoked; third parties may keep previously fetched copies.
- Manage now opens on a compact list with small covers, visible access and a separate Read action. The detail page puts the document next to its audience, and the reading room keeps comments beside the document on wide screens and below it on phones.
- The opt-in public gallery now highlights the first result when it has a cover and other results follow. Search, tags and list view still work without covers. `PUBLIC_INDEX` stays off by default. Published HTML keeps its own styles.
- Instance themes can target the current revision with `.forge-detail__current`, the manager’s audience controls with `.forge-detail__access` and the Manage tag input with `.forge-tag-filter`. Scope public select styles to `.forge-public-search .forge-tag-filter`. See [theme migration](https://github.com/go-silex/unkill-forge/blob/v2.30.0/docs/self-hosting.md#migrating-catalogue-and-detail-rules) for catalogue, detail and reading-room hooks.
- Upgrade: no D1 migration, binding or configuration change.

## v2.21.2 — 2026-12-11

- In Manage, managers can copy an active share link directly from the artefact’s share-link list without leaving the page. If the browser blocks clipboard access, the URL is shown for manual copying. The copy button in the link-creation notice also falls back to selecting the URL.
- Upgrade: no D1 migration, binding or configuration change.

## v2.21.1 — 2026-12-11

- On instances with `PUBLIC_INDEX=false`, navigating to the read origin `/` without a Manage session now goes directly to Manage sign-in (`/login?return=%2Fartefacts`) instead of bouncing back through `/?public=1`.
- Upgrade: no D1 migration, binding or configuration change.

## v2.21.0 — 2026-12-11

- Manage and MCP now find the same artefacts for Unicode title, slug and tag searches. If a sparse MCP search page is empty but includes a cursor, continue to the next page.
- The presenter console keeps control when the audience window disconnects or reconnects. Decks that expose `window.ForgeDeck` keep their normal animations on the current and audience slides and show the next slide instantly.
- Setting `SLIDE_CURRENT_CLASSES` no longer breaks legacy decks that navigate to `#<slide-id>`. Forge no longer changes the hash to discover how a deck navigates.
- Upgrade: `bun run deploy` applies the additive catalogue migration `0023` before activating the Worker. The previous Worker is compatible with the virtual generated column and index; leave the migration applied on rollback and reopen the first Manage catalogue page instead of reusing a continuation URL. No new binding, secret or configuration change is required.

## v2.20.0 — 2026-12-10

- Selecting text to comment in the reading room no longer advances click-to-advance decks.
- Manage opens the compact artefact list by default and remembers List or Grid. Search, filter by access or tag, and sort by last update or displayed title; the URL keeps these settings across pages. Clear filters returns an empty search to the full catalogue. If your role or groups change between pages, start again with the same settings.
- Artefact pages put Read and comment, the effective audience, the canonical address and the active share-link count up front. The current revision appears before history and files; advanced settings are grouped separately.
- The reading room shows the document title, gives decks a 16:9 frame on desktop, and puts comments within reach on phones. Readers can filter threads by slide and status and see the comment target and audience before posting.
- The reading-room comment field and its target and audience selectors are easier to distinguish before focus in both colour schemes. On narrow screens the catalogue keeps the selected access and sort labels visible.
- Upgrade: `bun run deploy` applies the additive catalogue migration `0022` before activating the Worker. The previous Worker is compatible with the new index; leave the migration applied on rollback and reopen the first catalogue page instead of reusing a continuation URL. No new binding, secret or configuration change is required.

## v2.19.0 — 2026-12-10

- Admins see each member's last sign-in in Manage › Members, as a relative date with the exact time on hover. Sign-in and silent revalidation both advance it.
- The self-hosting guide documents a Cloudflare edge baseline: zone TLS settings, a scanner-probe rule, rate limiting by plan, a maintenance barrier for upgrades and the zone settings that break MCP clients. Forge reads no rate-limit binding; configure rate limiting at the edge.
- MCP can publish, read and edit revision speaker notes. Internal readers can see the notes; Editors and Managers can change them without changing files. Restoring a revision restores its notes. Apply migration `0020` before enabling notes.
- Members can start and reply to comment threads through MCP, on a whole artefact, a slide or a quoted passage. Set the scope to `shared` to include external readers; internal readers and bots default to `internal`. Apply migration `0021` before activating this Worker.
- Signed-in readers can open a reading room from Manage for public and private artefacts. Share links remain unchanged. Upgrade with `bun run deploy`: the read and manage origins must be on the same site, on distinct hostnames.
- The reading room follows a keyed deck, a reveal.js deck, a class-and-hash deck and a one-page. A selection still finds the same passage after a slide is inserted, and is reported orphaned when that passage is gone.
- The reading room can present an artefact on one machine: Present opens a console with the current and next slides, a clock, a timer and keyboard navigation, and the console drives an audience window to move to a shared screen. Internal members also see the speaker notes of the revision the audience sees. Either window shows when the link to the other is lost.
- The reading room lists the comment threads a member can see beside the document. When a republish inserts slides, a thread on a quoted passage or on a slide with a `data-forge-slide` key stays on it, a slide thread on a deck without keys follows the slide position, and a thread whose target is gone moves to Orphaned. Members can comment on a selection, the current slide or the whole artefact, then reply, edit, resolve, reopen and delete under the same rules as MCP; the panel shows names, never email addresses.
- Upgrade: `bun run deploy` applies migrations `0020` and `0021` before activating the Worker, and aborts unless the read and manage origins are distinct hostnames on the same site. If yours are on different sites, move one hostname before upgrading: a new manage origin needs new identity-provider callback URLs and new MCP client URLs; a new read origin changes artefact and share URLs, so redirect the old read host at the edge with path and query kept. `SLIDE_CURRENT_CLASSES` is optional. No new binding or secret. Do not start or resume a purge until the rollout is complete. Both migrations stay applied on rollback. Before rolling back to v2.18.0, remove the daily `0 3 * * *` cron trigger and keep it off, with no manual purge, while v2.18.0 serves: that Worker ignores notes and comments, and its purge deletes all of an artefact's comments in one unbounded cascade. See the [upgrade guide](docs/self-hosting.md#upgrades-maintenance-and-backups).

## v2.18.0 — 2026-12-05

- Private artefacts now have an owner and configurable internal access; Manage and MCP list only artefacts the member can read.
- Internal members, including former viewers, can publish and create API tokens. Previously disabled human viewer tokens are revoked; issue new tokens if needed.
- Former publishers can still edit colleagues' artefacts at the default Editor access, but cannot change their audience, share links, slug or deletion status unless granted Manager access.
- Admins can invite or admit external members and transfer artefacts from inactive owners. External members cannot publish or manage API tokens or links.
- Share links are managed separately from the audience. Short links to share URLs are visible only to Managers of the linked artefact.
- Uploads can skip PUT only when the hash comes from a readable live artefact; other uploads must verify the bytes.
- Admins can create manual groups, choose their managers and add members of the group's affiliation. Group managers can see and remove members in their own groups without using the member directory.
- Single-use invitation links can add new or existing members to manual groups. Changing affiliation or removing a member ends incompatible group access and invalidates affected invitations.
- Internal members can discover groups in Manage and through `list_groups` in MCP.
- Artefact Managers can grant groups Reader, Editor or Manager access in Manage and MCP. External groups can only read. Set grants on the first publish or change them without making a revision; share links are unchanged.
- The catalogue shows and filters Private, Internal, Groups and Public audiences. Shared marks artefacts with an active share link independently of their audience.
- OIDC providers can declare internal or external affiliation for sign-in and invitations, opt in to automatic admission, and refuse uninvited people instead of opening access requests.
- Admins can declare provider-synced groups in Manage and inspect their read-only member lists.
- OIDC sign-in and browser revalidation apply provider-declared affiliation and update synced group memberships, with changes recorded in the audit log.
- Changing an OIDC member to Admin in Manage revokes their previous credentials and requires a fresh sign-in. A verified external declaration refuses access for an admin and durably revokes their credentials.
- Upgrade: apply `0017`, `0018` and `0019` before activating the corresponding Workers. Provider rules add no schema migration or bindings. Remove `autoJoinRole` before deploying: validation now names `autoJoin`. Do not enable it for former viewer admission without a trusted `internal` rule. Wait for rollout before using group invitations, grants or provider rules. Do not roll back while relying on group grants, restricted audiences or provider sync; revoke outstanding group invitations before rolling back below `0018`. See the [upgrade guide](docs/self-hosting.md#upgrades-maintenance-and-backups).

## v2.17.3 — 2026-12-04

- Update the locked dependencies, including `jose` to 6.2.19, `cross-spawn` to 7.1.2, and Wrangler to 4.170.0.
- Upgrade: no D1 migration, binding or configuration change.

## v2.17.2 — 2026-12-04

- OAuth authorization URLs can be up to 16 KiB. When pending forms reach capacity, Forge asks you to retry authorization later without affecting forms already open.
- Upgrade: no D1 migration, binding or configuration change.

## v2.17.1 — 2026-12-04

- Forge refuses OAuth client IDs and redirect URIs on its own origins. The built-in local client ID is the only exception and keeps its existing loopback callbacks. The consent badge identifies the domain used to resolve client metadata.
- The self-hosting guide now keeps restored Forge hostnames restricted to recovery operators while they reconcile access, and moves membership reconciliation and sign-in state cleanup before the first sign-in.
- The OAuth token and revocation endpoint rejects JWT client assertions, and discovery no longer advertises `private_key_jwt`. Public clients using PKCE can connect as before.
- `bun run deploy -- --config <path>` now requires `run_worker_first: true` and no not-found fallback when the selected configuration uses static assets.
- Resolve a relative theme asset directory in a selected Wrangler environment from the external config file's directory.
- Short-link visit export reads only the requested page: each `list_short_link_visits` page starts its D1 index search at the cursor, including when visits share a millisecond, instead of reading the earlier pages again. `list_short_links` and `list_artefacts` pages also start at their cursor. Results, order and cursors are unchanged.
- Revoking an OAuth refresh token (RFC 7009) now records its grant in D1 before deleting it, so the grant stays refused for refresh and MCP requests. If the record cannot be written, the revocation answers 503 and can be retried. Revoking with a refresh token that is neither the grant's current nor its previous one still answers 200 without effect. Daily maintenance removes these records after eight days.
- Upgrade: apply D1 migration `0016_oauth_grant_revocations.sql` (`bun run deploy` applies it first). The previous Worker keeps working during rollout. No binding or configuration change.

## v2.17.0 — 2026-12-03

- Open the bare Forge homepage while signed in to go straight to your instance's Manage catalogue. Visitors without a session still see the public homepage.
- Upgrade: no D1 migration, binding or configuration change.

## v2.16.0 — 2026-11-30

- Manage pages no longer fail when the pending-members badge cannot be loaded: the page, and any one-time notice such as a new token, renders without the badge, and the failure is logged without detail.
- When an action succeeds but its one-time notice cannot be stored, Manage now says the action was recorded and links to the affected list (for example `/tokens`) instead of answering 503, so the action is not repeated. A token, invite URL or share URL created by that action is not shown: revoke it and create another if you need it, or reveal a share link again. Refused actions keep the 503.
- `bun run deploy -- --config <path>` checks the external config before any remote command. It stops when a `vars` setting of the deployed section would make the Worker answer 503 (for example, equal read and manage origins, duplicate provider IDs, or a custom logo without the `THEME` binding), or when the config declares a Wrangler key the scope check refuses. Each problem names the setting and the rule, never the value. Secrets are not needed, so the first, unrouted deploy works as before.
- `bun run deploy` now passes its target to every Wrangler command with `--env`: the environment named by `CLOUDFLARE_ENV` in the deploy process, or the root section when it is unset or empty. A `CLOUDFLARE_ENV` set only in a `.env` file no longer selects an environment; export it in the shell instead.
- An invitation now admits someone only while its creator is an active admin. Removing or demoting an admin deletes the unused invitations they created, in the same change, and audits each as `invite.revoke`. A sign-in already under way through such an invitation finishes like an uninvited sign-in, and invitations left by admins removed or demoted before this release stop admitting too. The security guide adds an offboarding checklist.
- The MCP guide states that the admin who manages access keeps an artefact's audience fixed during an update, and that `update_short_link` and `delete_short_link` act on the link that holds the code when the call runs.
- Upgrade: no D1 migration, binding or config change. A config the Worker would have rejected now stops the deploy before migrations run, and leaves the instance unchanged. Pending invitations from a demoted admin no longer work; issue new ones from an active admin.

## v2.15.1 — 2026-11-30

- Table buttons in Manage take the compact height whenever the primary pointer is fine, including on desktops whose browser also reports a touch screen. Phones and tablets keep full-size buttons.
- Upgrade: no D1 migration, binding or config change. If your theme gates its own density on `(pointer: fine) and (not (any-pointer: coarse))`, switch it to `(pointer: fine)` so its controls follow the same rule.
- Removing or demoting the last active admin is refused, with the "Member action not allowed" notice, so an instance always keeps one. Another admin can still be removed or demoted while one remains active.
- The self-hosting guide adds a return-to-service step after a restore: end restored sessions, delete unused invites, and reconcile share links, API tokens, members, artefacts and short links with the replaced database, or, when it is lost, keep access closed until it is confirmed, before switching production hostnames.

## v2.15.0 — 2026-11-30

- Themes can set the spacing of the public and Manage artefact galleries and their grid/list switch with the newly documented `.forge-gallery`, `.forge-gallery--list`, `.forge-gallery__item`, `.forge-gallery__preview`, `.forge-gallery__caption`, `.forge-gallery__detail` and `.forge-views` hooks. The markup is unchanged.

## v2.14.0 — 2026-11-29

- Choose System, Light or Dark for Manage pages from the account menu.
- Upgrade: custom themes keep their existing behaviour. Once your theme supports forced light and dark, set `BRAND.schemeChoice` to `true` to enable the choice. Remove the key before rolling back to v2.13.0 or earlier: they reject it and respond 503.

## v2.13.0 — 2026-11-29

- Open the Manage account menu to connect an agent, find your API tokens if available, switch languages or sign out. On wide screens, the account button stays in view as you scroll.
- Find Manage sections in two groups, Content and Administration, each with an icon. Admins see a dot on Members while access requests wait. Search artefacts from the tray, or press Ctrl K (⌘K on a Mac) to focus the field. Themes can show the instance icon in the tray with the new `.forge-brand__icon`, `.forge-nav__icon`, `.forge-nav__pending` and `.forge-search*` hooks.
- Manage pages such as the catalogue, artefact details, members, robots, tokens, redirects and Connect now start with `<!doctype html>`. Browsers render them in standards mode instead of quirks mode, like sign-in, consent and read pages; for example, forms no longer get an extra bottom margin. Upgrade: if you use a custom theme, check its Manage pages.
- Upgrade: install dependencies with `bun install --frozen-lockfile` (Bun 1.4+) and deploy with `bun run deploy -- --config "$FORGE_CONFIG"`. `bun.lock` replaces `package-lock.json`; Node.js 24+ is still required because Wrangler runs on it. For Deploy-button builds, set the deploy command to `bun run deploy`. No D1 migration, binding or config change.
- With `ALLOW_DCR=true`, Dynamic Client Registration keeps the grant types Forge supports (`authorization_code`, `refresh_token`) and lists them in its response, instead of refusing a client that also asks for others, such as VS Code's device-code grant. A registration with empty `grant_types` and `response_types` lists, accepted before, is now refused. Registration never enables a grant type Forge does not support.
- Wrangler 4.168 adds Cloudflare's `billing:write` scope to a new `bunx wrangler login`; existing logins keep their scopes. To grant less, log in with `bunx wrangler login --scopes …` or deploy with a scoped API token.

## v2.12.0 — 2026-11-29

- Count qualifying page views and downloads on share links without storing the share key, file path or IP address.
- See share-link visit totals and breakdowns by day, country and referrer host in Manage and MCP.
- Upgrade: apply additive D1 migration `0015_share_link_visits.sql` before activating the Worker. No new bindings or configuration. Once visits are recorded, keep purge and the cron trigger off whenever an older Worker runs.

## v2.11.0 — 2026-11-29

- Enable an optional short-link hostname to create, retarget and delete short URLs for web destinations and Forge share links in Manage and MCP.
- See visit totals and breakdowns in Manage and MCP, and export visit records through MCP.
- Upgrade: apply additive D1 migration `0014_short_links.sql` before activating the Worker. Set `SHORT_ORIGIN` and attach its Custom Domain to opt in.

## v2.10.0 — 2026-11-26

- Ignore emoji presentation selectors in artefact searches on Manage, the public gallery, and MCP.
- Show the irreversible purge guidance on the Deleted artefacts page as an accessible warning.
- Read and Manage pages follow your browser's French or English preference; switch languages on either host without changing the other.
- Organize artefacts with tags, then filter or search by tag in Manage, the public gallery and MCP.
- Upgrade: apply additive D1 migration `0013_artefact_tags.sql` before activating the Worker; the public gallery and Manage catalogue queries use `artefact_tags`. No new bindings or required configuration. `LOCALE` is now the fallback language. Themes can style the switch with `.forge-language-switch` and `.forge-language-switch__button`.

## v2.9.0 — 2026-11-25

- Load more artefacts automatically as you scroll the Manage catalogue, in grid and list views. The next-page link still works without JavaScript.
- Upgrade: no D1 migration, binding or config change. Manage pages now allow `connect-src 'self'` for this loader. Instance themes can style the catalogue with `[data-catalogue-feed]` and `[data-catalogue-results]` (busy state `[aria-busy="true"]`).

## v2.8.1 — 2026-11-25

- Fill Manage search pages with up to 50 matches instead of stopping after scanning the first 50 artefacts. Large catalogues can still offer a next page once the scan reaches 1,000 candidates.
- Upgrade: no D1 migration, binding or config change.

## v2.8.0 — 2026-11-25

- Find artefacts in Manage by matching anywhere in the title or slug, with the same accent-preserving search as on the public home. Search returns results in slug order; browsing still shows newest activity first.
- Restore browser tab and Apple touch icons on both hosts for pages without their own icon. Forge serves the configured PNG favicon or its bundled default without modifying published pages.
- Upgrade: no D1 migration, binding or required config change. Instances with an SVG `BRAND.favicon` serve the bundled Forge PNG at `/favicon.ico` and `/apple-touch-icon.png`; add a PNG favicon to show their own. Manage search “next page” links created before the upgrade restart at the first page.

## v2.7.0 — 2026-11-25

- Use branded, localized cards for sign-in, invitations, access approval, OAuth consent and browser error pages. Search the public home by title or slug and see result counts and update dates; find agent setup in client-specific accordions on Connect. API protocols and security checks are unchanged.
- Expose `forge-page-link` on pagination links and `forge-member-email-cell` on the Members email cell so themes can target them without structural selectors.
- Instance themes: sign-in, invitation, access, consent and error pages are now cards (`forge-panel--*` variants, `forge-card-*` parts) and the public home has new header, search and result hooks; review a custom theme against the theme contract in `docs/self-hosting.md` before upgrading.
- Upgrade: no D1 migration, binding or required config change.

## v2.6.0 — 2026-11-25

- Return the publishing workflow as MCP server instructions on `initialize`. Clients that surface them (OMP, Claude Code) follow the same audience-approval and verification steps without a plugin skill; for clients that omit or truncate them, see the fallback in `docs/mcp.md`.
- Ask for confirmation before deleting an artefact or starting an irreversible purge. A purge that's already underway can still be continued directly.
- Copy the MCP endpoint and command or configuration snippets from the Manage connection page.
- Open the artefact catalogue at the Manage home. Filter by access with catalogue-wide totals (hidden above 1,000 live artefacts; the filters still work), see access badges and versions at a glance, and find sign-out in the navigation account block.
- Show relative dates in Manage with absolute timestamps on hover. Set the optional `TIMEZONE` to change the display zone; it defaults to UTC.
- Manage Private, Shared and Public access from one control on the artefact detail page. Switching to Private there revokes every active share link after confirmation, so previously sent share URLs stop working. Copy the canonical address, manage individual share links, and browse or restore older versions from a timeline.
- Separate pending, active and removed people from invitation links on Members. Manage robot roles and credentials in a detail panel, see personal token and redirect metadata, and check how long a deleted artefact can still be restored. Open creation forms and destructive confirmations in native sheets.
- Reject stale Refuse and Remove confirmations if the member’s status changed after the sheet opened.
- Upgrade: no D1 migration, binding or required config change.

## v2.5.1 — 2026-11-24

- Start generating a missing HTML cover as soon as its revision is published, without delaying the response. The schedule remains available for retries and backfill.
- Upgrade: no D1 migration, binding or config change.

## v2.5.0 — 2026-11-24

- Show private artefacts with an active share link as "Shared" in the Manage catalogue, and add a Shared filter. The Private filter now lists private artefacts without an active link. Creating or revoking links moves an artefact between the two; the artefact visibility setting stays private/public.
- Upgrade: no D1 migration, binding or config change.

## v2.4.0 — 2026-11-24

- Offer grid and list views of the public catalogue and the Manage catalogue; the Manage list is a table with slug, visibility, revision and update time. `?view=list` selects the list and is kept across search and pagination.
- Move the public catalogue's sign-in action into the page header and open the Manage catalogue after sign-in. The catalogue no longer has a "Public artefacts" heading and says so when nothing is public yet.
- Send pending members who open an artefact, token or redirect page in Manage (as the public sign-in action now does) to the Manage home, which explains that approval is required, instead of a bare 403.
- Upgrade: no D1 migration, binding or config change. Instance themes can style `.forge-toolbar`, `.forge-views`, `.forge-gallery--list` and `.forge-thumb`.

## v2.3.0 — 2026-11-24

- On instances with Browser Run enabled, generate missing HTML catalogue covers in the background, including for already-published artefacts. A valid supplied cover takes precedence; no extra revision is created.
- Upgrade: deploy additive D1 migration `0012`. Opt in with the Browser Run binding and five-minute cover trigger described in the [self-hosting guide](docs/self-hosting.md).

## v2.2.0 — 2026-11-24

- Add a sign-in action to the read home page that opens the management host.
- Show cover images in the opt-in public catalogue and the authenticated Manage catalogue. Search, visibility filters and pagination are unchanged.
- Upgrade: no D1 migration or new binding. `PUBLIC_INDEX` still defaults to off.

## v2.1.1 — 2026-11-24

- Fold metadata under row names on narrow screens in the artefact share, personal token, member and deleted artefact tables.
- Upgrade: no D1 migration and no config change. Instance themes can style the folded values with `.forge-fold`.

## v2.1.0 — 2026-11-24

- Restyle Forge-authored pages with light and dark defaults, a responsive manage menu and tables, a configurable short brand label, and optional same-origin theme assets; read pages gain a restrictive CSP and the sign-in handoff permits same-origin styles and fonts without changing artefact delivery.
- Upgrade: no D1 migration. Existing instances need no config change; add a `THEME` assets binding and `BRAND` keys only to use a theme (see the self-hosting guide).

## v2.0.1 — 2026-11-23

- Use a verified email or the account subject as the OIDC revalidation hint, and retry once interactively when the provider requires it.
- Upgrade: apply D1 migration `0011` before or with the Worker deploy. If a silent revalidation started by the previous Worker returns an interaction error, that session ends once and the user needs to sign in again.

## v2.0.0 — 2026-11-23

- Self-host one Forge instance on Cloudflare Workers with D1, a private R2 bucket, KV and separate read and manage hosts.
- Sign in with GitHub, Google or an OIDC provider; manage membership, invites, bots and revocable API tokens.
- Publish, inspect, edit and restore HTML artefacts through remote MCP using OAuth or API tokens; stream larger files with single-use uploads.
- Deliver private and public canonical pages and revocable share links; keep old URLs on rename and recover soft-deleted artefacts before purge.
- Apply bounded daily expiry, history retention and resumable purge; follow the new deployment, MCP and security guides to run an instance.
