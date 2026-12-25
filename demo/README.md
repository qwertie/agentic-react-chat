# agentic-react-chat demo app

An app for showcasing, testing and debugging agentic-react-chat on your own computer: an
`AgentChat` that runs Claude Code and Codex, and optionally an inference API, in real folders.

## Running it

Use Node.js 24 or newer. Run `Run-demo.cmd` (Windows) or `./Run-demo.sh` (Linux, macOS) in this
folder. The first run installs the packages of the library and the demo (`npm ci`);
later runs reinstall only when a `package-lock.json` changed. Then it starts the server and opens
`http://localhost:8787/`. Stop it with Ctrl+C.

Arguments go to the server:

| Argument | Default | Meaning |
|---|---|---|
| `--port N` | `8787` | Port, on `127.0.0.1` only |
| `--data DIR` | `demo/data` | Where conversations (`conversations/`) and settings (`settings.json`, `chat-settings.json`) are kept |
| `--folder DIR` | `<data>/workspace` | Working folder of conversations that don't choose one |
| `--open` | (the launchers pass it) | Opens the page in the browser |

Claude Code and Codex must be installed and signed in. Each conversation can choose its own
working folder in the box under the message field; type a folder's full path there.

In Settings (bottom of the conversation list), each agent has a tab: Claude Code, Codex and two
inference APIs, OpenAI-compatible (e.g. llama.cpp at `http://127.0.0.1:8080/v1`) and Anthropic.
Each tab turns its agent on or off and lists the models to show with their default effort levels;
the API tabs also set the URL, key and model, and "Let the agent start subagents" gives that agent
the `spawn_agent` tool. These settings apply when you leave Settings; if the server can't
save them, the page says so. The server calls the APIs, so they needn't allow requests from the
page.

> [!WARNING]
> The agents can run any command on this computer, and so can the page (e.g. in a terminal). The server listens only on `127.0.0.1` and answers only requests that name
> `localhost` or `127.0.0.1` as their host and come from its own page.

## How it is built

The backend (`server/`, run by `tsx` straight from its TypeScript) and the page (`web/`) meet only
over HTTP and WebSocket (`shared/api.ts` lists the paths). Both use the library's source in
`../src`. Vite reloads the page when its source changes; restart the server after editing backend code.

- `server/demo-server.ts` runs the library's `makeBackend`, which keeps conversations, runs agents
  and terminals and serves folders over one WebSocket. It also keeps the demo's own settings, and
  serves the page through Vite's dev middleware (`server/main.ts`).
- `server/demo-settings.ts` loads those settings and makes the agents that they offer.
- `web/DemoApp.tsx` assembles the page; `web/DemoSettingsTabs.tsx` holds the demo's settings tabs.

In `demo/`: `npm test` (the server's routes) and `npm run typecheck`.
