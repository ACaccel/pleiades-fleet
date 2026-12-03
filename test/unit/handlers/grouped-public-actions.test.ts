import { afterEach, describe, expect, it, vi } from 'vitest';

import Activity from '../../../src/handlers/commands/activity';
import ActivityCreate from '../../../src/handlers/commands/activity/actions/create';
import ActivityList from '../../../src/handlers/commands/activity/actions/list';
import ActivityCancel from '../../../src/handlers/commands/activity/actions/cancel';
import ActivityRollCall from '../../../src/handlers/commands/activity/actions/rollcall';
import AddReply from '../../../src/handlers/commands/reply/actions/add';
import DeleteReply from '../../../src/handlers/commands/reply/actions/delete';
import Feed from '../../../src/handlers/commands/feed';
import FeedList from '../../../src/handlers/commands/feed/actions/list';
import FeedSubscribe from '../../../src/handlers/commands/feed/actions/subscribe';
import FeedUnsubscribe from '../../../src/handlers/commands/feed/actions/unsubscribe';
import Giveaway from '../../../src/handlers/commands/giveaway';
import GiveawayCreate from '../../../src/handlers/commands/giveaway/actions/create';
import GiveawayCancel from '../../../src/handlers/commands/giveaway/actions/cancel';
import Fun from '../../../src/handlers/commands/fun';
import FunGay from '../../../src/handlers/commands/fun/actions/gay';
import FunScore from '../../../src/handlers/commands/fun/actions/score';
import Level from '../../../src/handlers/commands/level';
import LevelDetail from '../../../src/handlers/commands/level/actions/detail';
import LevelSync from '../../../src/handlers/commands/level/actions/sync';
import Vote from '../../../src/handlers/commands/vote';
import VoteTimeout from '../../../src/handlers/commands/vote/actions/timeout';
import ListReply from '../../../src/handlers/commands/reply/actions/list';
import Reply from '../../../src/handlers/commands/reply';
import type { CommandAction } from '../../../src/handlers/commands/command';
import { buildFakeBot } from '../../fixtures/discord/bot-fake';
import {
  buildAutocompleteInteraction,
  buildChatInputInteraction,
} from '../../fixtures/discord/interaction-builder';

const families = [
  {
    name: 'feed',
    Root: Feed,
    actions: [
      { name: 'subscribe', Action: FeedSubscribe },
      { name: 'unsubscribe', Action: FeedUnsubscribe },
      { name: 'list', Action: FeedList },
    ],
  },
  {
    name: 'reply',
    Root: Reply,
    actions: [
      { name: 'add', Action: AddReply },
      { name: 'delete', Action: DeleteReply },
      { name: 'list', Action: ListReply },
    ],
  },
  {
    name: 'activity',
    Root: Activity,
    actions: [
      { name: 'create', Action: ActivityCreate },
      { name: 'list', Action: ActivityList },
      { name: 'cancel', Action: ActivityCancel },
      { name: 'rollcall', Action: ActivityRollCall },
    ],
  },
  {
    name: 'giveaway',
    Root: Giveaway,
    actions: [
      { name: 'create', Action: GiveawayCreate },
      { name: 'cancel', Action: GiveawayCancel },
    ],
  },
  {
    name: 'fun',
    Root: Fun,
    actions: [
      { name: 'gay', Action: FunGay },
      { name: 'score', Action: FunScore },
    ],
  },
  {
    name: 'level',
    Root: Level,
    actions: [
      { name: 'detail', Action: LevelDetail },
      { name: 'sync', Action: LevelSync },
    ],
  },
  {
    name: 'vote',
    Root: Vote,
    actions: [{ name: 'timeout', Action: VoteTimeout }],
  },
];

const { bot } = buildFakeBot();

const optionsOf = (Action: new () => CommandAction) => new Action().options;

const interactionFor = (name: string) => buildChatInputInteraction({ subcommand: name });

const autocompleteFor = (name: string) => buildAutocompleteInteraction({ subcommand: name });

afterEach(() => vi.restoreAllMocks());

describe.each(families)('/$name subcommands', ({ name, Root, actions }) => {
  it('registers every action with its existing option requirements and public access', () => {
    const root = new Root();
    expect(root.config.name).toBe(name);
    expect(root.config.defaultMemberPermissions).toBeUndefined();
    expect(root.config.options).toBeUndefined();
    expect(root.config.subcommands).toEqual(
      actions.map(({ name: actionName, Action }) => ({
        name: actionName,
        ...(optionsOf(Action) ? { options: optionsOf(Action) } : {}),
      })),
    );
  });

  it.each(actions)('dispatches $name to only its existing action', async ({ name: actionName }) => {
    const spies = actions.map(({ Action }) =>
      vi.spyOn(Action.prototype, 'execute').mockResolvedValue(undefined),
    );
    const interaction = interactionFor(actionName);
    await new Root().execute(interaction, bot);
    actions.forEach((action, index) => {
      if (action.name === actionName) {
        expect(spies[index]).toHaveBeenCalledExactlyOnceWith(interaction, bot);
      } else {
        expect(spies[index]).not.toHaveBeenCalled();
      }
    });
  });
});

describe('/feed autocomplete', () => {
  it('keeps unsubscribe target suggestions attached to the nested option', async () => {
    const suggestions = [{ name: '@example', value: 'example' }];
    const suggest = vi
      .spyOn(FeedUnsubscribe.prototype, 'autocomplete')
      .mockResolvedValue(suggestions);
    const interaction = autocompleteFor('unsubscribe');
    const root = new Feed();

    const options = root.config.subcommands?.find((command) => command.name === 'unsubscribe')
      ?.options?.string;
    expect(options?.find((option) => option.name === 'target')?.autocomplete).toBe(true);
    expect(options?.map((option) => option.name)).not.toContain('account');
    await expect(root.autocomplete?.(interaction, bot)).resolves.toEqual(suggestions);
    expect(suggest).toHaveBeenCalledExactlyOnceWith(interaction, bot);
  });

  it.each(['subscribe', 'list'])('does not query unsubscribe suggestions for %s', async (name) => {
    const suggest = vi.spyOn(FeedUnsubscribe.prototype, 'autocomplete');
    const interaction = autocompleteFor(name);

    await expect(new Feed().autocomplete?.(interaction, bot)).resolves.toEqual([]);
    expect(suggest).not.toHaveBeenCalled();
  });
});
