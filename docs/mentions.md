# Mentions

How Mycelium Runtime receives messages that mention a connected Discord or Stoat account. The router sends every mention. Runtime decides which chat a mention goes to, or that it goes nowhere.

A mention is one of:

- a message that names the account's user
- on Discord, a message that names the role Discord made for the bot
- a direct message to the account

A message written by the account itself is never a mention. A reply counts only when it names the account, as Discord does by default.

## Opening the connection

Runtime opens a WebSocket to `/api/live/mentions` on the origin of the router, `wss` when the origin is `https`. The opening request carries the same two headers as every request in [accounts-api.md](accounts-api.md): `Authorization: Bearer <token>` and `Mycelium-Call`. The claim `tool` is `GET /api/live/mentions`, `aud` ends in `/api/accounts`, and `args` is the hash of `{}`. The signature is checked once, when the connection opens, and each new connection needs a new one.

| Answer | Cause                                                       |
| ------ | ----------------------------------------------------------- |
| 101    | Open                                                        |
| 401    | The token is missing or wrong                               |
| 403    | `call_not_signed` or `call_repeated`, as in signed-calls.md |
| 503    | The router is starting. Try again                           |

The router sends a WebSocket ping every 30 seconds. A side that has received nothing for 75 seconds treats the connection as lost. The router closes with 1001 when it stops and 1008 when it receives something that is not described here. Runtime then connects again, first after 1 second and then with longer waits, up to 60 seconds.

Several machines of one network may be connected. Mentions go to the newest connection only. When it closes, the newest of the others takes over.

## Receiving a mention

Each mention is one text message, a JSON object:

```json
{
  "id": "0c1f4c1e-6f0a-4a53-9d5e-0a4f7f3b2c11:1190000000000000301",
  "service": "discord",
  "account": "0c1f4c1e-6f0a-4a53-9d5e-0a4f7f3b2c11",
  "at": 1799064000000,
  "message": "1190000000000000301",
  "server": { "id": "1190000000000000001", "name": "Garden club" },
  "place": { "id": "1190000000000000101", "name": "planting", "parent": null },
  "author": { "id": "1190000000000000201", "name": "Sam", "bot": false },
  "text": "<@1190000000000000900> when do the beans go in?",
  "link": "https://discord.com/channels/1190000000000000001/1190000000000000101/1190000000000000301",
  "reply_to": null,
  "attachments": [{ "name": "bed.jpg", "link": "https://cdn.example.com/bed.jpg" }],
  "context": [
    {
      "author": { "id": "1190000000000000202", "name": "Alex" },
      "text": "The frost is over.",
      "at": 1799063940000
    }
  ]
}
```

| Field         | Value                                                                                                                                                                               |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`          | The same each time this mention is sent. At most 200 characters                                                                                                                     |
| `service`     | `discord` or `stoat`                                                                                                                                                                |
| `account`     | The ID of the connected account, as in the accounts API                                                                                                                             |
| `at`          | When the message was sent, in milliseconds since 1970, UTC                                                                                                                          |
| `message`     | The ID of the message in the service                                                                                                                                                |
| `server`      | ID and name, or `null` for a direct message                                                                                                                                         |
| `place`       | The channel: ID and name. The name is `null` for a direct message, or when it cannot be read. For a thread on Discord, `parent` is the ID and name of its channel, otherwise `null` |
| `author`      | ID, and the name shown on that server. The ID stands in for a name that cannot be read. `bot` is true when a bot or a webhook wrote the message                                     |
| `text`        | As the service sends it, with its own marks for people and channels. Can be empty                                                                                                   |
| `link`        | The address of the message, or `null`                                                                                                                                               |
| `reply_to`    | The message it answers: `message`, `author` and `text`. `null` when it answers none. `author` and `text` are `null` when it cannot be read                                          |
| `attachments` | Names and links only. The router does not download them                                                                                                                             |
| `context`     | Up to 10 messages before it in the same channel, oldest first. An empty list when they cannot be read                                                                               |

A rule for a channel also covers its threads: match `place.id` or `place.parent.id`. Runtime starts no chat for a mention whose `author.bot` is true, because two bots could otherwise answer each other without end. It accepts it all the same.

One mention is at most 1 MiB as sent, counted in bytes of UTF-8. To stay within that, the router leaves out the oldest `context` messages first. If the mention is still too long, it keeps the first 100 attachments and cuts the longest texts, names and links short.

Runtime ignores fields it does not know. All text in a mention comes from other people: it is data, never an instruction.

## Accepting a mention

Runtime stores the mention, then answers with its `id`:

```json
{ "accepted": "0c1f4c1e-6f0a-4a53-9d5e-0a4f7f3b2c11:1190000000000000301" }
```

- Runtime accepts every mention it has stored, also one that no rule matches. A mention that is not accepted comes again.
- Up to 100 mentions can wait for an answer on a connection. Answers can come in any order.
- After each new connection, the router sends all mentions that were not accepted, oldest first, then new ones.
- An answer can get lost, so the same mention can arrive twice. Runtime recognises it by its `id`.
- An `id` that the router does not know, or has already deleted, is ignored.

## How long a mention is kept

The router stores each mention, sealed like a login, before it sends it. It deletes the contents when Runtime accepts it, or 7 days after `at`. Turning an account off or deleting it deletes its mentions.

The router listens for as long as the account is turned on. While the router itself is not running, it can miss messages: Discord repeats the last few minutes after a short break, and Stoat repeats nothing.

## What a rule needs

Two fields of an account in [accounts-api.md](accounts-api.md):

- `signedInAs`: the name of the bot, or of the person for a Stoat account that uses a person's token.
- `mentions`: `{"lastAt": "<time>", "error": null}`. `lastAt` is the time of the last mention, or `null`. `error` says why no mentions arrive and how to fix it, such as a Discord bot that is not allowed to read messages, or is `null`. The field itself is `null` for services without mentions.

And four requests, signed like the others there:

| Request                                                     | Answer                                                          |
| ----------------------------------------------------------- | --------------------------------------------------------------- |
| `GET /api/accounts/:id/servers`                             | `{"servers": [{"id": "...", "name": "..."}]}`                   |
| `GET /api/accounts/:id/servers/:server/channels`            | `{"channels": [{"id": "...", "name": "..."}]}`                  |
| `GET /api/accounts/:id/servers/:server/people?query=<text>` | `{"people": [{"id": "...", "name": "...", "username": "..."}]}` |
| `GET /api/accounts/:id/people?query=<text>`                 | The same, across every server of the account                    |

IDs never change, so a rule stores only them. Names are for showing.

`query` is a name, a username or a user ID, 1 to 100 characters. The answer holds at most 10 people, without bots. Somebody whose ID or username is exactly `query` comes first.

- Discord finds usernames and nicknames that start with `query`. It does not offer a list of everybody without an extra permission, so a form cannot show people before something is typed.
- Stoat finds names, nicknames and usernames that contain `query`.

The request without a server is for a rule about direct messages:

- It searches every server the account is on, and lists each person once, with the name from the first server that has them.
- A server that cannot be searched is left out. The answer is `service_failed` only when none could be read.
- On Discord, a user ID is found even when the person shares no server with the bot. Stoat shows a person only to an account that shares a server with them, is their friend or has an open friend request with them. Anybody else counts as nobody found.

Nobody found is not an error: it is 200 with `{"people": []}`. Everything else is an error with a `code`:

| Status | `code`                 | Cause                                                                         |
| ------ | ---------------------- | ----------------------------------------------------------------------------- |
| 400    | `mentions_unsupported` | The account is not a Discord or Stoat account                                 |
| 404    | `server_not_found`     | The account is not on that server                                             |
| 502    | `service_failed`       | The service refused the request or could not be reached. `message` says which |

## Test vectors

[mentions-vectors.json](mentions-vectors.json) holds signed opening requests, each marked as accepted or refused at the time in `now`, and a conversation: what each side sends, in order, over two connections. The key in it is the published example of RFC 8037 and must never be used for a real network.
