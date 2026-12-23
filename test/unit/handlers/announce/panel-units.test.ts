import { ComponentType } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { fitsMessageLimits } from '../../../../src/application/announcement/render';
import { I18NextTranslator } from '../../../../src/core/i18n/i18next-translator';
import { announceId, parseAnnounceId } from '../../../../src/handlers/announce-shared/custom-id';
import { validateUpload } from '../../../../src/handlers/announce-shared/image-option';
import { renderPreview } from '../../../../src/handlers/announce-shared/preview-view';
import {
  contentProblem,
  readContent,
  readMoreOptions,
  type ModalFields,
} from '../../../../src/handlers/announce-shared/read-modal';
import {
  AnnounceNotice,
  AnnounceSessions,
  type AnnounceDraft,
} from '../../../../src/handlers/announce-shared/session';
import { StoredNonces } from '../../../../src/handlers/announce-shared/stored-nonces';
import enCommands from '../../../../src/i18n/locales/en/commands.json';
import enErrors from '../../../../src/i18n/locales/en/errors.json';
import enReplies from '../../../../src/i18n/locales/en/replies.json';
import zhCommands from '../../../../src/i18n/locales/zh-TW/commands.json';
import zhErrors from '../../../../src/i18n/locales/zh-TW/errors.json';
import zhReplies from '../../../../src/i18n/locales/zh-TW/replies.json';
import {
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_TITLE_MAX,
} from '../../../../src/persistence/schemas/announcement.schema';

const actor = { applicationId: 'app', guildId: 'g', userId: 'u' };
const draft = (overrides: Partial<AnnounceDraft> = {}): AnnounceDraft => ({
  channelId: '100000000000000001',
  title: null,
  body: 'Hello',
  roleId: null,
  publishTime: '',
  accent: 'info',
  showAuthor: true,
  image: null,
  ...overrides,
});

const fields = (
  text: Record<string, string>,
  resources: Record<string, string[]> = {},
  selects: Record<string, string[]> = {},
): ModalFields =>
  ({
    getTextInputValue: (id: string) => text[id] ?? '',
    getStringSelectValues: (id: string) => selects[id] ?? [],
    getField: (id: string) => ({ type: ComponentType.ChannelSelect, values: resources[id] ?? [] }),
  }) as unknown as ModalFields;

describe('announce custom IDs', () => {
  it('round-trips actions, targets, origins and nonces', () => {
    const id = announceId('s_edit_submit', 'abc-_1', { kind: 'manage', page: 3 }, 'n0nce');
    expect(parseAnnounceId(id)).toEqual({
      action: 's_edit_submit',
      target: 'abc-_1',
      origin: { kind: 'manage', page: 3 },
      nonce: 'n0nce',
    });
    expect(id.length).toBeLessThanOrEqual(100);
  });

  it.each([
    'announce|unknown|x|c|',
    'announce|d_go||c|',
    'announce|d_go|x|q|',
    'announce|d_go|x|c',
    'announce|d_go|x y|c|',
    'other|d_go|x|c|',
    `announce|d_go|${'x'.repeat(100)}|c|`,
  ])('rejects %s', (raw) => {
    expect(parseAnnounceId(raw)).toBeUndefined();
  });
});

describe('draft sessions and nonces', () => {
  it('binds a draft to its author and preview and expires it', () => {
    let now = 0;
    const sessions = new AnnounceSessions(() => now);
    const session = sessions.open(actor, draft());
    expect(sessions.get(session.id, actor, undefined)).toBe(session);
    session.messageId = 'm1';
    expect(() => sessions.get(session.id, actor, undefined)).toThrow(AnnounceNotice);
    expect(() => sessions.get(session.id, { ...actor, userId: 'x' }, 'm1')).toThrow(
      'replies:announce.forbidden',
    );
    now = 31 * 60 * 1000;
    expect(() => sessions.get(session.id, actor, 'm1')).toThrow('replies:announce.expired');
  });

  it('accepts each draft form once', () => {
    const sessions = new AnnounceSessions();
    const session = sessions.open(actor, draft());
    const nonce = sessions.issueDraftNonce(session);
    expect(() => sessions.consumeDraftNonce(session, 'other')).toThrow(AnnounceNotice);
    sessions.consumeDraftNonce(session, nonce);
    expect(() => sessions.consumeDraftNonce(session, nonce)).toThrow(AnnounceNotice);
  });

  it('binds a stored-post form to member, post and action, once', () => {
    const nonces = new StoredNonces();
    const nonce = nonces.issue(actor, 'post', 's_edit', 4);
    expect(() => nonces.consume(nonce, actor, 'post', 's_time')).toThrow(AnnounceNotice);
    expect(() => nonces.consume(nonce, { ...actor, userId: 'x' }, 'post', 's_edit')).toThrow();
    expect(nonces.consume(nonce, actor, 'post', 's_edit')).toBe(4);
    expect(() => nonces.consume(nonce, actor, 'post', 's_edit')).toThrow(AnnounceNotice);
  });
});

describe('draft and nonce limits', () => {
  it('refuses a new draft once the store is full and frees room as drafts expire', () => {
    let now = 0;
    const sessions = new AnnounceSessions(() => now);
    for (let i = 0; i < 500; i += 1) sessions.open(actor, draft());
    expect(() => sessions.open(actor, draft())).toThrow('replies:announce.busy');
    now = 31 * 60 * 1000;
    expect(sessions.open(actor, draft()).expiresAt).toBeGreaterThan(now);
  });

  it('keeps an expired draft that is still being committed', () => {
    let now = 0;
    const sessions = new AnnounceSessions(() => now);
    const session = sessions.open(actor, draft());
    session.busy = true;
    now = 31 * 60 * 1000;
    expect(() => sessions.get(session.id, actor, undefined)).toThrow('replies:announce.busy');
  });

  it('closes a draft for good', () => {
    const sessions = new AnnounceSessions();
    const session = sessions.open(actor, draft());
    sessions.close(session.id);
    expect(() => sessions.get(session.id, actor, undefined)).toThrow('replies:announce.expired');
  });

  it('refuses a new stored-post form once the store is full and expires old ones', () => {
    let now = 0;
    const nonces = new StoredNonces(() => now);
    const first = nonces.issue(actor, 'post', 's_edit', 1);
    for (let i = 1; i < 2000; i += 1) nonces.issue(actor, 'post', 's_edit', 1);
    expect(() => nonces.issue(actor, 'post', 's_edit', 1)).toThrow('replies:announce.busy');
    now = 16 * 60 * 1000;
    expect(() => nonces.consume(first, actor, 'post', 's_edit')).toThrow(
      'replies:announce.expired',
    );
    expect(nonces.issue(actor, 'post', 's_edit', 2)).toEqual(expect.any(String));
  });
});

describe('form parsing', () => {
  it('reads content, normalising the title and trimming the body', () => {
    expect(
      readContent(
        fields({ title: ' A\nB ', body: '  text  ' }, { channel: ['100000000000000001'] }),
        true,
      ),
    ).toEqual({ channelId: '100000000000000001', roleId: null, title: 'A B', body: 'text' });
    expect(readContent(fields({ title: '', body: 'x' }), false)).toEqual({
      title: null,
      body: 'x',
    });
    expect(() => readContent(fields({ body: 'x' }, { channel: ['not-an-id'] }), true)).toThrow(
      AnnounceNotice,
    );
  });

  it('names the first content problem', () => {
    expect(contentProblem({ title: null, body: '' })).toBe('body_empty');
    expect(contentProblem({ title: null, body: 'x'.repeat(ANNOUNCEMENT_BODY_MAX + 1) })).toBe(
      'body_too_long',
    );
    expect(contentProblem({ title: 't'.repeat(ANNOUNCEMENT_TITLE_MAX + 1), body: 'x' })).toBe(
      'title_too_long',
    );
    expect(contentProblem({ title: null, body: 'x' })).toBeUndefined();
  });

  it('accepts only known colours and footer choices', () => {
    expect(readMoreOptions(fields({}, {}, { accent: ['success'], show_author: ['off'] }))).toEqual({
      accent: 'success',
      showAuthor: false,
    });
    expect(() =>
      readMoreOptions(fields({}, {}, { accent: ['pink'], show_author: ['on'] })),
    ).toThrow(AnnounceNotice);
  });
});

describe('validateUpload', () => {
  const upload = { url: 'https://cdn.discordapp.com/a.png', name: 'a.png', size: 10 };
  it('accepts Discord-hosted images within the size cap', () => {
    expect(validateUpload({ ...upload, contentType: 'image/png; charset=binary' })).toMatchObject({
      contentType: 'image/png',
    });
    expect(validateUpload(null)).toBeNull();
  });
  it('refuses other types, hosts and oversized files', () => {
    expect(() => validateUpload({ ...upload, contentType: 'image/svg+xml' })).toThrow(
      'replies:announce.problem.image_unsupported',
    );
    expect(() =>
      validateUpload({ ...upload, url: 'https://example.com/a.png', contentType: 'image/png' }),
    ).toThrow(AnnounceNotice);
    expect(() =>
      validateUpload({ ...upload, contentType: 'image/png', size: 9 * 1024 * 1024 }),
    ).toThrow('replies:announce.problem.image_too_large');
  });
});

describe('preview size', () => {
  it.each(['zh-TW', 'en'] as const)(
    'fits the largest draft with every problem in %s',
    async (locale) => {
      const translator = await I18NextTranslator.create({
        en: { commands: enCommands, replies: enReplies, errors: enErrors },
        'zh-TW': { commands: zhCommands, replies: zhReplies, errors: zhErrors },
      });
      const t = (key: string, params?: Record<string, string | number>): string =>
        translator.tStrict(key, params, locale);
      const session = new AnnounceSessions().open(
        actor,
        draft({
          title: 't'.repeat(ANNOUNCEMENT_TITLE_MAX),
          body: 'b'.repeat(ANNOUNCEMENT_BODY_MAX),
          roleId: '300000000000000001',
          image: {
            url: 'https://cdn.discordapp.com/a.png',
            name: 'a',
            contentType: 'image/png',
            size: 1,
          },
        }),
      );
      const problems = [
        t('replies:announce.problem.time_invalid', { zone: 'America/Argentina/Buenos_Aires' }),
        t('replies:announce.failure.role_not_mentionable_publisher', {
          role: '<@&300000000000000001>',
          channel: '<#100000000000000001>',
        }),
        t('replies:announce.problem.body_too_long'),
      ];
      const preview = renderPreview(
        session,
        { problems, publishAt: Date.now() + 60_000 },
        t,
        'Asia/Taipei',
        Date.now(),
      );
      expect(fitsMessageLimits(preview.components)).toBe(true);
    },
  );
});
