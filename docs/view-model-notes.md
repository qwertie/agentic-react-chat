# View models: decisions

Why the view-model layer looks the way it does (December 2026), for later work on it.

## `ChatController` was split

`ChatController` (2,600 lines) became `ArcViewModel` and its parts, so that apps can understand,
extend and replace pieces of it (`ArcViewModelOptions.make`, `hooks`, `protected` internals):

- **`ArcViewModel`** (the outermost; holds the parts, navigation and app-wide settings).
- **`ConversationCatalog`**: conversations' metadata, search, ordered metadata writes. `patch`
  applies a change in memory at once, so follow-ups (stored in `ThreadMeta.followups`) can be taken
  synchronously while their write waits.
- **`ThreadViewModel`**: one per conversation in use (what a visible conversation needs).
- **`ActiveConversation`**: one per conversation whose agent is at work (run loop, follow-up
  delivery, wakes, questions), released when idle, so that background conversations don't need the
  state of visible ones and vice versa.
- **`TurnRunner`**: runs single turns through harness sessions; replaceable, e.g. to run turns on a
  server.
- **`ModelCatalog`**, **`SettingsStore`** (with a pluggable `SettingsStorage`; only
  `localStorage` and memory are implemented), **`ThreadPanes`**.

## Decisions

- **No listeners in view models.** The user picked a reactivity system to avoid them, so
  `WatchableBase`/`useWatched` were removed. State lives in `ReactivityAdapter.box`es (usually via
  `makeReactiveState`); the plain adapter got a small dependency tracker so it needs no library.
  Components read view models inside `reactive()` components; code that renders inside another
  library's components (e.g. `TreeList.renderItem`) wraps its output in `Observer`.
- **New conversations are normal conversations** (no drafts map or `__new__` keys). New chat saves
  a conversation at once; leaving one that has no turns, unsent prompt or follow-ups deletes it,
  except when the user goes to an unlisted conversation such as Settings, so Back returns to it.
- **No selection sequence number.** Each `ThreadViewModel` loads into itself, and every navigation
  sets `activeId` synchronously when called (the catalog knows a new conversation before it is
  saved), so the latest navigation wins without counting.
- **`type` belongs to the model:** `ThreadViewModel.type` just forwards `ThreadMeta.type`.
- **Model, effort and folder are per conversation**, saved in its metadata when changed; a new
  conversation copies the harness, model and folder of the selected one.
- **Follow-ups survive Stop and restarts** (`ThreadMeta.followups`), and `ThreadMeta.running` is
  set during a run, so a run cut off by closing the app shows as resumable. With a blank prompt,
  the Send button becomes Resume. Automatic resumption after a restart is not implemented.
  **Open question:** two browser tabs sharing a remote store see each other's `running` flags as
  cut-off runs.
- **Panes are generic:** `Pane = { id, kind, title, placement?, data? }`; `placement` is
  `string | 'right' | 'bottom'`, kinds are drawn by `AgentChat.paneKinds`, and the bottom tray is
  just the `'bottom'` placement.
- **Breaking API changes are fine** for now: Strataq, the only other consumer, vendors its own copy.
