# Playbook: apply configuration to the deployed bots

A push to `main` deploys code automatically after green CI, but each instance's
`config.json` and environment file live on the host and are never deployed from Git.
Use this after a change that adds or renames a command, or changes a field the live
deployment relies on. The owner has authorized editing the deployed `config.json`
files and running registration without asking first.

1. **Confirm the release.** After CI passes, check that `/opt/pleiades/current`
   points at a release whose `releases/<id>.json` `commit` is your commit, and that
   the `pleiades@<bot>.service` units restarted after it.
2. **Edit the instance config.** Mirror the change into
   `/etc/pleiades/<bot>/config.json` (root-owned; use `sudo`). Never copy secrets
   into Git or into the example files. Environment keys go in
   `/etc/pleiades/<bot>.env` or the shared `/etc/pleiades/env`.
3. **Restart** the affected instances: `sudo systemctl restart pleiades@<bot>.service`,
   then read `journalctl -u pleiades@<bot>.service` for startup errors.
4. **Register commands** from a checkout whose `src/bot/<bot>/config.json` lists the
   same `commands` and whose `.env` has the same `CLIENT_ID`:
   `npm run register -- -t <bot>` (or `npm run register` for every bot).
5. **Verify** in Discord that the command appears (global changes can take up to an
   hour) and that the bot's startup notice in the debug channel is healthy.
6. If the procedure itself changed, update [deployment](../ops/deploy.md) and
   [runbook](../ops/runbook.md) in both languages.
