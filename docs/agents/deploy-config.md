# Apply configuration to the deployed bots

A push to `main` deploys code after green CI, but each instance's `config.json` and
environment file live on the host and are never deployed from Git. Use this after a
change that adds or renames a command, or changes a field the live deployment relies
on. Host paths and the restart and registration steps are in
[operations](../operations.md#configuration) and its
[reference deployment](../operations.md#where-things-live).

1. **Confirm the release.** After CI passes, check that `/opt/pleiades/current`
   points at a release whose `releases/<id>.json` `commit` is your commit, and that
   the `pleiades@<bot>.service` units restarted after it.
2. **Edit the instance config** with `sudo` (the files are root-owned). Never copy
   secrets into Git or into the example files.
3. **Restart** the affected instances and read
   `journalctl -u pleiades@<bot>.service` for startup errors.
4. **Register commands** as in
   [registering slash commands](../operations.md#registering-slash-commands).
5. **Verify** in Discord that the command appears and that the bot's startup notice in
   the debug channel is healthy.
6. If the procedure itself changed, update [operations](../operations.md) in both
   languages.
