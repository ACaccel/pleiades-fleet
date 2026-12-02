import {
  ApplicationCommandType,
  type RESTPostAPIApplicationCommandsJSONBody,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';

/** Narrows a registration body to a slash command so tests can read its options. */
export const chatInputBody = (
  body: RESTPostAPIApplicationCommandsJSONBody,
): RESTPostAPIChatInputApplicationCommandsJSONBody => {
  if (body.type !== undefined && body.type !== ApplicationCommandType.ChatInput) {
    throw new TypeError(`expected a chat-input command body, got type ${body.type}`);
  }
  return body as RESTPostAPIChatInputApplicationCommandsJSONBody;
};
