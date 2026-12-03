import { GroupedCommand } from '../grouped-command';
import FunGayAction from './actions/gay';
import FunScoreAction from './actions/score';

/** `/fun`: daily readings just for fun; each action follows its entertainment setting. */
export default class Fun extends GroupedCommand {
  constructor() {
    super({
      name: 'fun',
      category: 'fun',
      guildOnly: true,
      routes: [
        { name: 'gay', action: new FunGayAction() },
        { name: 'score', action: new FunScoreAction() },
      ],
    });
  }
}
