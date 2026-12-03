import GiveawayCreate from './actions/create';
import GiveawayCancel from './actions/cancel';
import { GroupedCommand } from '../grouped-command';

export default class giveaway extends GroupedCommand {
  constructor() {
    super({
      name: 'giveaway',
      category: 'events',
      guildOnly: true,
      routes: [
        { name: 'create', action: new GiveawayCreate() },
        { name: 'cancel', action: new GiveawayCancel() },
      ],
    });
  }
}
