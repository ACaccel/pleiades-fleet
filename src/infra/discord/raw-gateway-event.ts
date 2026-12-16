/**
 * Types the `raw` client event: every gateway dispatch packet, before
 * discord.js applies it to its caches. It is the only way to observe changes
 * to messages the client has not cached, such as a deletion after a restart.
 */
import 'discord.js';

// discord.js emits this documented runtime event but omits it from ClientEvents.
declare module 'discord.js' {
  interface ClientEvents {
    raw: [packet: unknown, shardId: number];
  }
}
