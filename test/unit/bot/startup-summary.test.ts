import { describe, expect, it } from 'vitest';

import { guildSummary, handlerSummary } from '../../../src/bot/startup-summary';

describe('startup summaries', () => {
  it('names every handler family count in one line', () => {
    expect(handlerSummary({ commands: 18, buttons: 14, selects: 3, modals: 0 })).toBe(
      'handlers registered: commands 18, buttons 14, selects 3, modals 0',
    );
  });

  it('lists guilds by id and name in one line', () => {
    expect(
      guildSummary([
        { id: '111', name: 'Alpha' },
        { id: '222', name: 'Beta' },
      ]),
    ).toBe('guilds: 2 (111 Alpha, 222 Beta)');
  });

  it('reports a bot in no guilds', () => {
    expect(guildSummary([])).toBe('guilds: 0 ()');
  });
});
