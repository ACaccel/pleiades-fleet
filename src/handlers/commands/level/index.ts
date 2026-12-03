import { GroupedCommand } from '../grouped-command';
import LevelDetailAction from './actions/detail';
import LevelSyncAction from './actions/sync';
import { hasLevelRoles } from './shared/config';

/** `/level`: MEE6 levels; `sync` is registered only where level roles are configured. */
export default class Level extends GroupedCommand {
  constructor() {
    super({
      name: 'level',
      category: 'stats',
      guildOnly: true,
      routes: [
        { name: 'detail', action: new LevelDetailAction() },
        { name: 'sync', action: new LevelSyncAction(), isAvailable: hasLevelRoles },
      ],
    });
  }
}
