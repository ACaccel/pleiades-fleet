# Discord test fixtures

Minimal structural builders for the Discord types that handler and plugin tests touch. A
builder returns a plain object shaped to the minimum the code under test reads; there are no
third-party mock libraries. Each builder's options and behaviour are documented in the JSDoc
of its file and of its input interface.

## Files in this directory

| File                     | Provides                                                                                                                                                                                                                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `guild-builder.ts`       | `buildGuild` and `buildGuildRoles`, whose `create` and `delete` mocks drive role-creation failure branches.                                                                                                                                                                                                             |
| `member-builder.ts`      | `buildGuildMember`, `buildMemberRoles` (`roles.add` and `roles.remove` spies) and `batchAwareMemberFetch`.                                                                                                                                                                                                              |
| `channel-builder.ts`     | `buildTextChannel` (permission and visibility checks) and `buildSendableChannel` (post a message, delete it later).                                                                                                                                                                                                     |
| `interaction-builder.ts` | One builder per interaction kind: chat input, button, autocomplete, modal submit, string select and user context menu. All record replies in a sink (`newInteractionSink`).                                                                                                                                             |
| `message-builder.ts`     | `buildMessage`, a guild `Message` with ids, a human author and no attachments.                                                                                                                                                                                                                                          |
| `client-builder.ts`      | `buildInertClient` (pre-login `Client`) and `buildFakeClient` (only the slice the code reads).                                                                                                                                                                                                                          |
| `bot-fake.ts`            | `buildFakeBot`, `guildScopedRepos` and `echoTranslatorWithParams`: a `BaseBot` stand-in for handler tests.                                                                                                                                                                                                              |
| `v2-card.ts`             | Readers for Components V2 messages: `cardText`, `cardButtonIds`, `cardAccent`, `textBesideButton`, `texts` and `ofType` take a component array; `v2Text`, `v2Buttons`, `v2Accent` and `v2Galleries` take a whole payload; `topLevel` flattens a payload and `expectV2Payload` asserts it stays inside Discord's limits. |

The interaction sink records `defers`, `replies`, `editReplies`, `updates`, `followUps`,
`responses`, `modals` and `deletes`, each with the `flags` it was sent with, so a test can
assert that a reply stayed ephemeral.

## Sibling fixtures in `test/fixtures/`

Not Discord types, so they sit one level up.

| File                      | Provides                                                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `runtime.ts`              | `echoTranslator`, `silentLogger`, `spyLogger` and `buildPluginContext` (one object for every plugin lifecycle context). |
| `handler-barrel-stubs.ts` | Stubs for the four handler barrels (`@cmd`, `@button`, `@modal`, `@select-menu`) for tests that boot a real `BaseBot`.  |
| `guild-registry.ts`       | `buildGuildRegistry({ repos, channels, guildIds })`.                                                                    |
| `guild-events-context.ts` | The guild-events plugin's container-backed lifecycle context.                                                           |
| `guild-settings-repo.ts`  | In-memory guild settings repository with the revision compare-and-swap and audit of the real one.                       |
| `moderation-vote-repo.ts` | In-memory `ModerationVoteRepo` mirroring the conditional state changes of the real one.                                 |
| `announcement.ts`         | In-memory `AnnouncementRepo` and a minimal guild for `/announce` tests.                                                 |
| `temp-role-repo.ts`       | `buildTempRoleRepos(overrides)`: `repos.tempRole` spies that succeed by default.                                        |
| `settings-panel.ts`       | Context, modal submissions and a component flattener for the `/settings` panel.                                         |
| `ops-digest.ts`           | Digest data (three bots, varied guilds) for render and attention tests.                                                 |
| `social-feed/`            | `fake-platform.ts`, a `FeedPlatform` that reads no network, and Bahamut HTML snippets.                                  |
| `earthquake/`, `ehentai/` | Sample CWA earthquake report JSON and E-Hentai gallery pages.                                                           |

`test/helpers/` holds `fake-job.ts` (`buildFakeJob()`) and `fake-node-schedule.ts` (a `node-schedule` mock that records each scheduled job), among other suite helpers.

## Conventions

- One file per Discord type.
- Tests import builders, not bare object literals, when a shape is used in three or more places.
- A builder that needs call recording returns the `vi.fn()` mocks beside the built value (`{ guild, roles }`, `{ channel, send }`), so the test can both assert on and reprogram them.
- Builders cast to the public discord.js type at the end (`as unknown as X`); keep these casts out of test files so a shape change touches one file per type.

## Test rules

- Tests cannot reach the network: `test/support/network-guard.ts` refuses every non-loopback connection.
- A stray `.only` fails the run (`allowOnly: false` in `vitest.projects.ts`).

See `test/unit/core/plugin/router-dispatch.test.ts` for a test that exercises the full router chain through these fixtures.
