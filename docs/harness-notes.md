# Harness work: decisions and open questions

A log of design calls made while building agent harnesses (December 2026), for review. Newest
entries last within each step.

## Step 1: `AgentHarness` (commit 70abf49)

- `AgentSession.run` gets the **whole history** on every turn, not just the new message, so
  retry, rewind and harness switching need no extra API. Harnesses that keep their own session
  look only at what they haven't seen.
- `makeApiHarness` caches the exact wire messages of each assistant turn per session and
  forgets entries whose turns left the history, so rewind/retry need no invalidation calls.
- Tool calls are reported (`tool_start`) as soon as they stream, so their cards keep their place
  among interleaved text. A call from a response that **fails** partway is withdrawn
  (`tool_discard`), because Retry redoes the response from scratch.

## Pre-step: faithful transcript, abort reasons

- **No hidden steering.** The answer to a non-blocking `ask_user` question used to be injected
  into the model's history without appearing in the transcript. It is now queued as a visible
  **Send soon** message (or sent at once if the agent is idle). `AgentSession.steer` was removed
  again: delivering a message *inside* a running turn would need the transcript to split the
  turn, which no harness needs yet. Send soon = interrupt at the next safe point + new turn, for
  every harness. Revisit if Claude Code/Codex native steering proves clearly better.
- **Abort reasons reach the agent.** `ChatController` aborts runs with `Error` reasons ("the user
  stopped the agent", "the user interrupted to send a new message"); harnesses use the reason's
  message. Tools that were requested but not run get the result `Not run: <reason>.`
- **Stop/Interrupt keeps requested calls.** If a response is stopped after it finished
  requesting a tool call (our providers report a call only once its arguments are complete), the
  call stays in the transcript and history with a `Not run: …` result.

## Step 2: model selection

- `ModelInfo` = `{ id, name?, isDefault?, efforts?, capabilities? }`. Effort levels are listed per
  model (absent = unknown, so the generic list is offered; empty = no effort picker). `EffortLevel`
  grew `minimal`, `xhigh` and `max`. No generic option descriptors (fast mode, 1M context, service
  tier) yet; they can be added to `ModelInfo` later without breaking anything.
- Providers take `models: [...] | 'fetch'`. Fetching `/models` is **opt-in**, so nothing makes
  surprise network calls; by default the list is just `model`. A failed fetch leaves the list
  empty (picker hidden, provider default used).
- The controller lists models once in `init()`. `controller.model` is the choice or else the
  default; it is captured at send time like effort, stored on every turn (`ChatTurn.model`) and
  on the thread (`ThreadMeta.model`/`effort`), and restored when the thread is selected (only if
  the model is still offered). New conversations keep the current choice.
- `setModel` clears the effort if the new model doesn't accept it (T3 does the same).
- The handoff divider compares each user turn's model with the previous user turn's, so it
  appears exactly when a message is sent with a different model. Turns without a recorded model
  (older threads) never show one.
- Title generation still uses the harness's default model.
- Backward compatibility: the only consumer is Strataq (`app/src/ui/tabs/chat/ChatTab.tsx`),
  which uses `new ChatController({ provider, plugins, ... })` and `makeOpenAIProvider`; both
  still work. It could pass `models` to get the picker.

## Step 3: switching harnesses mid-conversation

- `ChatControllerOptions.harness` became `harnesses` (first = default); `provider` is still
  shorthand and is prepended as an API harness. `AgentHarness` gained an optional display `name`.
- A choice is (harness id, model id). `controller.models` lists every harness's models tagged with
  `harnessId`; `setModel(model, harnessId?)` switches. A harness that lists no models still
  appears in the picker once (its default model). The picker groups models by harness when there
  are several.
- Each thread has **one session per harness** (key = harness + thread), opened lazily, so a
  thread that goes A → B → A resumes A's own session (for the API harness: its wire cache).
- Seeding the new harness needs nothing special: every run already gets the whole history. The
  API harness leaves out reasoning from turns another harness wrote (it would be meaningless or
  rejected), and the UI strikes through such reasoning's label with the tooltip "This isn't
  visible to the agent" (relative to the harness currently chosen).
- Turns and threads now record `harness` too; the handoff divider compares (harness, model) and
  names the harness when it changed ("Thinker → Mock", "Claude Code · Opus → Codex · GPT").
- **Open question:** the Anthropic API never shows a model its reasoning from earlier turns (the
  provider drops it, and the API strips old thinking anyway). Strictly, that reasoning is also
  invisible to the agent. Marking it would need a capability flag such as
  `ProviderCapabilities.seesPastReasoning`; not done.
- **Open question:** two API harnesses get their id from `provider.id` ('openai' / 'anthropic'),
  so two OpenAI-compatible providers need distinct `id`s; the controller throws on duplicates.
