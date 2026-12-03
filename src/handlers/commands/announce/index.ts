import AnnounceCreate from './actions/create';
import AnnounceManage from './actions/manage';
import { GroupedCommand } from '../grouped-command';

/** `/announce create|manage`: staff announcements; authority is checked on every action. */
export default class announce extends GroupedCommand {
  constructor() {
    super({
      name: 'announce',
      category: 'community',
      guildOnly: true,
      routes: [
        { name: 'create', action: new AnnounceCreate() },
        { name: 'manage', action: new AnnounceManage() },
      ],
    });
  }
}
