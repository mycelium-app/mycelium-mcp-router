# Deploying the MCP Router

One container on port 3000 and a Postgres database. There is no volume. Examples use `router.example.com`.

Run one instance per network. A second one would listen to the same Discord and Stoat accounts, and only the instance Runtime is connected to delivers mentions.

The reverse proxy has to pass WebSocket connections on `/api/live/mentions` and keep them open for at least 75 seconds without traffic. Give the container 15 seconds to stop.

| What            | Value                                                                          |
| --------------- | ------------------------------------------------------------------------------ |
| Image           | `mycelium-mcp-router`, built from the `Dockerfile`                             |
| Port            | 3000, plain HTTP. The proxy ends HTTPS                                         |
| Database        | Postgres 18, one database whose owner is the router's user                     |
| Route           | `router.example.com`, every path. The proxy accepts request bodies up to 30 MB |
| Outgoing access | HTTPS to the services people connect, and IMAP and SMTP for email              |

## Settings

| Variable              | Needed | Value                                                                                                  |
| --------------------- | ------ | ------------------------------------------------------------------------------------------------------ |
| `ORIGIN`              | yes    | `https://router.example.com`. Signed calls name this address, so it must match what Runtime uses       |
| `DATABASE_URL`        | yes    | The Postgres database                                                                                  |
| `SEALING_KEY`         | yes    | 32 random bytes in base64. It seals every login                                                        |
| `RUNTIME_NETWORK`     | yes    | The network ID of Mycelium Runtime. The accounts belong to it, so it must not change                   |
| `RUNTIME_PUBLIC_KEYS` | yes    | A JSON list of the public keys Runtime signs with, each `{"kty": "OKP", "crv": "Ed25519", "x": "..."}` |
| `RUNTIME_TOKEN`       | yes    | 32 random bytes in base64url or hex, made for this deployment                                          |
| `MAIL_EXTRA_CA`       | no     | A PEM file with an extra certificate authority to trust for mail servers                               |
| `SKIP_MIGRATIONS`     | no     | `true` starts without changing the database. The default changes it at start                           |
| `PORT`                | no     | 3000                                                                                                   |

Keep `SEALING_KEY` apart from the database backups. Without it the saved logins cannot be read, and everyone has to connect their accounts again.

## Connecting Runtime

1. Make the token, for example with `openssl rand -hex 32`, and set it as `RUNTIME_TOKEN`.
2. Set `RUNTIME_NETWORK` and `RUNTIME_PUBLIC_KEYS` from Runtime's settings.
3. Enter the router's address and the token once in Runtime's settings.

To replace a key, add the new one to the list, change it in Runtime, then remove the old one. The router has no sign-in for people: they connect and change their accounts in Runtime.

Never log the `Mycelium-Call` header or request bodies in the proxy. A body can hold a login, and the header holds a hash of the body.

## Health

- `/healthz` answers 200 while the process runs. Restart on this one.
- `/readyz` answers 503 until the database has been brought up to date and can be reached. Send traffic on this one. When a migration fails, the process stays up and the reason is at the top of the log.

## Sign-in at other services

FreeAgent sends people back to `https://router.example.com/api/accounts/callback/freeagent`. Each person enters this address in the app they create at FreeAgent.
