> <picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/mycelium-app/mycelium-mcp-router/HEAD/docs/ai-x-dark.svg"><img align="left" width="72" height="72" alt="AI:X" src="docs/ai-x-light.svg"></picture>
> **This software is [AI made](https://0rwx.com/).**<br>
> This software is serving a relatively simple purpose, no stability issues found yet. It builds on existing solved problems from Mycelium (legacy). My confidence level of this project is 4/5.<br clear="left">

# Mycelium MCP Router

One MCP server for the services a person uses: Zulip, Discord, Stoat, email, calendars (CalDAV), Paperless-ngx, Tandoor, Actual, FreeAgent and Last.fm. A person connects their accounts once, and their agents get the tools of each account under its name.

This is early software. Its tools and settings can still change.

`apps/server` is the service (NestJS, Postgres). `apps/web` is its page (Svelte). One process serves both.

## Run it

[docs/deploy.md](docs/deploy.md) describes the container, its settings and its addresses.

## Work on it

Install [mise](https://mise.jdx.dev) and Docker, then:

```sh
mise install
pnpm install
mise run db:up
mise run check
mise run test
```

The tests use made-up accounts on stand-in servers. They never reach a real service.

## How it works

- A person signs in on the router's page with OpenID Connect, connects their accounts and sees which apps use them. No tool can change an account.
- The MCP endpoint is `/mcp`. Apps connect over OAuth: they register themselves, and the person allows each one on the page.
- A mention on Discord or Stoat can start a chat in Mycelium Runtime. The person sets the rules on the page: [docs/mentions.md](docs/mentions.md).
- Each tool says through MCP annotations whether it reads, writes or deletes. The app that runs the agent decides what to allow, ask about or refuse. The router does not.

## Licence

[WTFPL](LICENSE)

Parts of the Actual Budget tools come from Actual and keep [its licence](apps/server/src/services/actual/LICENSE-actual.txt).
