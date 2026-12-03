import FeedSubscribe from './actions/subscribe';
import FeedUnsubscribe from './actions/unsubscribe';
import FeedList from './actions/list';
import { GroupedCommand } from '../grouped-command';

export default class feed extends GroupedCommand {
  constructor() {
    super({
      name: 'feed',
      category: 'community',
      guildOnly: true,
      routes: [
        { name: 'subscribe', action: new FeedSubscribe() },
        { name: 'unsubscribe', action: new FeedUnsubscribe() },
        { name: 'list', action: new FeedList() },
      ],
    });
  }
}
