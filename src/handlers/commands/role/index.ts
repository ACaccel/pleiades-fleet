import { GroupedCommand } from '../grouped-command';
import RolePanelAction from './actions/panel';
import TempRoleCreateAction from './actions/temp-create';
import TempRoleListAction from './actions/temp-list';
import TempRoleDeleteAction from './actions/temp-delete';
import LevelRoleSyncAction from './actions/sync';
import { hasLevelRoles } from './shared/level-roles-config';

/** `/role`: ways for members to get roles. Each action keeps its own authorization. */
export default class Role extends GroupedCommand {
  constructor() {
    super({
      name: 'role',
      category: 'community',
      guildOnly: true,
      routes: [
        { name: 'panel', action: new RolePanelAction() },
        { name: 'sync', action: new LevelRoleSyncAction(), isAvailable: hasLevelRoles },
        { group: 'temp', name: 'create', action: new TempRoleCreateAction() },
        { group: 'temp', name: 'list', action: new TempRoleListAction() },
        { group: 'temp', name: 'delete', action: new TempRoleDeleteAction() },
      ],
    });
  }
}
