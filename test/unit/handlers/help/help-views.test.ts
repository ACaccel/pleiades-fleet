import { ComponentType } from 'discord.js';
import { describe, expect, it } from 'vitest';

import type { Translator } from '../../../../src/core/i18n';
import type { Command, CommandConfig } from '../../../../src/handlers/commands/command';
import {
  HELP_PAGE_SIZE,
  buildCategoryPage,
} from '../../../../src/handlers/commands/help/help-category-page';
import { buildCommandPage } from '../../../../src/handlers/commands/help/help-command-page';
import { buildHelpOverview } from '../../../../src/handlers/commands/help/help-overview';
import { decodeHelpTarget, encodeHelpTarget } from '../../../../src/handlers/commands/help/help-id';
import { echoTranslator } from '../../../fixtures/runtime';
import { expectV2Edit } from '../../../helpers/v2-edit';
import { ofType, texts, topLevel, type ComponentJson } from '../../../fixtures/discord/v2-card';
import { V2_MAX_TEXT_LENGTH, v2Edit } from '../../../../src/infra/discord/v2';

/** Echoes keys, so assertions read which catalog entry each part used. */
const echo = echoTranslator();

/** Long copy for every description, to drive the limits. */
const verbose: Translator = {
  ...echo,
  t: (key) => (key.includes('description') ? 'd'.repeat(180) : key),
};

const command = (config: CommandConfig): Command => ({ config }) as unknown as Command;

const handlers = new Map<string, Command>([
  [
    'thread',
    command({
      name: 'thread',
      category: 'admin',
      subcommands: [{ name: 'ban', options: { string: [{ name: 'users', required: true }] } }],
      subcommandGroups: [{ name: 'manager', subcommands: [{ name: 'add', adminOnly: true }] }],
    }),
  ],
  ['give_score', command({ name: 'give_score', category: 'fun' })],
  ['menu_get_avatar', command({ name: 'menu_get_avatar', category: 'utility', type: 2 })],
]);

const render = (components: Parameters<typeof v2Edit>[0]) => expectV2Edit(v2Edit(components));

const buttonsOf = (components: readonly ComponentJson[]) =>
  ofType(components, ComponentType.Button).map(
    (button) =>
      button as ComponentJson & {
        custom_id: string;
        disabled?: boolean;
      },
  );

describe('/help overview', () => {
  it('lists one line of command names per category and offers a category menu', () => {
    const components = render(
      buildHelpOverview(handlers, echo, { isAdmin: false, botName: 'Bot' }),
    );

    const body = texts(components).join('\n');
    expect(body).toContain('## Bot · replies:help.title');
    expect(body).not.toContain('replies:help.tips');
    expect(body).toContain('**replies:help.category.fun**\u2003`/give_score`');
    expect(body).not.toContain('commands:give_score.description');
    expect(body).toContain('`commands:menu_get_avatar.name`');
    expect(body).not.toContain('replies:help.features_title');
    const menu = ofType(components, ComponentType.StringSelect)[0] as unknown as {
      custom_id: string;
      options: { value: string; default?: boolean }[];
    };
    expect(menu.custom_id).toBe('help_category');
    // The overview entry leads, so a category page can always return to it.
    expect(menu.options.map((option) => option.value)).toEqual([
      'overview',
      'fun',
      'utility',
      'admin',
    ]);
    expect(menu.options.find((option) => option.default)?.value).toBe('overview');
  });

  it('shows the bot avatar as a thumbnail when it has one', () => {
    const components = render(
      buildHelpOverview(handlers, echo, {
        isAdmin: false,
        botName: 'Bot',
        botAvatarUrl: 'https://example.test/bot.png',
      }),
    );

    const thumbnail = ofType(components, ComponentType.Thumbnail)[0];
    expect(thumbnail?.media?.url).toBe('https://example.test/bot.png');
  });

  it('leads with the settings and bug report tips when the bot runs those commands', () => {
    const withTips = new Map<string, Command>([
      ...handlers,
      ['settings', command({ name: 'settings', category: 'utility' })],
      ['bug_report', command({ name: 'bug_report', category: 'utility' })],
    ]);

    const head = texts(
      render(buildHelpOverview(withTips, echo, { isAdmin: false, botName: 'Bot' })),
    )[0];

    expect(head).toBe(
      '## Bot · replies:help.title\nreplies:help.tips.settings\nreplies:help.tips.bug_report',
    );
  });

  it('omits the menu and says so when no commands are loaded', () => {
    const components = render(
      buildHelpOverview(new Map(), echo, { isAdmin: false, botName: 'Bot' }),
    );

    expect(ofType(components, ComponentType.StringSelect)).toEqual([]);
    expect(texts(components).join('\n')).toContain('replies:help.category_empty');
  });

  it('degrades to an "N more" line instead of exceeding the text limit', () => {
    const many = new Map<string, Command>(
      Array.from({ length: 800 }, (_, index): [string, Command] => [
        `cmd${index}`,
        command({ name: `cmd${index}`, category: index % 2 === 0 ? 'fun' : 'utility' }),
      ]),
    );

    const components = render(buildHelpOverview(many, verbose, { isAdmin: false, botName: 'Bot' }));

    const body = texts(components).join('\n');
    expect(body).toContain('replies:help.more_categories');
    expect(body.length).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
  });
});

describe('/help category page', () => {
  it('shows a section with a details button per visible command', () => {
    const components = render(buildCategoryPage(handlers, echo, 'admin', { isAdmin: false }));

    const body = texts(components).join('\n');
    expect(body).toContain('## replies:help.category.admin');
    expect(body).toContain('**/thread**');
    const details = buttonsOf(components).filter((button) =>
      button.custom_id.startsWith('help_page'),
    );
    expect(details.map((button) => button.custom_id)).toEqual(['help_page|cmd|thread|admin|0']);
    expect(ofType(components, ComponentType.Section)).toHaveLength(1);
  });

  it('keeps the menu on the current category', () => {
    const components = render(buildCategoryPage(handlers, echo, 'fun', { isAdmin: false }));

    const menu = ofType(components, ComponentType.StringSelect)[0] as unknown as {
      options: { value: string; default?: boolean }[];
    };
    expect(menu.options.find((option) => option.default)?.value).toBe('fun');
  });

  it('hides a category whose commands the viewer cannot use', () => {
    const adminOnly = new Map<string, Command>([
      [
        'secret',
        command({
          name: 'secret',
          category: 'admin',
          subcommands: [{ name: 'run', adminOnly: true }],
        }),
      ],
    ]);

    const hidden = render(buildCategoryPage(adminOnly, echo, 'admin', { isAdmin: false }));
    const shown = render(buildCategoryPage(adminOnly, echo, 'admin', { isAdmin: true }));

    expect(texts(hidden).join('\n')).toContain('replies:help.category_empty');
    expect(ofType(hidden, ComponentType.Section)).toEqual([]);
    expect(ofType(shown, ComponentType.Section)).toHaveLength(1);
  });

  it('pages in place and clamps a stale page', () => {
    const many = new Map<string, Command>(
      Array.from({ length: HELP_PAGE_SIZE * 2 + 3 }, (_, index): [string, Command] => [
        `cmd${String(index).padStart(2, '0')}`,
        command({ name: `cmd${String(index).padStart(2, '0')}`, category: 'fun' }),
      ]),
    );

    const first = render(buildCategoryPage(many, verbose, 'fun', { isAdmin: false }, 0));
    const last = render(buildCategoryPage(many, verbose, 'fun', { isAdmin: false }, 99));

    expect(ofType(first, ComponentType.Section)).toHaveLength(HELP_PAGE_SIZE);
    const pager = buttonsOf(first).filter((button) => button.custom_id.startsWith('help_page|cat'));
    expect(pager.map((button) => button.custom_id)).toEqual([
      'help_page|cat|fun|0',
      'help_page|cat|fun|-1',
      'help_page|cat|fun|1',
    ]);
    expect(pager[0]?.disabled).toBe(true);
    expect(ofType(last, ComponentType.Section)).toHaveLength(3);
    // The details buttons of a later page return to that page.
    expect(buttonsOf(last)[0]?.custom_id).toBe('help_page|cmd|cmd16|fun|2');
  });

  it('shows an empty-state message for a category with no commands', () => {
    const components = render(buildCategoryPage(handlers, echo, 'ai', { isAdmin: false }));

    expect(texts(components).join('\n')).toContain('replies:help.category_empty');
  });
});

describe('/help command page', () => {
  it('shows the notes and each path with its options', () => {
    const components = render(
      buildCommandPage(handlers.get('thread') as Command, echo, { isAdmin: true }, undefined),
    );

    const body = texts(components).join('\n');
    expect(body).toContain('replies:help.details.thread');
    expect(body).toContain(
      '**/thread ban**\ncommands:thread.subcommands.ban.description\n• `users` (replies:help.required) commands:thread.subcommands.ban.options.users.description',
    );
    expect(body).toContain('**/thread manager add**');
    expect(body).toContain('replies:help.admin_only');
  });

  it('hides admin-only paths from other members', () => {
    const components = render(
      buildCommandPage(handlers.get('thread') as Command, echo, { isAdmin: false }, undefined),
    );

    expect(texts(components).join('\n')).not.toContain('/thread manager');
  });

  it('returns to the overview or to the page it came from', () => {
    const thread = handlers.get('thread') as Command;

    const direct = render(buildCommandPage(thread, echo, { isAdmin: false }, undefined));
    const fromPage = render(
      buildCommandPage(thread, echo, { isAdmin: false }, { category: 'admin', page: 2 }),
    );

    expect(buttonsOf(direct).at(-1)?.custom_id).toBe('help_page|overview');
    expect(buttonsOf(fromPage).at(-1)?.custom_id).toBe('help_page|cat|admin|2');
  });

  it('describes a context menu without paths', () => {
    const components = render(
      buildCommandPage(
        handlers.get('menu_get_avatar') as Command,
        echo,
        { isAdmin: false },
        undefined,
      ),
    );

    const body = texts(components).join('\n');
    expect(body).toContain('## commands:menu_get_avatar.name');
    expect(body).toContain('replies:help.context_menu');
  });

  it('degrades long path lists to "N more" lines within the text limit', () => {
    const option = (index: number) => ({ name: `option${index}`, required: false });
    const big = command({
      name: 'big',
      category: 'utility',
      subcommands: Array.from({ length: 24 }, (_, index) => ({
        name: `sub${index}`,
        options: { string: Array.from({ length: 10 }, (__, o) => option(o)) },
      })),
    });

    const components = render(buildCommandPage(big, verbose, { isAdmin: false }, undefined));

    expect(texts(components).join('\n')).toContain('replies:help.more_paths');
    expect(topLevel({ components }).length).toBe(1);
  });

  it('degrades a path with too many options to an "N more options" line', () => {
    const wide = command({
      name: 'wide',
      category: 'utility',
      options: {
        string: Array.from({ length: 25 }, (_, index) => ({ name: `o${index}`, required: false })),
      },
    });

    const components = render(buildCommandPage(wide, verbose, { isAdmin: false }, undefined));

    expect(texts(components).join('\n')).toContain('replies:help.more_options');
  });
});

describe('/help navigation IDs', () => {
  it.each([
    { kind: 'overview' as const },
    { kind: 'category' as const, category: 'fun' as const, page: 3 },
    { kind: 'command' as const, name: 'thread', back: undefined },
    { kind: 'command' as const, name: 'thread', back: { category: 'admin' as const, page: 1 } },
  ])('round-trips %j', (target) => {
    expect(decodeHelpTarget(encodeHelpTarget(target))).toEqual(target);
  });

  it.each(['help_page|cat|nope|0', 'help_page|cmd||admin|0', 'help_page|other', 'other|overview'])(
    'rejects %s',
    (customId) => {
      expect(decodeHelpTarget(customId)).toBeUndefined();
    },
  );

  it('treats a missing or malformed page as the first', () => {
    expect(decodeHelpTarget('help_page|cat|fun|abc')).toEqual({
      kind: 'category',
      category: 'fun',
      page: 0,
    });
  });
});
