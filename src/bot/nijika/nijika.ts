import type { Client } from 'discord.js';

import type { Env } from '../../core/config';
import type { BotConfig } from '../config-schema';
import { createDbInspectPlugin } from '@plugins';
import { CommunityBot, type EarthquakeSettings } from '../community-bot';

/** `nijika`'s `config.json`, validated against its schema at startup. */
type NijikaConfig = BotConfig<'nijika'>;

/** Nijika: the shared community composition plus read-only `/db` inspection. */
export class Nijika extends CommunityBot<NijikaConfig> {
  /**
   * @param earthquake - Early-warning port and key plus the CWA key from the
   *   validated env (see {@link CommunityBot}).
   * @param mongoInspectUri - Read-only account for `/db`
   *   (`Env.MONGO_INSPECT_URI`); required when `config.commands` lists `db`.
   */
  public constructor(
    client: Client,
    env: Env,
    config: NijikaConfig,
    earthquake: EarthquakeSettings,
    mongoInspectUri: string | undefined,
  ) {
    super(client, env, config, { name: 'nijika', earthquake });
    if ((this.config.commands ?? []).includes('db')) {
      if (mongoInspectUri === undefined) {
        throw new Error('config.commands lists db, which requires MONGO_INSPECT_URI');
      }
      // Read-only `/db` inspection on its own verified read-only account.
      this.use(createDbInspectPlugin({ uri: mongoInspectUri }));
    }
  }

  protected override supportsDbInspect(): boolean {
    return true;
  }
}
