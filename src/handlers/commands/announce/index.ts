import AnnounceCreate from '../announce_create/action';
import AnnounceManage from '../announce_manage/action';
import { GroupedCommand } from '../grouped-command';

/** `/announce create|manage`: staff announcements; authority is checked on every action. */
export default class announce extends GroupedCommand {
  constructor() {
    super({
      name: 'announce',
      category: 'community',
      guildOnly: true,
      routes: [
        { name: 'create', command: new AnnounceCreate() },
        { name: 'manage', command: new AnnounceManage() },
      ],
    });
  }
}
