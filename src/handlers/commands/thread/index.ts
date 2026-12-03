import { GroupedCommand } from '../grouped-command';
import ThreadBanAction from './actions/ban';
import ThreadAllowAction from './actions/allow';
import ThreadListAction from './actions/list';
import ThreadClaimAction from './actions/claim';
import ThreadManagerAction from './actions/manager';
import ThreadVoteBanAction from './actions/voteban';

export default class Thread extends GroupedCommand {
  constructor() {
    super({
      name: 'thread',
      category: 'moderation',
      guildOnly: true,
      routes: [
        { name: 'ban', action: new ThreadBanAction() },
        { name: 'allow', action: new ThreadAllowAction() },
        { name: 'list', action: new ThreadListAction() },
        { name: 'claim', action: new ThreadClaimAction() },
        { name: 'voteban', action: new ThreadVoteBanAction() },
        { group: 'manager', name: 'add', action: new ThreadManagerAction('add'), adminOnly: true },
        {
          group: 'manager',
          name: 'remove',
          action: new ThreadManagerAction('remove'),
          adminOnly: true,
        },
        {
          group: 'manager',
          name: 'list',
          action: new ThreadManagerAction('list'),
          adminOnly: true,
        },
      ],
    });
  }
}
