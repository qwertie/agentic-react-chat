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
