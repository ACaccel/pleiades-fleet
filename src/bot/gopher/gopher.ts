import type { Client } from 'discord.js';

import { BaseBot } from '@bot';
import type { Env } from '../../core/config';
import type { BotConfig } from '../config-schema';
import { createIdentitySyncPlugin, createLlmAutoReplyPlugin } from '@plugins';

/** `gopher`'s `config.json`, validated against its schema at startup. */
type GopherConfig = BotConfig<'gopher'>;

/**
 * Gopher composition root. A focused, database-free personality whose job
 * is the self-hosted LLM auto-reply and daily avatar/nickname identity
 * sync. Configuration is read at startup; endpoint changes require a restart.
 */
export class Gopher extends BaseBot<GopherConfig> {
  public constructor(client: Client, env: Env, config: GopherConfig) {
    super(client, env, config);
    this.helpMessageKey = 'replies:gopher.help_message';

    this.use(
      createLlmAutoReplyPlugin(this.config.llm_auto_reply, {
        clientId: this.clientId,
      }),
    );
    // Daily avatar/nickname sync with a source user (or static fallback).
    this.use(createIdentitySyncPlugin(this.config.identity_sync));
  }
}
