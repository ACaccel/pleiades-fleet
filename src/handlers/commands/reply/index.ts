import AddReply from './actions/add';
import DeleteReply from './actions/delete';
import ListReply from './actions/list';
import { GroupedCommand } from '../grouped-command';

export default class reply extends GroupedCommand {
  constructor() {
    super({
      name: 'reply',
      category: 'community',
      guildOnly: true,
      routes: [
        { name: 'add', action: new AddReply() },
        { name: 'delete', action: new DeleteReply() },
        { name: 'list', action: new ListReply() },
      ],
    });
  }
}
