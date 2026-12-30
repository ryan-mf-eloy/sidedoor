# Connecting an AI agent

Sidegate speaks the Model Context Protocol (MCP), so an agent can create mocks,
send signed events, read what arrived and explain what failed. You decide what
each agent may do, and the most sensitive actions always wait for you.

![Agents that can be connected](screenshots/agents-connect.webp)

## Install

Install Sidegate first, so that the command stays available:

```bash
npm install --global sidegate
```

Then add it to your agent. With `--dry-run` you only see the change.

```bash
sidegate mcp install --client claude-code
```

| `--client` | Agent | How it is added |
| --- | --- | --- |
| `claude-code` | Claude Code | `claude mcp add` |
| `claude-desktop` | Claude Desktop | its configuration file; restart the app |
| `codex` | Codex and the ChatGPT desktop app | `codex mcp add` |
| `gemini-cli` | Gemini CLI | `gemini mcp add`, or its settings file |
| `antigravity` | Google Antigravity | `agy mcp add`, or its configuration file |
| `cursor` | Cursor | its configuration file, or a link in the app |
| `vscode` | VS Code and GitHub Copilot | its configuration file, or a link in the app |
| `devin` | Devin Desktop (formerly Windsurf) | `devin mcp add`, or its configuration file |
| `cline` | Cline | `cline mcp add` |
| `zed`, `jetbrains`, `goose`, `generic` | others | copy the block shown under **AI agents** in the app |

A file is backed up before it is changed, comments and other servers in it are
kept, and `sidegate mcp uninstall --client <id>` removes the entry again. No
token is ever written to the configuration of an agent.

The first time the agent starts, it shows a four-digit code. Confirm the same
code in Sidegate under **AI agents** and choose what it may do. If Sidegate is not
running, the agent starts it.

![An agent waiting to be let in, with its code and permissions](screenshots/agents.webp)

You can also do all of this in the app: **AI agents → Connect an agent**.

## What to ask

> Create a mock of this API from its OpenAPI file, with an error for each status it
> documents.

> Send a Stripe `payment_intent.succeeded` to my webhook, and tell me why my app
> answered 500.

> Test my handler at `http://localhost:3000/webhooks/stripe` with repeated and forged
> events.

> Write end-to-end tests for the checkout, run them, and tell me whether the tests or the
> app are wrong.

> Make my mock sign its callback the way my webhook expects, and send it again.

> Put our checkout on a canvas: order, payment and refund, one test after the other, and run
> it.

On the canvas of a [workflow](workflows.md) you see what the agent builds while it does.

There are 48 tools, and ready-made prompts for the most common of these tasks. What you can
set on screen, an agent can set too, except for what is [kept for you](#what-only-you-can-do).

### ChatGPT and claude.ai on the web

Assistants in the browser run on their provider's servers and cannot reach your
computer. Use the desktop or command-line app of the same provider. ChatGPT can
also go through OpenAI's Secure MCP Tunnel; the command is under **AI agents**.
Sidegate never serves MCP on its public port.

## Permissions

When you connect an agent on screen you choose what it may do; one that asks for access
by itself suggests *Build*, and you choose before accepting. Access lasts 30 days unless
you change that.

| Preset | Read settings | Read captured data | Build | Test | Send elsewhere | Secrets | Delete | Publish |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Read only | yes | asks | no | no | no | no | no | no |
| Build | yes | yes | yes | yes | asks | asks | asks | no |
| Full | yes | yes | yes | yes | yes | yes | yes | asks |
| Ask before changes | yes | yes | asks | asks | asks | asks | asks | asks |

![An agent asks to forward a webhook to another address](screenshots/approval.webp)

You can change each permission and limit an agent to some workspaces. Whatever
the preset:

- Publishing on the internet, deleting an endpoint, a workspace or a history, a
  new destination for data, and weaker protection always need you.
- An approval is valid once, for exactly the action you saw. If the situation has
  changed since, for example one more endpoint would become public, you are asked
  again.
- Only the Sidegate screen can approve. A client that answers "yes" for you
  changes nothing.
- Webhooks are written by strangers and may contain text meant to steer an agent.
  They are marked as untrusted, and an agent that has read some asks again before
  sending data out, touching secrets or deleting.
- Running [tests](tests.md) counts as *Test* while they stay on this computer. One that goes
  elsewhere counts as *Send elsewhere*, and one that uses a stored secret as *Secrets*.
  Saving such a test asks the same, and only you can put a test on a schedule.
- What was agreed when a test or an environment was saved is also its limit later, whoever
  runs it. Changing an environment of yours, or choosing another one for your tests, always
  asks, with the new values shown.
- Forwarding an endpoint that checks who calls asks you too, also to an address on this
  computer: what callers sign in with is passed on.
- Passing the calls of a mock on to a real API counts as *Send elsewhere*, and keeping less
  history of an endpoint as *Delete*.
- Secrets are masked, including copies of them inside bodies. An agent can have a
  secret generated, or a callback signed with the secret of the webhook it goes to, but not
  see it. A secret you never configured, and that has
  no recognisable name, cannot be detected.

### What only you can do

- See and type secrets, connect agents, change what they may do, and approve.
- Apply a configuration file, and put a test or a workflow on a schedule.
- Change how long history is kept in general, compact the database, and back it up.
- Pin requests, write notes on them, and save searches.

**Pause agents** stops all of them at once; `sidegate mcp stop` does the same.
Resuming is only possible on screen. Everything an agent did is listed under
**AI agents → Activity**.

## Troubleshooting

```bash
sidegate mcp doctor
```

| What you see | What to do |
| --- | --- |
| Only the tool `connect_sidegate` | The agent waits for approval. Confirm its code under **AI agents** |
| "Sidegate is not running" | Run `sidegate start`, or check that nothing else uses the port |
| "This agent is not connected" | Its access was removed. Delete it under **AI agents** and start the agent again |
| "Too many calls" | An agent may make 120 calls a minute, 30 of them changes and 10 to other addresses |
