/**
 * Why-a-post-cannot-go-out text: picks the failure's own message, names the
 * channel and role as mentions, and lists the missing permissions.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import type { BoundTranslate } from '../../../../src/core/i18n';
import { I18NextTranslator } from '../../../../src/core/i18n/i18next-translator';
import { failureText } from '../../../../src/handlers/announce-shared/failure-text';
import enCommands from '../../../../src/i18n/locales/en/commands.json';
import enErrors from '../../../../src/i18n/locales/en/errors.json';
import enReplies from '../../../../src/i18n/locales/en/replies.json';
import zhCommands from '../../../../src/i18n/locales/zh-TW/commands.json';
import zhErrors from '../../../../src/i18n/locales/zh-TW/errors.json';
import zhReplies from '../../../../src/i18n/locales/zh-TW/replies.json';
import { ANNOUNCEMENT_FAILURES } from '../../../../src/persistence/schemas/announcement.schema';

let english: BoundTranslate;
let chinese: BoundTranslate;

beforeAll(async () => {
  const translator = await I18NextTranslator.create({
    en: { commands: enCommands, replies: enReplies, errors: enErrors },
    'zh-TW': { commands: zhCommands, replies: zhReplies, errors: zhErrors },
  });
  english = (key, params) => translator.tStrict(key, params, 'en');
  chinese = (key, params) => translator.tStrict(key, params, 'zh-TW');
});

const target = { channelId: '100000000000000001', roleId: '300000000000000001' };

describe('failureText', () => {
  it('names the channel and every missing permission, in the guild language', () => {
    const text = failureText(
      english,
      { failure: 'bot_permissions', missing: ['view', 'send'] },
      target,
    );

    expect(text).toBe(
      'The bot is missing permissions in <#100000000000000001>: View Channel, Send Messages.',
    );
  });

  it('says who lacks Mention Everyone when the role is not mentionable', () => {
    const forBot = failureText(
      english,
      { failure: 'role_not_mentionable', subject: 'bot' },
      target,
    );
    const forPublisher = failureText(
      english,
      { failure: 'role_not_mentionable', subject: 'publisher' },
      target,
    );

    expect(forBot).toContain('<@&300000000000000001>');
    expect(forBot).toContain('the bot needs');
    expect(forPublisher).toContain('you need');
  });

  it('blames the bot by default when no subject is given', () => {
    const text = failureText(english, { failure: 'role_not_mentionable' }, target);

    expect(text).toContain('the bot needs');
  });

  it('leaves the role blank rather than printing a null mention', () => {
    const text = failureText(
      english,
      { failure: 'role_not_mentionable', subject: 'bot' },
      { channelId: target.channelId, roleId: null },
    );

    expect(text).not.toContain('<@&');
    expect(text).not.toContain('null');
  });

  it('needs no permission list for failures that do not use one', () => {
    expect(failureText(english, { failure: 'send_failed' }, target)).toBe(
      'Discord refused the post. Try again later.',
    );
  });

  it.each(['english', 'chinese'] as const)(
    'has a distinct %s message for every failure',
    (name) => {
      const t = name === 'english' ? english : chinese;
      const texts = ANNOUNCEMENT_FAILURES.flatMap((failure) =>
        failure === 'role_not_mentionable'
          ? (['bot', 'publisher'] as const).map((subject) =>
              failureText(t, { failure, subject }, target),
            )
          : [failureText(t, { failure, missing: ['send'] }, target)],
      );

      for (const text of texts) {
        expect(text.length).toBeGreaterThan(0);
        expect(text).not.toContain('replies:');
      }
      expect(new Set(texts).size).toBe(texts.length);
    },
  );
});
