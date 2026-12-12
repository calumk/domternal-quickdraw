# domternal-quickdraw

A [Domternal](https://domternal.dev) (ProseMirror) node extension that embeds
an editable [Quickdraw](https://github.com/calumk/quickdrawjs-fork) whiteboard
inside rich-text documents. The document stores only a board reference —
`<div data-quickdraw-board data-board-id="…">` — while the drawing snapshot
itself lives in host-provided storage and is autosaved as the user draws.

Extracted from [Bomulus](https://github.com/calumk/bomulus), where step-body
editors use it for inline assembly sketches.

## Install

This package is consumed straight from GitHub (no build step; it ships
source). Add it as a git dependency:

```jsonc
// package.json
{
  "dependencies": {
    "domternal-quickdraw": "git+ssh://git@github.com/calumk/domternal-quickdraw.git",
    "@domternal/core": "^0.14.0" // peer
  }
}
```

> **Private-repo installs:** this repo is private, so installs need GitHub
> credentials. Use a `git+ssh://` spec (requires an SSH key registered with
> GitHub) rather than the `github:` shorthand — Bun resolves `github:` specs
> through the unauthenticated GitHub API tarball endpoint and fails with a
> 404 for private repos ([oven-sh/bun#19618](https://github.com/oven-sh/bun/issues/19618)),
> while explicit `git+ssh://` specs go through a normal `git clone`.

Requires `@domternal/core` (^0.14.0) in the host app. `@quickdrawjs/core` is
pulled in from the `calumk/quickdrawjs-fork` GitHub fork (pin it via your own
`overrides` if you need a specific revision shared with server-side/headless
rendering).

## Usage

Add `QuickdrawBoard` to your editor's extensions — that's it for the common
case (the default storage adapter talks to `/api/quickdraw`, see
[Persistence](#persistence)):

```js
import { DomternalEditor } from '@domternal/vue';
import { StarterKit } from '@domternal/core';
import { QuickdrawBoard } from 'domternal-quickdraw';

const extensions = [StarterKit, QuickdrawBoard];
```

Insert a board programmatically with the `insertQuickdrawBoard` command:

```js
editor.commands.insertQuickdrawBoard();
```

Or let users insert one themselves by wiring a slash-menu item (Domternal's
`SlashCommand` from `@domternal/extension-block-controls`). A ready-made
item is exported — it lists as **Quickdraw** with a pencil-ruler icon:

```js
import { QuickdrawBoard, QUICKDRAW_SLASH_ITEM } from 'domternal-quickdraw';

SlashCommand.configure({
  items: (defaults) => [...defaults, QUICKDRAW_SLASH_ITEM],
})
```

The icon glyph travels with the package: importing it registers Phosphor's
pencil-ruler in Domternal's shared `defaultIcons` set under the
`QUICKDRAW_ICON_KEY` (`'pencilRuler'`) key, because Domternal 0.14's
built-in set has no pencil-ruler. If you customize the item yourself, keep
`icon: QUICKDRAW_ICON_KEY` (registration is idempotent and never overwrites
an existing entry).

Importing the package loads the board chrome CSS, the bundled font faces
(`@font-face` rules in `src/quickdrawFonts.css`), and applies the default
Quickdraw font stacks. Board height defaults to 500px and can be overridden
with the `--domternal-quickdraw-height` CSS custom property.

## Persistence

Snapshots are full Quickdraw `store.getSnapshot()` JSON (embedded images stay
inline as data URLs). Persistence is injected via extension options:

```js
QuickdrawBoard.configure({
  // Option A: REST endpoints under a base URL (the default adapter).
  apiBaseUrl: '/api/quickdraw',

  // Option B: a custom storage adapter (any subset; missing methods fall
  // back to REST at apiBaseUrl).
  storage: {
    async loadBoard(boardId) { /* -> snapshot object, or null if none yet */ },
    async saveBoard(boardId, snapshot) { /* return false/throw to reject */ },
    async deleteBoard(boardId) { /* -> void */ },
  },
})
```

`createRestBoardStorage(apiBaseUrl)` is exported if you want the default
adapter standalone (e.g. to back your own UI).

### Default REST contract

| Method | Request | Success response |
| ------ | ------- | ---------------- |
| `GET /:boardId` | — | `{ snapshot }`, or 404 when the board does not exist yet |
| `PUT /:boardId` | `{ snapshot }` | any 2xx (non-2xx keeps the board marked dirty) |
| `DELETE /:boardId` | — | any 2xx |

A minimal server implementation is a table keyed by `board_id` storing the
snapshot JSON — see Bomulus's `server/routes/quickdraw.js` for a reference
implementation (validation, 8 MiB cap, upsert).

### Options

| Option | Default | Meaning |
| ------ | ------- | ------- |
| `apiBaseUrl` | `'/api/quickdraw'` | Base URL for the default REST adapter |
| `storage` | `null` | Custom `{ loadBoard, saveBoard, deleteBoard }` adapter |
| `saveDelayMs` | `400` | Autosave debounce after the last stroke |
| `maxSnapshotBytes` | `8388608` (8 MiB) | Skip autosaves larger than this |

## Dirty tracking

Autosaves go straight to storage, bypassing the host form/document — the
document HTML only carries the `boardId`, so without help the host never
notices drawing edits. The package keeps a framework-agnostic registry:

- `dirtyBoards` — `Set` of boardIds edited since the host's last explicit save
- `subscribeDirtyBoards(listener)` — notified on every change; returns an unsubscribe function
- `flushQuickdrawBoards()` — immediately persists every mounted board's pending strokes; resolves with the boardIds storage accepted

Boards stay dirty until the host explicitly marks them clean (e.g. after its
own form Save succeeds), even though snapshots are already persisted
underneath. That keeps the host's Save button enabled after drawing and lets
save/export/leave guards flush first.

Vue example:

```js
import { ref, computed } from 'vue';
import { dirtyBoards, subscribeDirtyBoards, flushQuickdrawBoards, markBoardClean } from 'domternal-quickdraw';

const dirtyVersion = ref(0);
subscribeDirtyBoards(() => { dirtyVersion.value += 1; });

const isDirty = computed(() =>
  documentChanged.value ||
  (dirtyVersion.value >= 0 && dirtyBoards.size > 0)
);

async function save() {
  const saved = await flushQuickdrawBoards(); // flush pending strokes first
  saved.forEach((id) => markBoardClean(id));  // …then persist the document
  // …
}
```

## Fonts

Bundled: Roboto (regular/bold/italic), Roboto Mono (regular/bold), and Fuzzy
Bubbles (regular/bold). `QUICKDRAW_FONT_STACKS` is exported so headless/PDF
renderers can register the same families and measure text identically;
`applyQuickdrawFontStacks(stacks)` re-applies a custom set.

Licences: Fuzzy Bubbles is under the SIL Open Font License 1.1
(`src/assets/fonts/FuzzyBubbles-OFL.txt`). Roboto and Roboto Mono are by
Christian Robertson under the Apache License 2.0.

## Not included

Server storage and headless PNG/PDF rendering are intentionally out of scope
for this frontend-only package — hosts implement the persistence contract
above (REST or custom adapter) and render snapshots however they like.
Bomulus contains a reference implementation of both
(`server/routes/quickdraw.js`, `server/lib/quickdrawRender.js`).
