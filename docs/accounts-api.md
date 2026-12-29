# Accounts API

How Mycelium Runtime shows and changes the accounts a person connected. All addresses are on the origin of the router. IDs are UUIDs and times are RFC 3339 in UTC. No answer contains a login.

| Request                                                     | Does                                                                                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `POST /api/accounts`                                        | Checks the login with the service, then saves the account. Answers 201 with the account and `found`           |
| `POST /api/accounts/check`                                  | Checks the login and saves nothing. Answers `{"found": ...}`                                                  |
| `GET /api/accounts`                                         | Every account                                                                                                 |
| `GET /api/accounts/:id`                                     | One account. Ask again to follow a sign-in                                                                    |
| `PATCH /api/accounts/:id`                                   | Changes only the fields sent: `name`, `enabled`, `address`, `account`, `secret`, `settings`, `tokenExpiresAt` |
| `DELETE /api/accounts/:id`                                  | Deletes the account and its login                                                                             |
| `GET /api/accounts/apps/:kind`                              | `callbackAddress`, and `apps`: the OAuth apps already saved, each with `accountId`, `name` and `identifier`   |
| `POST /api/accounts/:id/sign-in`                            | Answers `{"address": "..."}`. Open it in the person's browser within 10 minutes                               |
| `DELETE /api/accounts/:id/sign-in`                          | Signs out and keeps the account                                                                               |
| `GET /api/accounts/:id/servers`                             | The servers of a Discord or Stoat account, for a rule. See [mentions.md](mentions.md)                         |
| `GET /api/accounts/:id/servers/:server/channels`            | The channels of one server                                                                                    |
| `GET /api/accounts/:id/servers/:server/people?query=<text>` | People of one server, at most 10, without bots                                                                |
| `GET /api/accounts/:id/people?query=<text>`                 | The same, across every server of the account                                                                  |

## Signing a request

Runtime makes these requests, never an agent and never a browser. Each one carries `Authorization: Bearer <token>`, the same token as for `/mcp`, and a signature in the header `Mycelium-Call`. It follows [signed-calls.md](signed-calls.md), with the same key, lifetime and replay rules, and these claims:

| Claim                      | Value                                                                         |
| -------------------------- | ----------------------------------------------------------------------------- |
| `iss`, `iat`, `exp`, `jti` | As for a tool call                                                            |
| `purpose`                  | `accounts`                                                                    |
| `aud`                      | `https://router.example.com/api/accounts`                                     |
| `tool`                     | The method, a space, and the path with its query, such as `GET /api/accounts` |
| `args`                     | The hash of the JSON body, or of `{}` when there is none                      |

`group`, `chat` and `agent` are left out. A call signed for a chat gets 403 `call_not_signed` here, and a call signed for accounts is refused at `/mcp`. None of these requests is offered as a tool.

The token alone reads and changes nothing. Never log the `Mycelium-Call` header or a request body: `args` is a plain hash of a body that can hold a password.

[accounts-call-vectors.json](accounts-call-vectors.json) holds signed calls, each marked as accepted or refused at the time in `now`. The key in it is the published example of RFC 8037 and must never be used for a real network.

The one request without a signature is the address that a service sends the person's browser to after a sign-in. It is accepted only with the sealed `state` from the sign-in that Runtime started, for 10 minutes.

## Connecting

```json
{
  "kind": "paperless",
  "name": "Home papers",
  "address": "https://papers.example.com",
  "account": "",
  "secret": "...",
  "settings": {},
  "tokenExpiresAt": null
}
```

- `secret` is the API key, token, password or OAuth secret. `account` is the username, email address or OAuth identifier. Leave out what the service does not use.
- `sameAppAs` takes the ID of another account of the same service in place of `account` and `secret`, to use its OAuth app again.
- An `address` with a username or a password in it is refused with `url_invalid`, because the address is shown and is not stored as a login.
- Changing `address` needs `secret` again, so a login never goes to a new address by itself.
- A login that is replaced with `PATCH` is checked first. If the service refuses it, the old one stays.

What each service takes, besides `name`. A field marked with a question mark is optional:

| `kind`      | `address` | `account`                          | `secret`        | `settings`                                                                                                                                               |
| ----------- | --------- | ---------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zulip`     | Server    | Email address                      | API key         |                                                                                                                                                          |
| `discord`   |           | The name people know the person by | Bot token       |                                                                                                                                                          |
| `stoat`     | Server    |                                    | Token           | `token_kind`: `bot` or `user`                                                                                                                            |
| `email`     |           | Username                           | Password        | `imap_host`, `imap_port`?, `imap_tls`?, `smtp_host`, `smtp_port`?, `smtp_tls`?, `from`?. `imap_tls` and `smtp_tls` are `tls`, the default, or `starttls` |
| `caldav`    | Server    | Username                           | App password    |                                                                                                                                                          |
| `paperless` | Server    |                                    | API token       |                                                                                                                                                          |
| `tandoor`   | Server    |                                    | API token       |                                                                                                                                                          |
| `actual`    | Server    |                                    | Server password | `budget_sync_id`, `encryption_password`?                                                                                                                 |
| `freeagent` |           | OAuth identifier                   | OAuth secret    |                                                                                                                                                          |
| `lastfm`    |           | Username                           | Shared secret   | `api_key`                                                                                                                                                |

## An account

`id`, `kind`, `name`, `toolPrefix`, `address`, `account`, `settings`, `secretSettings` (the names of settings that hold a saved login), `status`, `enabled`, `signedIn`, `signedInAs`, `signedInAt`, `tokenExpiresAt`, `createdAt`, `lastUsedAt` (the last call), `lastError` and `tools`.

| `status`        | Meaning                                    |
| --------------- | ------------------------------------------ |
| `connected`     | Its tools work                             |
| `needs_sign_in` | The person has to sign in with the service |
| `expires_soon`  | The token expires within 14 days           |
| `expired`       | The date the person gave has passed        |
| `off`           | Turned off. Its tools are not offered      |

`signedInAs` is the name the service gives the login, such as the FreeAgent company, or the bot's name for a Discord or Stoat account that is listening. It is null when the account is not signed in, when the service did not give a name, and for services without one. `account` holds the OAuth identifier until then, so show `signedInAs`.

`mentions` is `{"lastAt": "<time>", "error": null}` for a Discord or Stoat account: `lastAt` is the time of the last mention, or null, and `error` says why no mentions arrive and how to fix it, or is null. The field itself is null for services without mentions. See [mentions.md](mentions.md).

A sign-in is approved once `signedInAt` is later than the moment the form started it.

## Errors

`{"code": "...", "message": "...", "errors": [{"field": "...", "message": "..."}]}`. `field` is the name used in the request, or the name of a setting. `message` says how to fix it and can be shown to the person.
