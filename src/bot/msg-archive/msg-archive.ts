import type { Client } from 'discord.js';

import { BaseBot } from '@bot';
import type { Env } from '../../core/config';
import type { BotConfig } from '../config-schema';
import type { ClientEventBridgeSuppression } from '../client-event-bridge';
import { TOKENS } from '../tokens';
import { archiveControlFactory } from '../../application/archive/control';
import { buildArchiveRepos } from '../../persistence/repositories/archive-repos';
import { createMessageBackupPlugin } from '@plugins';

/** `msg-archive`'s `config.json`, validated against its schema at startup. */
type MsgArchiveConfig = BotConfig<'msg-archive'>;

const MINUTE_MS = 60 * 1000;

/**
 * MsgArchive composition root. The periodic-backup lifecycle (channel
 * collection, resumable pagination, live capture and full-backup jobs) lives in {@link createMessageBackupPlugin}. This class
 * registers that plugin, binds the archive control factory and accepts the
 * archive administration command.
 * GuildCreate onboarding remains suppressed through the
 * `eventBridgeSuppression` hook.
 */
export class MsgArchive extends BaseBot<MsgArchiveConfig> {
  public constructor(client: Client, env: Env, config: MsgArchiveConfig) {
    super(client, env, {
      ...config,
      commands: ['archive'],
    });
    const intervalMinutes = this.config.backup_interval_minutes;
    // Archive control is meaningful only where archive ownership lives.
    this.container.registerSingleton(TOKENS.ArchiveControlFactory, () =>
      archiveControlFactory(buildArchiveRepos),
    );
    this.use(
      createMessageBackupPlugin({
        backupServers: this.config.backup_server,
        backupLogEnabled: this.config.backup_log_enabled ?? false,
        adminIds: this.config.admin ?? [],
        policy: this.config.archive_policy,
        runtime: this.config.archive_runtime,
        ...(intervalMinutes !== undefined ? { backupIntervalMs: intervalMinutes * MINUTE_MS } : {}),
      }),
    );
  }

  protected override archiveOwner(): 'msg-archive' {
    return 'msg-archive';
  }

  protected override eventBridgeSuppression(): ClientEventBridgeSuppression {
    return { guildCreate: true };
  }
}
