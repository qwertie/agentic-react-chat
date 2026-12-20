# Moving ARC onto @holders

ARC renders through the widget registries of `@holders/core/react` (`e` editors, `c` containers, `m`
misc, `s` SVG), so that it runs on every holders head: `@holders/html` in browsers, `@holders/native`
in React Native, and others. Apps call `initUi({ heads: htmlHead })` (from `@holders/core/react` and
`@holders/html`) once at startup; the tests do it in `src/tests/setup.ts`.

`@holders` is not on npm yet: `node scripts/vendor-holders.mjs D:/holders` builds `@holders/core`
and `@holders/html` from the checkout in `D:\holders` and packs them into `vendor/holders`, which
`package.json` depends on, and installs them. It packs two devDependencies too: `@holders/html-3d`,
which only the homepage's demo (`site/`) uses for its 3D widget set, and `@holders/native`, for the
React Native tests (see below). Run it after changing holders (only one agent at a
time: it rewrites `vendor/holders` and `node_modules/@holders`). Holders' docs: `D:\holders\readme.md` (especially "Pitfalls") and
`D:\holders\docs\widgets.md`.

## Rules for components

- **No HTML elements outside `<c.Html>`.** `src/tests/head-neutral.test.ts` enforces it: it lists
  the files not yet converted (`NOT_YET_HEAD_NEUTRAL`); remove a file from the list once it passes.
  - `<div>` → `<c.Div>` (keeps CSS in control of layout; `c.FlexRow`/`c.FlexCol` only where their
    default `gap: 8` and centered rows are wanted), `<span>`, `<b>`, `<code>` → `<m.Span>` (with
    `class="b"` etc.; see `spanTagSheet` in holders' `core/src/react/text.ts`), `<button>` →
    `<m.Button>`, inputs → `e.TextBox`/`e.TextArea`/`e.CheckBox`/`e.Select`... with holders
    (`useHeldState`, `holdValue`, or a `{ get, set }` object).
  - SVG: `m.Svg` with `s.Path`, `s.Line`, `s.Rect`... instead of `<svg>`, `<path>`.
  - Prefer holders' widgets over ARC's own where they do the same job: `c.SplitPane`,
    `m.Draggable`, `c.Tabs`/`m.TabStrip`, `m.InfoTip`, `e.Switch`, `c.Popup`, `m.Menu`,
    `m.MenuButton`, `m.ContextMenu`, `c.Modal`, `c.Scroller`, `c.Expander`, `e.ListBox`. Keep
    ARC's exported component names and props working (e.g. as thin wrappers), since apps use them.
  - Keep ARC's class names (`className="arc-..."`), so that `chat.css` keeps styling the HTML head.
    `chat.css` resets the HTML head's own look of ARC's buttons and flex boxes (the block after
    `.arc-shell *`); check that what you convert still looks the same.
  - Props every widget takes: `className`, `class`, `style` (holders' style language), `id`,
    `title`, `role`, `aria-*`, and the events of `WidgetEvents` (`onClick`, `onPointerDown`,
    `onKeyDown`, `onFocus`...; their event objects follow the DOM's). Head-specific attributes go
    in the head's escape hatch, e.g. `htmlDiv={{ ref, 'data-note-id': id, tabIndex: 0 }}` on
    `c.Div`, `htmlButton={...}` on `m.Button`, `htmlSpan` on `m.Span`; import their types with
    `import type {} from '@holders/html'` where TypeScript needs them.
- **HTML-only features go in `<c.Html fallback={...}>`.** Its children (which may be HTML
  elements) render on heads that render HTML; other heads show `fallback`. Examples: an `<iframe>`
  preview (fallback: a link or a note that previews need a browser), the xterm terminal, floats
  (a margin note floats right on HTML; on React Native it goes under its paragraph, right-aligned),
  `<table>` (fallback: rows of `c.FlexRow`), `<a href>`, `<img>`, `<details>`. A function or
  component whose name ends with `Html` may render HTML elements too, by convention only inside
  `<c.Html>`. `isHtmlHead()` from `@holders/core/react` tells code outside JSX which kind of head
  is installed.
- **DOM APIs** (`document`, `window`, `getSelection`, `ResizeObserver`, element refs) work only on
  HTML heads. Use them only in effects and event handlers, guarded where a native head would reach
  them (`typeof document !== 'undefined'`, or a null ref), so that a native head degrades rather
  than crashes. Text selection features (notes and highlights from a selection) may be HTML-only.
- **Scrolling:** a `c.Div` that `chat.css` makes scroll (`overflow: auto`) can't scroll on
  other heads; use `ScrollArea` (`layout/ScrollArea.tsx`), a `c.Div` on HTML heads and a vertical
  `c.Scroller` elsewhere.
- **Slots.** Render the `<Slot name="..." context={...}/>` elements declared for your components in
  `src/components/slot-names.ts`, where the comment there says (from `../config.js`).
- Translation (`t`) and reactivity (`reactive`, `box`, `makeReactiveState`) come from holders
  through `src/translation.ts` and `src/reactivity.ts`; keep importing them from there.

## Styling on heads without CSS

`chat.css` styles only heads that render HTML. On other heads, such as React Native's, apps install
`makeChatStyleSheet(theme?)` (`src/chat-sheet.ts`) with the head's `installTheme`: the parts of
`chat.css` that matter for layout and legibility, in holders' style language, selecting widgets by
the same `arc-*` classes. When you add or change a class in `chat.css` that affects layout (rows
versus columns, sizes, padding) or legibility (colors, font sizes), make the same change there.
Things to know about that language (see `D:\holders\docs\css-engine.md`):

- A `c.Div` is a block, a column whose children stretch and whose text flows as one paragraph; a
  CSS flex row needs `display: 'flex', flexDirection: 'row'` (the sheet's `row` mixin).
- No `calc()`, `light-dark()`, `:hover`, grids, floats, pseudo-elements or attribute selectors.
  Font sizes relative to the theme's are `em`s. A number in `lineHeight` multiplies the font size.
- Items don't shrink unless told to (`flexShrink: 0` is the initial value, as in Yoga).

`src/tests/native/` renders `AgentChat` on `@holders/native`'s head with react-native-web in
jsdom (the vitest project `native` in `vitest.config.ts`, which exists only where
`@holders/native` and `react-native-web` are installed, so `npm run testpack` skips it). jsdom
can't lay anything out, so to see the layout, render the same tree in a browser through Vite with
the aliases of that project (`react-native` → `react-native-web`), or run it on an Android
emulator (see holders' readme).

## Process

- Follow AGENTS.md (code levels, style) and the TPP skill's testing rules. Keep `npm test`,
  `npm run typecheck` in the root green; vitest with at most 6 workers
  (`npx vitest --watch=false --maxWorkers=6`).
- Tests that query the DOM (roles, labels, classes, text) should keep passing; update a test only
  when the markup legitimately changed (e.g. a wrapper element), not to hide a regression.
- Several agents convert different files of this tree at once. Edit only your files, plus
  `chat.css`, `index.ts` and tests as needed (with small, targeted edits, never rewriting whole
  shared files); type errors in other agents' files are theirs.
