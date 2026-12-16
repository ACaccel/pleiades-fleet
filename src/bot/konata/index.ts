import { Konata } from './konata';

import { bootstrapPersonality, MESSAGE_BOT_INTENTS } from '../bootstrap';

bootstrapPersonality({
  name: 'konata',
  intents: MESSAGE_BOT_INTENTS,
  // `loadEnv` already requires a relay key whenever `NOTIFY_API_PORT` is
  // set; without a port the relay API stays off.
  build: (client, env, config) =>
    new Konata(client, env, config, {
      port: env.NOTIFY_API_PORT,
      apiKey: env.NOTIFY_API_KEY,
      callerKeys: env.NOTIFY_API_KEYS,
    }),
});
