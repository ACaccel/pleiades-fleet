import { GroupedCommand } from '../grouped-command';
import VoteTimeoutAction from './actions/timeout';

/** `/vote`: member votes on moderation, governed by the server's vote settings. */
export default class Vote extends GroupedCommand {
  constructor() {
    super({
      name: 'vote',
      category: 'moderation',
      guildOnly: true,
      routes: [{ name: 'timeout', action: new VoteTimeoutAction() }],
    });
  }
}
