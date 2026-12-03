# Playbook: retire a command, feature or legacy path

Use when removing a command, a config field, a stored preference, or a compatibility
path kept for older records or messages.

1. **Find every surface.** Grep the command ID, config key and custom-ID prefix in
   `src/`, `test/`, the locale catalogs, every `config.example.json` and the docs.
2. **Commands.** Remove the handler and its catalog keys, run `npm run handlers:gen`,
   and drop the ID from the examples. `npm run register` refuses unknown names, so
   the upgrade notes must tell operators to remove it from `commands` and re-register.
3. **Config fields.** Remove the field from the schema. Strict schemas then reject
   it, so state the removal in the upgrade notes.
4. **Stored data.** Prefer read-time tolerance: ignore the old field on read and drop
   it at the next save, without a schema version bump. Never delete data at startup;
   ship a dry-run-first tool under `tools/` if cleanup is required.
5. **Legacy messages and records.** Before removing a conversion path (for example
   legacy embeds converting to Components V2, records without `ballot_mode`), confirm
   no live item can still need it: check retention (TTL) and the longest lifetime of
   the affected items. Keep custom-ID prefixes of retired panels answering privately
   that the panel is stale until such messages can no longer be pressed.
6. **Docs.** Remove the feature from human guides (both languages), its rows in
   [`docs/configuration.md`](../configuration.md), and record the
   operator action and rollback impact for the release's upgrade notes (see
   [release](release.md)) and mark the commit with a `BREAKING CHANGE:` footer.
7. Run `npm run verify`; after deploying, follow [deploy-config](deploy-config.md).
