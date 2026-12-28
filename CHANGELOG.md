## [Unreleased]

### Features

- Give each subagent its own DNSid identity while it runs, revoked when it
  stops. Opt-in with `DNSID_PROVISION=sandbox` or `live`.

## [0.0.3] - 2026-12-16

### Maintenance

- Update the plugin and demo to DNSid SDK 0.41.0.

## [0.0.2] - 2026-11-02

### Fixes

- Update DNSid SDK dependencies to 0.34.0.
- Allow bring-online issuance before the agent's identity is published in DNS,
  and defer signed-fetch identity initialization until the tool is called.
- Update the MCP server dependency to address three high-severity advisories.

### Maintenance

- Add shared security scanning and enable scanning of GitHub Actions workflows.

## [0.0.1] - 2026-10-01

### Features

- First alpha: the verify hook, the signed `fetch` and `verify` tools, and
  bring-online at session start, on DNSid Local.
