import { GroupedCommand } from '../grouped-command';
import { parseAiPolicy } from '../../../application/ai/policy';
import AiSettingsAction from './actions/settings';
import AiStatusAction from './actions/status';
import AiWhitelistAddAction from './actions/whitelist-add';
import AiWhitelistRemoveAction from './actions/whitelist-remove';
import AiWhitelistListAction from './actions/whitelist-list';

export default class Ai extends GroupedCommand {
  /** A malformed `ai` block disables the command instead of failing at first use. */
  public override validateBotConfig(config: unknown): void {
    super.validateBotConfig(config);
    parseAiPolicy(config);
  }

  constructor() {
    super({
      name: 'ai',
      category: 'ai',
      guildOnly: true,
      routes: [
        { name: 'settings', action: new AiSettingsAction() },
        { name: 'status', action: new AiStatusAction() },
        { group: 'whitelist', name: 'add', action: new AiWhitelistAddAction(), adminOnly: true },
        {
          group: 'whitelist',
          name: 'remove',
          action: new AiWhitelistRemoveAction(),
          adminOnly: true,
        },
        { group: 'whitelist', name: 'list', action: new AiWhitelistListAction(), adminOnly: true },
      ],
    });
  }
}
