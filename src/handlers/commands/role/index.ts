import { GroupedCommand } from '../grouped-command';
import RolePanelAction from './actions/panel';
import TempRoleCreateAction from './actions/temp-create';
import TempRoleListAction from './actions/temp-list';
import TempRoleCancelAction from './actions/temp-cancel';

/** `/role`: ways for members to get roles. Each action keeps its own authorization. */
export default class Role extends GroupedCommand {
  constructor() {
    super({
      name: 'role',
      category: 'community',
      guildOnly: true,
      routes: [
        { name: 'panel', action: new RolePanelAction() },
        { group: 'temp', name: 'create', action: new TempRoleCreateAction() },
        { group: 'temp', name: 'list', action: new TempRoleListAction() },
        { group: 'temp', name: 'cancel', action: new TempRoleCancelAction() },
      ],
    });
  }
}
