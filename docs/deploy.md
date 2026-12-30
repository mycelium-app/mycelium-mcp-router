# Deploying the MCP Router

One container on port 3000 and a Postgres database. There is no volume. Examples use `router.example.com`.

Run one instance. A second one would listen to the same Discord and Stoat accounts, and only the instance Runtime is connected to delivers mentions.

The reverse proxy has to pass WebSocket connections on `/api/live/runtime` and keep them open for at least 75 seconds without traffic. Give the container 15 seconds to stop.

| What            | Value                                                                          |
| --------------- | ------------------------------------------------------------------------------ |
| Image           | `mycelium-mcp-router`, built from the `Dockerfile`                             |
| Port            | 3000, plain HTTP. The proxy ends HTTPS                                         |
| Database        | Postgres 18, one database whose owner is the router's user                     |
| Route           | `router.example.com`, every path. The proxy accepts request bodies up to 30 MB |
| Outgoing access | HTTPS to the services people connect, and IMAP and SMTP for email              |

## Settings

| Variable             | Needed | Value                                                                                           |
| -------------------- | ------ | ----------------------------------------------------------------------------------------------- |
| `ORIGIN`             | yes    | `https://router.example.com`. The address people and apps use. It must match the sign-in client |
| `DATABASE_URL`       | yes    | The Postgres database                                                                           |
| `SEALING_KEY`        | yes    | 32 random bytes in base64. It seals every login                                                 |
| `OIDC_ISSUER`        | yes    | The address of the identity provider, as in its `issuer`                                        |
| `OIDC_CLIENT_ID`     | yes    | The ID of the sign-in client                                                                    |
| `OIDC_CLIENT_SECRET` | yes    | Its secret                                                                                      |
| `SESSION_SECRET`     | yes    | At least 32 random characters. Changing it means that apps have to connect again                |
| `MAIL_EXTRA_CA`      | no     | A PEM file with an extra certificate authority to trust for mail servers                        |
| `SKIP_MIGRATIONS`    | no     | `true` starts without changing the database. The default changes it at start                    |
| `PORT`               | no     | 3000                                                                                            |

Keep `SEALING_KEY` apart from the database backups. Without it the saved logins cannot be read, and everyone has to connect their accounts again.

Without one of the needed settings the router lets nobody in, and `/readyz` names the missing ones.

`RUNTIME_NETWORK`, `RUNTIME_PUBLIC_KEYS` and `RUNTIME_TOKEN` of v0.1.0 are no longer read. Remove them.

## The sign-in client

Create an OpenID Connect client at the identity provider:

| What     | Value                                             |
| -------- | ------------------------------------------------- |
| Type     | Confidential, authorization code with PKCE (S256) |
| Callback | `https://router.example.com/api/auth/callback`    |
| Scopes   | `openid profile`                                  |

Everyone who may use this client can use the router. Each person sees only their own accounts. Limit who can sign in at the identity provider.

## Connecting apps

1. Open `https://router.example.com` and sign in.
2. Add `https://router.example.com/mcp` as an MCP server in Mycelium Runtime.
3. Runtime opens the router's page. Choose "Allow".

Never log request bodies or the `Authorization` header in the proxy. They can hold a login or a token.

## Updating from v0.1.0

v0.2.0 keeps accounts by person. An installation of v0.1.0 that holds accounts cannot be updated: the migration fails, nothing is changed, and `/readyz` answers 503. Delete the accounts in v0.1.0 first.

## Health

- `/healthz` answers 200 while the process runs. Restart on this one.
- `/readyz` answers 503 until the database has been brought up to date and can be reached. Send traffic on this one. When a migration fails, the process stays up and the reason is at the top of the log.

## Sign-in at other services

FreeAgent sends people back to `https://router.example.com/api/accounts/callback/freeagent`. Each person enters this address in the app they create at FreeAgent.
