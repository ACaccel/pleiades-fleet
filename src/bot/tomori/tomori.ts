import type { Client } from 'discord.js';

import type { Env } from '../../core/config';
import type { BotConfig } from '../config-schema';
import { CommunityBot, type EarthquakeSettings } from '../community-bot';

/** `tomori`'s `config.json`, validated against its schema at startup. */
type TomoriConfig = BotConfig<'tomori'>;

/** Tomori: the shared community composition with nothing added. */
export class Tomori extends CommunityBot<TomoriConfig> {
  public constructor(
    client: Client,
    env: Env,
    config: TomoriConfig,
    earthquake: EarthquakeSettings = {},
  ) {
    super(client, env, config, { name: 'tomori', earthquake });
  }
}
