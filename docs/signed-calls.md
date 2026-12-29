# Signed calls

How an app that runs agents, such as Mycelium Runtime, proves to an MCP server which group and chat a tool call comes from. The contract is the same for every server. What a group may do is each server's own decision.

## Who signs

The signer is a network: one installation of the app, with one ID that never changes. It has an Ed25519 key pair used only for signed calls. The private key stays with the app.

A server is given two things about a network before it accepts calls:

- the network ID, 1 to 200 characters
- the public key as a JWK: `{"kty": "OKP", "crv": "Ed25519", "x": "..."}`

The key ID is the JWK thumbprint of the public key (RFC 7638, SHA-256, base64url without padding), so both sides work it out from the key.

## Signing a call

Each `tools/call` carries a compact JWS in `params._meta["mycelium/call"]`. The header is `{"alg": "EdDSA", "kid": "<key ID>"}`. Every claim is required, except `accounts`:

| Claim      | Value                                                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `iss`      | The network ID                                                                                                                                                           |
| `aud`      | The MCP address of the server, with its path and without a slash at the end, such as `https://harbour.example.com/mcp`                                                   |
| `iat`      | When it was signed, in seconds                                                                                                                                           |
| `exp`      | At most 60 seconds after `iat`                                                                                                                                           |
| `jti`      | A new random ID for each call, 16 to 200 characters                                                                                                                      |
| `group`    | The network's ID for the chat's group, or `null` for a chat in No Group                                                                                                  |
| `chat`     | The network's ID for the chat                                                                                                                                            |
| `agent`    | The name to show for the agent, such as "Release captain". 1 to 200 characters                                                                                           |
| `tool`     | The name of the tool, as the server lists it                                                                                                                             |
| `args`     | The hash of `params.arguments`                                                                                                                                           |
| `accounts` | Only for a tool that uses more than one account: the IDs of the other accounts the chat may use. See [Tools that use a second account](#tools-that-use-a-second-account) |

To make `args`: write the arguments as canonical JSON (RFC 8785), hash the UTF-8 bytes with SHA-256, and encode the hash as base64url without padding. Missing arguments count as `{}`.

The app takes `group`, `chat` and `agent` from its own records. It never takes them from the agent or from the tool's arguments.

A router between the app and the server passes the signature on unchanged. `aud`, `tool` and `args` are what the final server receives, so the app signs that server's address and its own name for the tool, even when the router shows the tool under another name.

If the app replaces something in the arguments before it sends the call, it signs the replaced ones. This matters for files: a server cannot read the disk of an agent, so its tools take contents only. An app that lets its agents name a file, such as `path` in place of `content`, reads the file itself, from inside the chat's folder only, and signs and sends the call with the contents. For an answer that belongs in a file, such as `save_to`, the app takes that argument out and writes the answer itself.

## Tools that use a second account

A tool can act on another account than its own, such as an email moved from one account to another. The server names the arguments that hold an account ID in the tool's `_meta["mycelium/accounts"]`, such as `["destination_account"]`.

Before the app signs a call to such a tool, it checks the same tool on each account named in those arguments. The strictest rule decides: deny, then ask, then allow. It then lists the account IDs it checked in the claim `accounts`.

The server refuses a call that names another account in one of those arguments when `accounts` does not hold its ID, or is missing. The tool's own account needs no claim.

## Checking a call

The server refuses the call unless all of these hold:

- The network and key ID are ones it was given, and the signature is valid for that key.
- `aud`, `tool` and `args` match the call it received.
- `exp` is at most 60 seconds after `iat`, and the time is between them. Clocks may differ by 5 seconds.
- The `jti` was not used before with that key. The server remembers it until the call has expired.

| Code              | Cause                                                      |
| ----------------- | ---------------------------------------------------------- |
| `call_not_signed` | The signature is missing, or one of the first three failed |
| `call_repeated`   | The `jti` was used before. A retry needs a new signature   |

## Limit

Whoever can read the private key can sign for any group. If agents run as the same user as the app on that machine, without a sandbox policy, an agent could read the key. Run agents as a separate user, or under a policy that closes the app's files to them.

## Test vectors

[signed-call-vectors.json](signed-call-vectors.json) holds argument hashes and signed calls, each marked as accepted or refused at the time in `now`. The key in it is the published example of RFC 8037 and must never be used for a real network.

## In Mycelium Artefacts

A connection made for one fixed group does not sign: every call gets that group. A connection for all groups signs, and works like this:

1. A person connects the app in Settings, Connected apps, with its network ID and public key. They get a token, shown once.
2. The app sends its groups with `PUT /api/connected-app/groups` and `Authorization: Bearer <token>`:

   ```json
   { "groups": [{ "id": "g-work", "name": "Work" }] }
   ```

   The list replaces the previous one. IDs must never be reused for another group. A changed name keeps its match, and a group left out loses it. The app sends the list again whenever a group is added, renamed or removed.

3. A person matches each group once. Names are never matched on their own. Calls from a group without a match are refused with `group_not_matched`.
4. Each call to `/mcp` carries the token as well as the signature. The token alone can list tools and call none.

A chat in No Group is known by its `chat` ID, so access that a person gives it belongs to that chat alone. A person can remove the connection at any time. Its calls are refused from then on.
