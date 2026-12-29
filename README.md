# Mycelium MCP Router

One MCP server for the services a person uses: Zulip, Discord, Stoat, email, calendars (CalDAV), Paperless-ngx, Tandoor, Actual, FreeAgent and Last.fm. A person connects their accounts once, and their agents get the tools of each account under its name.

This is early software. Its tools and settings can still change.

`apps/server` is the whole service (NestJS, Postgres).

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

## How agents call it

- The MCP endpoint is `/mcp`. Mycelium Runtime connects with the token from the deployment.
- Each call carries a signature: [docs/signed-calls.md](docs/signed-calls.md).
- Runtime connects and changes the accounts for the person: [docs/accounts-api.md](docs/accounts-api.md). No tool can.
- Each tool says through MCP annotations whether it reads, writes or deletes. The app that runs the agent decides what to allow, ask about or refuse. The router does not.

## Licence

[WTFPL](LICENSE)

Parts of the Actual Budget tools come from Actual and keep [its licence](apps/server/src/services/actual/LICENSE-actual.txt).
