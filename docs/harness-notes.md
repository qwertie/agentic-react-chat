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
