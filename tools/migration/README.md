English | [繁體中文](../../docs/zh-TW/tools/migration/README.md)

# Migrate databases and local files

Git clone supplies the application code. This tool moves **all application MongoDB
databases** and **gitignored files** such as `.env`, `config.json`, `logs/`, `data/`
and tool backups. At any depth it skips `.git`, `.plan`, `.conda`, `.runtime`,
`.conda-fonts`, `.fonts`, `.release`, `.deploy`, `node_modules`, `dist` and `coverage`. It also skips the
root `deployment.json` and this tool's own settings, state and backups
(`tools/migration/config*.json`, `.state`, `runs`, `dump`, `tmp`, `temp`, `.local`,
`backups`, `*.tar.gz`, `*.archive.gz`, `*.local.*`). MongoDB `admin`, `config` and
`local` internals are excluded; the shared application user is recreated.

## Terms

| Term                 | Meaning                                                                                                                                                                                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backup               | One directory with the database dump, the ignored files, checksums, `runtime.conf` (recorded application and database versions) and a small recovery tool (`tool/`).                                                                                 |
| Combined layout      | Legacy. One Conda environment, `<checkout>/.conda` or one outside the checkout, provides both Node.js and the MongoDB tools.                                                                                                                         |
| Split layout         | The application runs on an official Node.js prefix, `<checkout>/.runtime/<versioned-runtime>` (it holds `bin/node` and `.pleiades-runtime.json`; `npm run setup` builds it). The MongoDB tools live in a separate Conda prefix outside the checkout. |
| Recovery environment | The temporary combined-layout Conda environment (named `dc` below) that `bootstrap.sh` builds on a bare target host.                                                                                                                                 |

## Configuration

Copy `config.example.json` to `config.json` beside this README. The combined layout needs
no config while its environment is active. The split layout needs it, and restore and
verify must then pass `--config /absolute/target-config.json`.

| Field                 | Meaning                                                                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `environment`         | Application prefix: an official Node.js prefix such as `.runtime/node-v24.22.1-linux-x64`, or a combined Conda environment. Defaults to `PLEIADES_NODE_PREFIX`, then `CONDA_PREFIX`. |
| `databaseEnvironment` | Conda prefix containing `mongod`, `mongodump`, `mongorestore` and `mongosh`. Defaults to `environment`, which only a combined layout can satisfy.                                    |
| `mongoEnv`            | Bot `.env` file that provides `MONGO_URI`, relative to the checkout. Defaults to `src/bot/tomori/.env`. No password belongs in this config.                                          |
| `backupDir`           | Parent directory of the automatically named backups, outside the checkout. Defaults to `pleiades-backups` beside the checkout.                                                       |

- Paths are literal: use absolute paths for both environments and `backupDir`, not `~`.
- The checkout, `backupDir` and the two environments must not overlap, except that the application prefix may be `<checkout>/.conda` or sit under `<checkout>/.runtime`.
- Binaries must exist in their configured prefix; there is no system or `PATH` fallback.
- Each `mongosh` call runs under a temporary profile with telemetry off, so it never reads or writes `~/.mongodb`.
- Versions and application database names are discovered during export.

## 1. Export on the source

Run inside the current checkout. Preview the database names and included files:

```bash
bash tools/migration/migration.sh inspect
```

Stop bots, backup jobs and automatic restarts. Keep MongoDB running, then:

```bash
bash tools/migration/migration.sh export --writers-stopped
```

This creates a new directory under `backupDir` and prints its path and the source Git
commit. It never stops processes for you: keep every database and file writer stopped
until cutover. Tracked changes and untracked, non-ignored files are not backed up;
publish the desired application revision through Git separately.

Copy the printed directory over SSH (replace the path, account and port):

```bash
scp -P SSH_PORT -r /absolute/printed-backup-directory USER@HOST:~/pleiades-backup
```

Use a destination that does not exist yet. The backup contains secrets; keep it private.
A partial export has no valid manifest and cannot be restored.

## 2. Prepare the target and clone

The target needs Linux/glibc, Bash, coreutils, tar, and curl or wget (or a locally copied
installer). It needs no Conda, Node, MongoDB, npm or Git beforehand. Bootstrap installs
them, plus the native build dependencies, without sudo:

```bash
bash ~/pleiades-backup/tool/bootstrap.sh --env dc \
  --runtime ~/pleiades-backup/runtime.conf --apply
source ~/miniforge3/etc/profile.d/conda.sh
conda activate dc
git clone https://github.com/ACaccel/pleiades-fleet.git ~/pleiades-fleet
cd ~/pleiades-fleet
git checkout <source commit printed by export>
```

- Omit `--apply` to preview. Use `--prefix /absolute/conda` if Conda belongs elsewhere, and activate that installation afterwards.
- The Miniforge release is pinned in `bootstrap-runtime.conf`; its installer and SHA256 come from that fixed [official release](https://github.com/conda-forge/miniforge/releases).
- Database, Node, npm and mongosh versions come from the backup's `runtime.conf`; no manual version list is needed.
- Conda installs MongoDB, the database tools, Python, fonts and the native dependencies.
- Node.js comes from the matching `nodejs.org` HTTPS release and is checked against its `SHASUMS256.txt` before extraction. It lives under `<environment>/.node-runtime`, and `bin/node`, `bin/npm` and `bin/npx` link to it, so a security release does not wait for conda-forge.
- Rerunning bootstrap on an environment it created can update that environment's packages. An environment that holds Conda-managed or manually installed Node.js is rejected before any Conda change: pick a fresh name and keep the old environment for rollback.
- Always restore with the `tool/` directory inside the backup, on the source commit that backup records. Never mix a backup's `runtime.conf` with a bootstrap from another commit.

## 3. Restore and run

Inside the clean clone, with `dc` active:

```bash
bash ~/pleiades-backup/tool/migration.sh restore ~/pleiades-backup
```

One command does all of this:

1. Installs the locked application dependencies (`npm ci`).
2. Restores the ignored files.
3. Creates a dedicated local MongoDB, by default `mongodb-<checkout-name>` beside the checkout (`--mongo-dir PATH` overrides). Auth stays enabled, bound to localhost; application credentials and `.env` contents are preserved.
4. Restores every application database, then verifies counts, views, indexes and file checksums.

Existing runtime files and MongoDB data or configuration are never overwritten. A pre-created MongoDB directory is accepted only when it holds exactly the configured database runtime (`<mongo-dir>/.conda`) and nothing else. The source MongoDB port must be free.

MongoDB keeps running; bots are not started. Update webhook or API routing if used. Slash commands need no registration. The tool installs no systemd services.

- To run bots temporarily from the recovery environment, set `PLEIADES_NODE_PREFIX` to the Node.js prefix bootstrap installed (`$CONDA_PREFIX/.node-runtime/node-v<version>-linux-<arch>`), set `PLEIADES_FONT_DIR="$CONDA_PREFIX/fonts"`, and check the checkout's pinned Node and npm versions.
- For a persistent deployment, move to the split layout below and follow [operations](../../docs/operations.md#deployment).

To recheck before starting bots:

```bash
bash ~/pleiades-backup/tool/migration.sh verify ~/pleiades-backup
```

## Moving to the split layout

Export reads a split source directly with the example config. `runtime.conf` records the application and database versions separately; runtime binaries and machine-specific systemd deployment state are not copied. Bootstrap builds only a combined recovery environment, so a split source is recovered with steps 1 to 3 above (bootstrap from the backup's version inventory, clone the source commit, restore, verify) and then moved to the split layout. The isolated MongoDB drill covers export and restore of both layouts.

1. Unset `PLEIADES_NODE_PREFIX`, then run `npm run setup`. It builds the checkout's `.runtime/<versioned-runtime>` Node.js prefix, installs the fonts into `.fonts/` and installs the locked dependencies. Keep the recovery environment for rollback.
2. Run `bash scripts/setup-mongo.sh /absolute/mongodb-pleiades/.conda` to build the independent database runtime. Confirm its versions match `runtime.conf`; do not combine this step with a database upgrade.
3. Point the local migration config at the new application and database prefixes. Keep the restored data path, MongoDB configuration and credentials.
4. Register the services in [LCM](https://github.com/ACaccel/LCM), the separate deployment project ([operations](../../docs/operations.md#deployment)), stop the recovery server cleanly and cut over once. Never run two servers on the same `dbPath`. Check readiness before enabling bots.

Alternatively, prepare both runtimes at the exported versions before restoring, set `environment` and `databaseEnvironment` in an external target config, and pass it to restore and verify. The database parent directory may already hold `.conda` only; any `data`, logs or configuration make restore fail closed.

## Failure and rollback

A failed restore stops only the MongoDB it started and keeps the partial files. Retry with a fresh clone and MongoDB directory; do not delete data to get past a conflict. A killed process may leave a lock under `.git/pleiades-migration/`: remove it only after confirming its processes have exited. Keep the source until the target works. Rolling back after the target has taken writes requires reconciling those writes first; never run both hosts with the same bot tokens.

Supported: standalone local MongoDB with one shared `admin`-authenticated application credential. Replica sets, sharding, other administrative users and version upgrades are out of scope. Database verification compares counts and metadata, not each document's content, so every writer must be fully stopped.

## Tests

`npm run test:tools -- tools/migration` runs the unit tests. The isolated MongoDB drill (`mongo.integration.test.ts`) exports and restores both layouts against a throwaway `mongod`. It is skipped unless `MIGRATION_TEST_BIN_DIR` names a directory containing `mongod`, `mongodump` and `mongorestore`, with `mongosh` on `PATH`. The `Migration drill` workflow (`.github/workflows/migration-drill.yml`) provisions them with `scripts/setup-mongo.sh` and fails if the drill is skipped. It runs when a file the drill depends on changes (the path list is in the workflow), weekly and on manual dispatch; it is not a required check. To run it locally:

```bash
CONDA_EXE="$(command -v conda)" bash scripts/setup-mongo.sh /tmp/pleiades-mongo
MIGRATION_TEST_BIN_DIR=/tmp/pleiades-mongo/bin PATH="$PATH:/tmp/pleiades-mongo/bin" \
  npm run test:tools -- tools/migration/mongo.integration.test.ts
```

Tests never use the production database or bot credentials. One-off data migrations are in [one-off](one-off/README.md).
