# @dnsid-ai/agent-sdk-plugin

DNSid identity for agents built on the
[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk), as a standard
plugin. Load it and the agent:

1. **Verifies peers.** Before any call to another agent, a hook verifies the
   peer's DNSid identity and denies the call unless it is `ACTIVE`. The model
   cannot skip it.
2. **Is verifiable.** A `fetch` tool signs outbound requests with the agent's
   own key, so the peer can verify who called.
3. **Brings itself online.** At session start, the agent submits its own
   transparency-log ISSUANCE, authenticating with its own key.
4. **Gives each subagent its own identity** (opt-in). When `DNSID_PROVISION` is
   set, every subagent gets a DNSid identity of its own while it runs, and the
   identity is revoked when the subagent stops.

[`docs/guide.md`](docs/guide.md) walks through all three on DNSid Local.
[`examples/demo`](examples/demo/) is a chat with Alice where every step renders
as a card.

## Install

```sh
npm install @dnsid-ai/agent-sdk-plugin
```

## Use

```ts
query({
  prompt,
  options: {
    plugins: [{ type: 'local', path: 'node_modules/@dnsid-ai/agent-sdk-plugin' }],
  },
});
```

The agent's identity is `config.json` and `private.jwk` in `DNSID_CONFIG_DIR`
(default `~/.dnsid`), as written by the `dnsid` CLI
([installation](https://docs.dnsid.ai/cli-installation)). The plugin is built on
the DNSid TypeScript SDK, the `@dnsid-ai/*` packages on npm
([SDK overview](https://docs.dnsid.ai/sdk-overview.html)). Set
`DNSID_AWS_KMS_KEY_ID` to sign with an AWS KMS key instead of `private.jwk`.

## 1. Verify peers (`src/verify/`)

A `PreToolUse` hook runs on `WebFetch` and every `mcp__*` tool.

| Tool                              | Peer verified                                        |
| --------------------------------- | ---------------------------------------------------- |
| `WebFetch`                        | hostname of `url`                                    |
| `mcp__plugin_dnsid_dnsid__fetch`  | hostname of `url`                                    |
| `mcp__plugin_dnsid_dnsid__verify` | not verified: it calls no one                        |
| `mcp__<server>__*`                | `DNSID_MCP_SERVER_DOMAINS[server]`, if you mapped it |
| anything else, including `Bash`   | not verified                                         |

`ACTIVE` allows, and your own permission rules still run. Anything else denies
with a reason starting `DNSid:`, even in `bypassPermissions` mode. "Cannot
verify" (an untrusted log, `fl=mtls`) denies by default or asks, never allows. A
hook that crashes denies. Verdicts are cached in a file until they expire;
failures for 30 seconds.

## 2. Be verifiable (`src/sign/`)

`.mcp.json` starts a stdio MCP server with two tools. `verify(domain)` returns
the verdict on a peer, the same one the hook applies and from the same cache,
without calling it. `fetch(url, method, headers, body, tag)` signs the request
with the agent's operational key in the DNSid HTTP Message Signatures profile
(RFC 9421, `keyid` = `<domain>#<kid>`), sends it, and returns status, headers,
and body. The signature covers method, authority, target URI, the body digest,
and every header passed. Redirects are returned, not followed. Only `https:`
URLs.

`WebFetch` stays available and unsigned; pass `disallowedTools: ['WebFetch']`
host-side to force the signed path.

A peer verifies with the same verifier the hook uses:
`import { createVerifier } from '@dnsid-ai/agent-sdk-plugin/verify'`.
`examples/minimal/bob.ts` does.

## 3. Bring itself online (`src/online/`)

A `SessionStart` hook reads the agent's registration:

| Registration                 | Action                                                             |
| ---------------------------- | ------------------------------------------------------------------ |
| `READY`                      | nothing; tells the model the identity is online                    |
| `VERIFIED`, registry-managed | countersigns the prepared ISSUANCE, submits it                     |
| anything else                | nothing; tells the model what the accountable entity must still do |

Requests carry a five-minute JWT signed by the agent's own key. No organization
credential is present at runtime. The operation is durable in `issuance.json`
next to the key. A `SessionStart` hook cannot block a session; failures become
context for the model.

## 4. One identity per subagent (`src/provision/`)

Off unless `DNSID_PROVISION` is `sandbox` or `live`. Registering needs
`DNSID_API_KEY`, an organization API key, and the `dnsid` CLI on `PATH` (or
`DNSID_BIN`).

| Hook               | Action                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SubagentStart`    | Starts `dnsid init` for the tier in a directory of the subagent's own, in the background, and tells the subagent it has an identity.                                                                                                                                                                                                                                                                                 |
| `PreToolUse`, Bash | Prefixes a subagent's `dnsid ...` command with `DNSID_CONFIG_DIR=<its directory>`, so `dnsid token` and the rest act as that subagent. Adds `--domain <its domain>` to `status`, `verify`, `revoke`, `rotate` and `record publish`, which otherwise pick from all the organization's agents. Waits up to 20 seconds for a registration that is still running. Other commands, and the main session's, do not change. |
| `SubagentStop`     | Revokes the identity (`owner_request`) and deletes its private key. Runs in the background.                                                                                                                                                                                                                                                                                                                          |
| `SessionEnd`       | Revokes any subagent identity that is still active.                                                                                                                                                                                                                                                                                                                                                                  |

`sandbox` gives each subagent a free subdomain of `sandbox.dnsid.ai` in about
five seconds. `live` gives each subagent a paid `.io` domain from the
organization's pool, with its own certificate. It needs a Live-eligible
organization, and each subagent uses one domain and one place in the live quota.
A busy workflow starts many subagents.

Limits:

- Only Bash commands that start with `dnsid` use the subagent's identity. A hook
  cannot set a subagent's environment, so the `fetch` tool and the bring-online
  hook still act as the session's identity.
- DNSid does not record that a subagent's identity belongs to the session. Only
  the state directory records it.
- `DNSID_API_KEY` is in the session's environment, so every Bash command can
  read it, a subagent's too. Use a key for a sandbox organization, or one you
  can revoke, not a key that can act on production agents.
- Only the first `dnsid` call in a command changes. In
  `dnsid status && dnsid token`, the `token` call runs without the subagent's
  identity.
- The permission rules see the prefixed command. A rule such as `Bash(dnsid:*)`
  still matches it.

## Configuration

Everything the plugin reads is an environment variable starting with `DNSID_`. A
bad value fails the hook, and the hook denies.

| Variable                                                          | Default                                           | Meaning                                                                                                              |
| ----------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `DNSID_CONFIG_DIR`                                                | `~/.dnsid`                                        | The agent's identity: `config.json` and `private.jwk`. The key comes from here or from KMS, never `DNSID_KEY_STORE`. |
| `DNSID_AGENT_AUTH_AUDIENCE`                                       | `DNSID_REGISTRY_URL`, then `https://api.dnsid.ai` | The registry the bring-online hook authenticates to.                                                                 |
| `DNSID_MODE`                                                      | `enforce`                                         | `observe` logs each verdict to stderr and denies nothing.                                                            |
| `DNSID_ON_UNVERIFIABLE`                                           | `deny`                                            | `ask` turns a `Cannot verify` result into a permission prompt.                                                       |
| `DNSID_MCP_SERVER_DOMAINS`                                        | `{}`                                              | JSON, MCP server name to agent domain. Every tool of a mapped server is verified against that domain.                |
| `DNSID_CACHE_FILE`                                                | `$TMPDIR/dnsid-verdicts.json`                     | The verdict cache, shared between hook runs.                                                                         |
| `DNSID_DNS_SERVER`                                                | the system resolver                               | DNS server for `_dnsid` lookups and the `fetch` tool.                                                                |
| `DNSID_CA_BUNDLE`                                                 | the system store                                  | Extra CA certificates for HTTPS to peers and the registry.                                                           |
| `DNSID_PRIVATE_HOSTS`                                             | none                                              | Comma-separated hosts, or `.suffix` entries, that may resolve to private addresses. `dnsid local run` sets it.       |
| `DNSID_LOG_POLICY_URL`                                            | DNSid's managed catalog                           | HTTPS URL of an operator policy: which transparency logs to trust.                                                   |
| `DNSID_LOG_POLICY_FILE`                                           | none                                              | The same policy from a file. Set one of the two, not both.                                                           |
| `DNSID_LOG_CHECKPOINT_MAX_AGE`                                    | from the policy                                   | Seconds a log checkpoint may be old. Needs an operator policy.                                                       |
| `DNSID_DNSSEC_MODE`                                               | `auto`                                            | Only `auto` works today.                                                                                             |
| `DNSID_AWS_KMS_KEY_ID`                                            | none                                              | Sign with this AWS KMS key instead of `private.jwk`.                                                                 |
| `DNSID_AWS_KMS_ALGORITHM`                                         | `ED25519_SHA_512`                                 | Or `ECDSA_SHA_256`.                                                                                                  |
| `DNSID_AWS_KMS_RETAINED_KEY_IDS`, `DNSID_AWS_KMS_PENDING_KEY_IDS` | none                                              | Comma-separated, for key rotation. Retained keys still verify old signatures. Pending keys are not yet active.       |
| `DNSID_PROVISION`                                                 | none (off)                                        | `sandbox` or `live`: give each subagent its own identity (section 4).                                                |
| `DNSID_API_KEY`                                                   | none                                              | The organization API key the `dnsid` CLI registers subagent identities with. Needed only with `DNSID_PROVISION`.     |
| `DNSID_PROVISION_STATE`                                           | `$CLAUDE_PLUGIN_DATA/subagents`                   | Where subagent identities are kept: one 0700 directory per session and subagent.                                     |
| `DNSID_BIN`                                                       | `dnsid`                                           | The `dnsid` CLI that registers and revokes subagent identities.                                                      |

## Layout

```
hooks/hooks.json     PreToolUse → src/verify/hook.ts, SessionStart → src/online/hook.ts;
                     Bash PreToolUse, SubagentStart, SubagentStop, SessionEnd → src/provision/hook.ts
.mcp.json            dnsid → src/mcp.ts, the verify and fetch tools
skills/dnsid/        what a `DNSid:` message means, for the model
src/verify/          hook.ts, verify-hook.ts, verify-tool.ts; host extraction, the SDK verifier, verdicts, the cache
src/sign/            fetch-tool.ts, the signed fetch
src/online/          hook.ts, online-hook.ts, the agent JWT, the issuance file
src/shared/          identity and key selection, used by sign and online
src/provision/       hook.ts, provision.ts, state.ts, register.ts; one identity per subagent through the dnsid CLI
tests/               mirrors src/; needs no model and no network
examples/minimal/    alice.ts, the guide's agent; bob.ts, the peer it calls
examples/demo/       a chat with Alice; each protocol step is a card, Bob's side included
```

## License

Apache-2.0

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md). Report security issues as
[[the security policy](https://github.com/dnsid-ai/agent-sdk-plugin/security/policy)](https://github.com/dnsid-ai/agent-sdk-plugin/security/policy)
says.
