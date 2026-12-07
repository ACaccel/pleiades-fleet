/**
 * Build konata's operator digest once, on demand, for checking a deployment
 * without waiting for the scheduled time.
 *
 *   npm run ops-digest -- [--weekly] [--today YYYY-MM-DD] [--post]
 *
 * Reads konata's environment and `config.json` like the bot (its `.env`, else
 * the process; `PLEIADES_CONFIG_FILE`), the same registry, usage collections
 * and `LOG_DIR` files, and covers the day (or seven days) before `--today`,
 * default today in the digest time zone. Without `--post` it prints the card
 * text and writes nothing; with `--post` it sends the card to the configured
 * channel through Discord's REST API as konata. It never records a run, so
 * the scheduled digest still posts.
 */
import { parseArgs } from 'node:util';

import { MessageFlags, REST, Routes } from 'discord.js';
import mongoose from 'mongoose';

import {
  buildOpsDigest,
  digestText,
  parseOpsDigestConfig,
  type OpsDigestMessage,
} from '../src/application/ops-digest';
import { parseUsageConfig, usageDayOf } from '../src/application/usage';
import { loadBotConfig, loadBotEnvFor } from '../src/bot/bot-files';
import { resolveLocalesDir } from '../src/bot/locales-dir';
import { createBootstrapLogger, fileLogsEnabled, readLogDirectory } from '../src/core/config';
import { createDefaultTranslator } from '../src/core/i18n';
import { MongoUsageReportRepo } from '../src/persistence/repositories';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const post = async (
  token: string,
  channelId: string,
  message: OpsDigestMessage,
): Promise<string> => {
  const rest = new REST({ version: '10' }).setToken(token);
  const sent = (await rest.post(Routes.channelMessages(channelId), {
    body: {
      components: message.components.map((component) => component.toJSON()),
      flags: MessageFlags.IsComponentsV2,
      allowed_mentions: { parse: [] },
      attachments: message.files.map((file, id) => ({ id, filename: file.name })),
    },
    files: message.files.map((file) => ({ name: file.name, data: file.data })),
  })) as { id: string };
  return sent.id;
};

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      weekly: { type: 'boolean', default: false },
      today: { type: 'string' },
      post: { type: 'boolean', default: false },
    },
  });
  if (values.today !== undefined && !DAY.test(values.today)) {
    throw new Error('--today must be YYYY-MM-DD');
  }
  const env = loadBotEnvFor('konata');
  const config = loadBotConfig('konata');
  const digest = parseOpsDigestConfig(config.ops_digest);
  if (digest === undefined) throw new Error('konata config.json has no ops_digest block');
  const usage = parseUsageConfig(config.usage);
  if (usage.hubGuildId === undefined) throw new Error('konata config.json has no usage.hubGuildId');
  if (env.MONGO_URI === undefined) throw new Error('MONGO_URI is not set');
  const hubGuildId = usage.hubGuildId;
  const timeZone = digest.timeZone ?? usage.timeZone;
  const logger = createBootstrapLogger({ bot: 'ops-digest' }, { fileRouter: false });
  const translator = await createDefaultTranslator({
    localesDir: resolveLocalesDir(),
    fallbackLocale: config.language,
  });
  const connection = await mongoose.createConnection(env.MONGO_URI).asPromise();
  try {
    const database = (guildId: string) => connection.getClient().db(guildId);
    const message = await buildOpsDigest(
      {
        presence: () => new MongoUsageReportRepo(database(hubGuildId)).presence(),
        usage: async (guildId) => new MongoUsageReportRepo(database(guildId)),
        logRoot: fileLogsEnabled() ? readLogDirectory() : undefined,
      },
      {
        kind: values.weekly ? 'weekly' : 'daily',
        today: values.today ?? usageDayOf(Date.now(), timeZone),
        timeZone,
        nowMs: Date.now(),
        translator,
        logger,
      },
    );
    process.stdout.write(`${digestText(message)}\n`);
    if (values.post) {
      const id = await post(env.TOKEN, digest.channelId, message);
      process.stdout.write(`posted message ${id} to channel ${digest.channelId}\n`);
    }
  } finally {
    await connection.close();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(`ops-digest: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
