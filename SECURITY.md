English | [繁體中文](docs/zh-TW/SECURITY.md)

# Security policy

## Supported versions

Only the latest commit on `main` receives security fixes. Deployments should track
`main`; tagged releases are not patched separately.

## Reporting a vulnerability

Report privately through GitHub
[private vulnerability reporting](https://github.com/ACaccel/pleiades-fleet/security/advisories/new).
Include the affected bot or path, how to reproduce it and the impact you expect.
Do not open a public issue, pull request or discussion about it.

## Scope

- The bots in `src/` and their slash commands, components and event handling.
- The loopback HTTP endpoints: konata's notification relay and Nijika and Tomori's
  earthquake early-warning API.
- The repository's scripts and operator tools under `scripts/`, `bin/` and `tools/`,
  including the release build and the host migration tool.

## Out of scope

- Discord itself, its clients and its API behaviour.
- Third-party sites and services the bots read, such as social media proxies, MEE6,
  LLM providers and the Central Weather Administration.
- Findings that require an already compromised host, deployment account or Discord
  bot token.

## Response

You can expect an acknowledgement within 7 days. Confirmed issues get a fix or a
mitigation plan within 30 days, and the advisory is published after the fix is on
`main`.
