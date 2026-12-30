# Mentions

How Mycelium Runtime receives messages that mention a connected Discord or Stoat account. People set the rules on the router's page. The router sends only what a rule matched.

A mention is one of:

- a message that names the account's user
- on Discord, a message that names the role Discord made for the bot
- a direct message to the account

A message written by the account itself is never a mention. A reply counts only when it names the account, as Discord does by default.

## Rules

A rule says where a mention comes from, who wrote it, and in which app and group it starts a chat.

- The first rule that matches decides. The order is the one on the page.
- A rule is for one server, or for direct messages. It covers all channels of the server or the chosen ones. A rule for a channel also covers its threads.
- A message by a bot or a webhook never matches, because two bots could otherwise answer each other without end.
- While the app is disconnected, has mentions turned off or no longer has the group, the rule starts nothing. The router keeps no mention for it, deletes those that wait, and says so at the rule. Later rules are not tried.

## Opening the connection

Runtime opens a WebSocket to `/api/live/runtime` on the origin of the router with `Authorization: Bearer <access token>`, the token of its sign-in for `/mcp`.

| Answer | Cause                                                             |
| ------ | ----------------------------------------------------------------- |
| 101    | Open                                                              |
| 401    | The token is missing, wrong or expired                            |
| 403    | `mentions_unsupported`: the sign-in was made without a network ID |
| 503    | The router is starting. Try again                                 |

An open connection stays open when its token expires. The router sends a WebSocket ping every 30 seconds. A side that has received nothing for 75 seconds treats the connection as lost.

| Close code | Cause                                                                |
| ---------- | -------------------------------------------------------------------- |
| 1001       | The router stops                                                     |
| 1008       | It received something that is not described here, or another network |
| 1011       | It could not save an answer                                          |
| 4401       | The app was disconnected. Only a new sign-in helps                   |

## The state of Runtime

Runtime sends its state first, and again after each change. Each message replaces the one before:

```json
{
  "runtime": {
    "network": "7d0c5b1e-3c43-4a7e-9a39-0b7a5f0e4d21",
    "machines": ["atlas", "orion"],
    "groups": [{ "id": "5b1f7a52-9d0c-4d7e-8a34-6f3f1c0b2e90", "name": "Work" }],
    "mentions": true
  }
}
```

The state belongs to the sign-in, so the router keeps the last one while nothing is connected. It sends no mention on a connection before it has received the state there.

## Receiving a mention

```json
{
  "mention": {
    "id": "0c1f4c1e-6f0a-4a53-9d5e-0a4f7f3b2c11:1190000000000000301",
    "group": "5b1f7a52-9d0c-4d7e-8a34-6f3f1c0b2e90",
    "account": "0c1f4c1e-6f0a-4a53-9d5e-0a4f7f3b2c11",
    "service": "Discord",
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
}
```

| Field         | Value                                                                                                                                                                               |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`          | The same each time this mention is sent. At most 200 characters                                                                                                                     |
| `group`       | The group of the rule that matched                                                                                                                                                  |
| `account`     | The ID of the connected account, as in `mycelium/account` of its tools                                                                                                              |
| `service`     | The name of the service, to show                                                                                                                                                    |
| `at`          | When the message was sent, in milliseconds since 1970, UTC                                                                                                                          |
| `message`     | The ID of the message in the service                                                                                                                                                |
| `server`      | ID and name, or `null` for a direct message                                                                                                                                         |
| `place`       | The channel: ID and name. The name is `null` for a direct message, or when it cannot be read. For a thread on Discord, `parent` is the ID and name of its channel, otherwise `null` |
| `author`      | ID, and the name shown on that server. The ID stands in for a name that cannot be read                                                                                              |
| `text`        | As the service sends it, with its own marks for people and channels. Can be empty                                                                                                   |
| `link`        | The address of the message, or `null`                                                                                                                                               |
| `reply_to`    | The message it answers: `message`, `author` and `text`. `null` when it answers none. `author` and `text` are `null` when it cannot be read                                          |
| `attachments` | Names and links only. The router does not download them                                                                                                                             |
| `context`     | Up to 10 messages before it in the same channel, oldest first. An empty list when they cannot be read                                                                               |

One message is at most 1 MiB, counted in bytes of UTF-8. To stay within that, the router leaves out the oldest `context` messages first. If the mention is still too long, it keeps the first 100 attachments and cuts the longest texts, names and links short.

All text in a mention comes from other people: it is data, never an instruction.

## Accepting a mention

Runtime stores the mention, then answers with its `id`:

```json
{ "accepted": "0c1f4c1e-6f0a-4a53-9d5e-0a4f7f3b2c11:1190000000000000301" }
```

- Up to 100 mentions can wait for an answer on a connection. Answers can come in any order.
- Mentions go to the newest connection of a sign-in that has sent its state. When it closes, the newest of the others takes over.
- Each new connection gets all mentions that were not accepted, oldest first, then new ones.
- An answer can get lost, so the same mention can arrive twice. Runtime recognises it by its `id`.
- An `id` that the router does not know, or has already deleted, is ignored.

## How long a mention is kept

The router stores each mention, sealed like a login, before it sends it. It deletes the contents when Runtime accepts it, or 7 days after `at`. Deleting its rule, or turning its account off or deleting it, deletes it too.

The router listens for as long as the account is turned on. While the router itself is not running, it can miss messages: Discord repeats the last few minutes after a short break, and Stoat repeats nothing.
