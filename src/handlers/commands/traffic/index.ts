import { GroupedCommand } from '../grouped-command';
import TrafficAction from './actions/overview';
import TrafficAppsAction from './actions/apps';
import TrafficChannelAction from './actions/channel';
import TrafficEmojiAction from './actions/emoji';
import TrafficMeAction from './actions/me';
import TrafficStickerAction from './actions/sticker';
import TrafficUserAction from './actions/user';

export default class Traffic extends GroupedCommand {
  constructor() {
    super({
      name: 'traffic',
      category: 'stats',
      guildOnly: true,
      routes: [
        { name: 'overview', action: new TrafficAction() },
        { name: 'channel', action: new TrafficChannelAction() },
        { name: 'me', action: new TrafficMeAction() },
        { name: 'user', action: new TrafficUserAction() },
        { name: 'apps', action: new TrafficAppsAction() },
        { name: 'emoji', action: new TrafficEmojiAction() },
        { name: 'sticker', action: new TrafficStickerAction() },
      ],
    });
  }
}
