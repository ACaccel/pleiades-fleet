import GiveawayCreate from './actions/create';
import GiveawayDelete from './actions/delete';
import { GroupedCommand } from '../grouped-command';

export default class giveaway extends GroupedCommand {
  constructor() {
    super({
      name: 'giveaway',
      category: 'events',
      guildOnly: true,
      routes: [
        { name: 'create', action: new GiveawayCreate() },
        { name: 'delete', action: new GiveawayDelete() },
      ],
    });
  }
}
