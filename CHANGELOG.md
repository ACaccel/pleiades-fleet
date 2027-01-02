# Changelog

Notable changes for people who use, operate or contribute to Pleiades, in the
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format. The version lives in
`package.json`; there are no Git tags. "Operator actions" lists what a deployment must
do when it takes the release; the commits carry the same steps in `BREAKING CHANGE:`
footers.

## [Unreleased]

### Added

- Previews of X posts marked as sensitive are hidden behind a spoiler outside
  age-restricted channels. This needs `twitterApiBaseUrls`, which reports the mark;
  other platforms' previews are unchanged.
- Bots with link previews log each embed proxy's results hourly, and Konata's digest
  reads them: the daily card names proxies that barely work and marks a bot failed when
  a platform has none left, and the weekly card adds a table of every proxy's video,
  usable and unanswered share and average answer time.
- An Instagram reel whose preview was posted without its video is probed again after 2,
  5 and 15 minutes, and the preview becomes playable once a proxy has the video.

### Changed

- The example configs list four Instagram proxies: `toinstagram.com` and
  `eeinstagram.com` join, and `kkinstagram.com`, which takes 3 to 8 s to answer, leaves.
  They drop the Bilibili proxy `bembedfix.vercel.app`, which no longer renders a video.
- X, Facebook, Threads and Bahamut cards show at most 200 characters or 6 lines of post
  text (X showed up to 1500 characters, the others 350) and a quoted X post at most 100
  characters or 3 lines; runs of blank lines collapse to one. This also applies to X
  feed posts.
- Konata exits at startup when `ai.models` names a provider (in `default` or
  `allowed`) whose API key is unset.
- Gopher's `llm_auto_reply.endpoint` has no default and is required while `enabled`
  is true.
- A `LOG_DIR` that is whitespace only or has surrounding whitespace stops startup.
- Setup installs the Git hooks. gitleaks 8.19+ is required: the hooks scan commits and
  pushes and refuse them without it, and `commit-msg` rejects AI attribution trailers.
- Each bot directory ships a `.env.example` to copy.
- Operator documentation lives in one [operations](docs/operations.md) guide, the
  README quick start goes from a clean checkout to a running bot, and
  [CONTRIBUTING](CONTRIBUTING.md) holds contributor setup, checks and policies.
- `npm run docs:check` also checks `docs/` and `bin/` paths, the exact language
  switcher of bilingual docs, and that agent docs are English only.

- A giveaway whose draw keeps failing is dropped a day after its end time instead of
  being retried forever.
- `identity_sync.fallbackAvatarPath` has no default: fallback mode leaves the avatar
  alone unless the operator names an image.
- Link previews ask all of a source's embed proxies at once and still take the first in
  list order, so a slow or dead proxy no longer delays the ones after it and a longer
  list costs no time. A proxy that fails three times in a row (timeout, 5xx, dropped
  connection) is left out for 10 minutes; a warning names it and an info line reports
  its return. The example configs add a third Threads proxy and an independent X video
  proxy, replace the Instagram proxy that hangs on reels, and use a 6 s probe timeout.

### Removed

- The bundled `assets/gopher.png` and the `assets/` directory of a release.
- The `CLAUDE.md` pointer files; coding agents read `AGENTS.md`.

### Fixed

- A feed account whose upstream fails logs one warning once the outage has lasted 30
  minutes, and one recovery line after that; shorter outages log nothing. It used to
  warn on the first failure and again whenever the error changed (404, then 500), which
  filled the log and the daily digest's warning count.
- Requests to hosts slower than 250 ms to connect (Facebook and Threads video CDNs on
  another continent) no longer time out at once on a host without an IPv6 route, so
  their preview videos are attached again.
- A link whose embed proxies time out, answer 5xx or drop the connection is probed once
  more instead of being left without a preview, and a Threads share link is resolved
  twice before it is given up. A link that still ends without a preview logs the reason
  at info with its message ID: each proxy's answer, or why the share link did not resolve.
- A giveaway draw that Discord cannot serve is retried every 5 minutes instead of
  removing the giveaway; only a deleted channel or giveaway message removes it.
- A moderation vote whose guild or channel Discord cannot return stays open and is
  retried every minute, for up to 24 hours after its deadline, instead of being
  cancelled.

### Operator actions

- Before deploying konata, set the API key of every provider its `ai.models` names, or
  remove that provider.
- If gopher's `llm_auto_reply` is enabled, set `endpoint` in its `config.json`.
- Remove surrounding whitespace from `LOG_DIR` in every environment file.
- Contributors install gitleaks 8.19 or later on `PATH`.

## [1.4.0] - 2026-12-24

### Added

- Konata posts a daily operator digest, plus a weekly card, with each bot's health,
  errors and traffic.
- Nijika, Tomori and Konata record per-guild feature usage: interactions, automatic
  replies, previews, gallery readers, feed and earthquake posts, AI chat replies,
  relayed notifications and member messages.
- A one-off tool imports command usage history from the interaction logs.
- `/thread ban` takes an optional `duration` (1m to 365d), after which the ban ends.
- Durations accept compound values such as `1h30m` in thread bans, giveaways and
  activities.
- A notification relay route can list the callers whose keys it accepts, so each
  caller has its own key.
- A relayed notification can answer an earlier one with `replyTo` and is posted as a
  reply to it.

### Changed

- Thread ban and vote ban lengths are set to the second; `/thread voteban` takes
  `duration` instead of `hours`, and so does the guild's vote ban length.
- The notification relay request is caller-neutral: a `tone`, labelled `fields` and
  optional `stages` replace `status`, `level` and `summary`.
- LLM chat answers and link previews are deleted with the message they answer, also
  after a restart.
- Status marks are line-icon application emoji instead of coloured circles.
- File logs are kept for 90 days by default instead of 60.
- A repeating upstream failure is logged once when it starts and once when it
  recovers, and error lines name the failing component.
- Dependabot opens pull requests for security updates only.

### Removed

- The shared `attachment_cache` directory. A host upgrading from a release that still
  used it loses cached copies of deleted messages younger than 24 hours.

### Fixed

- Events that arrive during startup wait until handlers can serve them, so messages
  sent during a restart are no longer skipped.
- Bots sharing a guild no longer race on one attachment cache: it is kept per bot.
- Earthquake report cards upload the CWA map instead of linking an image Discord
  cannot load.
- Link previews stay suppressed when Discord's late unfurl re-shows the original
  embed.
- Gallery reader titles show as a small heading, with brackets but no backslashes.
- Thread moderation no longer logs a failure when a bot reply's original was deleted.
- Bots no longer query LLM providers that have no API key.
- Archive gap details leave out categories and the Server Hub.

### Operator actions

- Set `usage.hubGuildId` in the nijika, tomori and konata `config.json`, and
  `ops_digest` (`guildId`, `channelId`) in konata's, to enable the digest.
- Run `tools/migration/one-off/usage-backfill.ts --bot <name> --apply` once each for
  nijika, tomori and konata to import usage history.
- Run `npm run register` for Tomori and Nijika: `/thread ban` gains `duration` and
  `/thread voteban` replaces `hours` with `duration`.
- Guild settings move to schema version 13, upgraded on read. An earlier build refuses
  these records, so a rollback needs the settings restored from a backup taken before
  the upgrade.
- Notification relay callers send `tone` and `fields` instead of `status`, `level` and
  `summary`.
