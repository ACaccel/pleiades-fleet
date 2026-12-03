import { GroupedCommand } from '../grouped-command';
import ActivityCreate from './actions/create';
import ActivityList from './actions/list';
import ActivityCancel from './actions/cancel';

export default class activity extends GroupedCommand {
  constructor() {
    super({
      name: 'activity',
      category: 'events',
      guildOnly: true,
      routes: [
        { name: 'create', action: new ActivityCreate() },
        { name: 'list', action: new ActivityList() },
        { name: 'cancel', action: new ActivityCancel() },
      ],
    });
  }
}
