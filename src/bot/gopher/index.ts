import { Gopher } from './gopher';

import { bootstrapPersonality, MESSAGE_BOT_INTENTS } from '../bootstrap';

// Gopher has no per-guild repositories or inbound HTTP server.
bootstrapPersonality({
  name: 'gopher',
  intents: MESSAGE_BOT_INTENTS,
  env: { requireDb: false },
  build: (client, env, config) => new Gopher(client, env, config),
});
