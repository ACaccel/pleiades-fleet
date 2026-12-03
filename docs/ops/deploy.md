English | [繁體中文](deploy.zh-TW.md)

# Deployment

LCM, the self-hosted control plane, builds the bots into one read-only release and
runs one `<service>@<instance>` systemd unit per bot from it. LCM deploys a `main`
commit after its CI run passes. The repository holds no other deployment tooling.

## Build

```bash
npm run build:release   # Node 24 and npm on PATH, network access; no Conda, no tests
```

[`scripts/build-release.mjs`](../../scripts/build-release.mjs) writes `.release/`:

| Path                             | Content                                                                      |
| -------------------------------- | ---------------------------------------------------------------------------- |
| `bin/start.cjs`                  | The [launcher](#launcher)                                                    |
| `src/`, `assets/`                | Sources and static files, without `.env`, `config.json` or symlinks          |
| `package*.json`, `tsconfig.json` | Dependency lock and path aliases                                             |
| `node_modules/`                  | Production dependencies, including `ts-node`, `typescript`, `tsconfig-paths` |
| `fonts/`                         | `NotoSansCJKtc-VF.ttf` and `NotoColorEmoji.ttf`                              |

Fonts come from `$LCM_INPUTS_DIR/fonts` when set, otherwise from the local font
prefix. The build ends by loading every bot with `start.cjs --check` from another
directory, which proves the tree is self-contained. CI's `release` job runs the
same build.

## Launcher

`node bin/start.cjs [--check] [<bot>]` starts `src/bot/<bot>/index.ts` through
`ts-node` without type checking. The bot is the argument or `PLEIADES_BOT`; a name
without a `src/bot/<bot>/index.ts` exits with code 2. The launcher and the release
build read the bot list from those directories ([`bin/bots.cjs`](../../bin/bots.cjs)). It defaults `NODE_ENV` to `production` and
`PLEIADES_FONT_DIR` to `<release>/fonts`. `--check` loads the code, fonts and
config, prints `ok <bot>` and exits without connecting to Discord.

## Instance settings

All instances share the release; each has its own environment file and `config.json`.

| Setting                                     | Instance value                                                      |
| ------------------------------------------- | ------------------------------------------------------------------- |
| `TOKEN`, `CLIENT_ID`, `MONGO_URI`, API keys | Environment file; no `.env` is needed                               |
| `PLEIADES_BOT`                              | The bot, unless passed as the first argument                        |
| `PLEIADES_CONFIG_FILE`                      | Absolute path of that bot's `config.json`                           |
| `PLEIADES_DATA_DIR`, `LOG_DIR`              | Absolute paths in the writable state directory; both must be set    |
| `NOTIFY_API_PORT`, `EARTHQUAKE_ALERT_PORT`  | The port LCM grants the instance; the bots ignore `PORT` and `HOST` |

| Bot                | Per-bot keys                                                | Port (127.0.0.1)        |
| ------------------ | ----------------------------------------------------------- | ----------------------- |
| `konata`           | `TOKEN`, `CLIENT_ID`, `XAI_API_KEY`, `NOTIFY_API_KEY`       | `NOTIFY_API_PORT`       |
| `nijika`, `tomori` | `TOKEN`, `CLIENT_ID`, `EARTHQUAKE_ALERT_KEY`, `CWA_API_KEY` | `EARTHQUAKE_ALERT_PORT` |
| `nijika` only      | `MONGO_INSPECT_URI` (once `/db` is enabled)                 |                         |
| `msg-archive`      | `TOKEN`, `CLIENT_ID`                                        | none                    |

`MONGO_URI` and the optional logging and wait settings can live in one shared
environment file. Each database-backed bot waits for MongoDB before logging in and
exits 1 on timeout, so `Restart=on-failure` covers a database that stays down. A
blank `LOG_DIR` sends logs to the journal; fatal startup errors always reach stderr.

## LCM document

```yaml
spec:
  type: service
  adapter: managed
  config:
    source:
      {
        url: https://github.com/ACaccel/pleiades-fleet.git,
        branch: main,
        build: npm run build:release,
        timeout: 20m,
      }
    artifact: .release/
    runtime: node24
    start: bin/start.cjs
    startArgs: [konata] # one per instance; PLEIADES_BOT is equivalent
```

The host grants the build an input `fonts` holding the two font files
(`lcm host allow ... --input fonts=<directory>`).

## Operation

- **Updates and rollback.** LCM rebuilds from `main` and keeps earlier releases. A
  rollback restores code and dependencies, not configuration, database writes or
  Discord messages; check [upgrade notes](../upgrading.md) before rolling back.
- **New commands.** A command reaches Discord only after it is in the instance's
  `config.json`, the instance restarts, and `npm run register -- -t <bot>` runs from a
  checkout with the same `commands` and `CLIENT_ID`.
- **Restart and logs.** `systemctl restart <service>@<instance>` and
  `journalctl -u <service>@<instance>`. Configuration changes need a restart.
- **Database.** LCM takes the MongoDB backups; see the [runbook](runbook.md).
- **msg-archive.** A full backup interrupted by a deployment resumes on its own.
  Its storage budget also counts state directories outside the release only when
  they are listed in `archive_runtime.storage.additional_roots`.
