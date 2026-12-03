import { describe, expect, it } from 'vitest';

import {
  parseBahamutBoardPage,
  parseBahamutPage,
  readBahamutAttribute,
} from '../../../../src/infra/social-feed/platforms/bahamut-html';
import {
  bahamutBoard as board,
  bahamutFloor as floor,
  bahamutPager as pager,
  bahamutTopic as topic,
} from '../../../fixtures/social-feed/bahamut';

const BOARD = { kind: 'board', board: '12345' } as const;

/** A floor whose pieces the test wants to omit or alter. */
const rawFloor = (
  parts: {
    id?: string;
    author?: string;
    edit?: string;
    floor?: string;
    content?: string;
  } = {},
): string => `
<section id="post_${parts.id ?? '9'}">
${parts.floor ?? '<a class="floor" data-floor="2">2</a>'}
${parts.author ?? '<a class="userid" href="//home">writer</a>'}
${parts.edit ?? '<a class="edittime" data-mtime="2026-10-16 20:31:55">x</a>'}
<article>${parts.content ?? '<div class="c-article__content">body</div>'}</article></section>`;

describe('readBahamutAttribute', () => {
  it('reads double and single quoted values, decodes entities and ignores look-alike names', () => {
    expect(readBahamutAttribute('<a href="x?a=1&amp;b=2">', 'href')).toBe('x?a=1&b=2');
    expect(readBahamutAttribute("<a href='single'>", 'href')).toBe('single');
    expect(readBahamutAttribute('<a data-href="no">', 'href')).toBeUndefined();
    expect(readBahamutAttribute('<a>', 'href')).toBeUndefined();
  });
});

describe('parseBahamutPage content and media', () => {
  it('keeps only https media, resolves relative sources and classifies videos', () => {
    const html = floor(
      '5',
      [
        '<img src="/relative/pic.png">',
        '<img data-src="https://cdn.invalid/lazy.png" src="https://cdn.invalid/placeholder.png">',
        '<video src="https://cdn.invalid/clip.mp4"></video>',
        '<img src="http://plain.invalid/insecure.png">',
        '<img src="https://[broken">',
        '<img alt="no source">',
      ].join(''),
      2,
    );
    expect(parseBahamutPage(html, '1/2').posts[0]?.media).toEqual([
      { kind: 'photo', url: 'https://forum.gamer.com.tw/relative/pic.png' },
      { kind: 'photo', url: 'https://cdn.invalid/lazy.png' },
      { kind: 'video', url: 'https://cdn.invalid/clip.mp4' },
    ]);
  });

  it('keeps nested markup inside the content div and stops at its closing tag', () => {
    const html = floor('5', '<div>one<div>two</div></div>three', 2);
    expect(parseBahamutPage(html, '1/2').posts[0]?.text).toBe('one\ntwo\nthree');
  });

  it('skips wrapper divs that come before the content div', () => {
    const html = rawFloor({
      content: '<div class="toolbar"></div><div class="c-article__content">after toolbar</div>',
    });
    expect(parseBahamutPage(html, '1/2').posts[0]?.text).toBe('after toolbar');
  });

  it('accepts a content div whose class list has other classes', () => {
    const html = rawFloor({
      content: '<div class="editor c-article__content">styled</div>',
    });
    expect(parseBahamutPage(html, '1/2').posts[0]?.text).toBe('styled');
  });

  it('removes script and style blocks from the text', () => {
    const html = floor('5', 'A<style>p{}</style><script>alert(1)</script>B', 2);
    expect(parseBahamutPage(html, '1/2').posts[0]?.text).toBe('AB');
  });

  it('parses the timestamp in the forum time zone and builds the permalink from the board', () => {
    const [post] = parseBahamutPage(floor('5', 'x', 2), '777/3047').posts;
    expect(post).toMatchObject({
      createdTimestamp: Date.parse('2026-10-16T20:31:55+08:00') / 1000,
      url: 'https://forum.gamer.com.tw/Co.php?bsn=777&sn=5',
      isRepost: false,
    });
  });

  it('leaves the floor number unset when the marker is missing or not numeric', () => {
    const noMarker = parseBahamutPage(rawFloor({ floor: '' }), '1/2').posts[0]!;
    expect(noMarker).not.toHaveProperty('floorNumber');
    expect(noMarker.isReply).toBe(true);
    const text = parseBahamutPage(
      rawFloor({ floor: '<a class="floor" data-floor="top">top</a>' }),
      '1/2',
    ).posts[0]!;
    expect(text).not.toHaveProperty('floorNumber');
    const divFloor = parseBahamutPage(
      rawFloor({ floor: '<div class="floor" data-floor="1">1</div>' }),
      '1/2',
    ).posts[0]!;
    expect(divFloor).toMatchObject({ floorNumber: 1, isReply: false });
  });
});

describe('parseBahamutPage rejects pages it cannot trust', () => {
  it.each([
    ['no content div', rawFloor({ content: '<p>no wrapper</p>' })],
    ['an unclosed content div', rawFloor({ content: '<div class="c-article__content">open' })],
    ['no author link', rawFloor({ author: '' })],
    ['no edit time', rawFloor({ edit: '' })],
    [
      'a malformed edit time',
      rawFloor({ edit: '<a class="edittime" data-mtime="yesterday">x</a>' }),
    ],
    ['an edit time without data', rawFloor({ edit: '<a class="edittime">x</a>' })],
  ])('throws for %s', (_name, html) => {
    expect(() => parseBahamutPage(html, '1/2')).toThrow('Unrecognized Bahamut floor');
  });

  it('throws for a page without any floor', () => {
    expect(() => parseBahamutPage('<p>empty</p>', '1/2')).toThrow('No recognizable Bahamut floors');
  });

  it('throws when the pager claims an implausible page count', () => {
    const html = floor('5', 'x', 2) + pager(100_001);
    expect(() => parseBahamutPage(html, '1/2')).toThrow('Invalid page count');
  });
});

describe('parseBahamutPage pager and deletions', () => {
  it('takes the highest page from page links and the current page marker', () => {
    const html =
      floor('5', 'x', 2) +
      '<p class="BH-pagebtnA"><a href="?bsn=1&amp;page=3">3</a><a href="?page=12&bsn=1">12</a><b class="pagenow">15</b></p>';
    expect(parseBahamutPage(html, '1/2').lastPage).toBe(15);
  });

  it('defaults to one page when the pager is absent', () => {
    expect(parseBahamutPage(floor('5', 'x', 2), '1/2').lastPage).toBe(1);
  });

  it('lists explicitly deleted floors and ignores unmarked or malformed ones', () => {
    const html = [
      '<section id="disable_10"><div class="c-disable"><div class="floor" data-floor="3">3</div></div></section>',
      '<section id="disable_11"><div class="note" data-floor="4">4</div></section>',
      '<section id="disable_12"><div class="c-disable"><div class="floor" data-floor="0">0</div></div></section>',
      '<section id="disable_13"><div class="c-disable">no floor</div></section>',
    ].join('');
    expect(parseBahamutPage(html, '1/2')).toEqual({
      posts: [],
      deletedFloors: [{ id: '10', floorNumber: 3 }],
      lastPage: 1,
    });
  });
});

describe('parseBahamutBoardPage', () => {
  const html = (rows: string) => board(rows, 4);

  it('reports the pager size and marks sticky topics', () => {
    const parsed = parseBahamutBoardPage(html(topic('9', { sticky: true }) + topic('8')), BOARD);
    expect(parsed.lastPage).toBe(4);
    expect(parsed.topics.map((entry) => [entry.id, entry.sticky])).toEqual([
      ['9', true],
      ['8', false],
    ]);
  });

  it('keeps one entry per topic when a topic appears twice', () => {
    const parsed = parseBahamutBoardPage(
      html(topic('9', { title: 'First' }) + topic('9', { title: 'Second' })),
      BOARD,
    );
    expect(parsed.topics).toEqual([{ id: '9', title: 'Second', sticky: false }]);
  });

  it('keeps a topic without a category marker when filtering by subboard', () => {
    const noCategory = topic('9').replace(/ data-subbsn="3"/, '');
    const parsed = parseBahamutBoardPage(html(noCategory), { ...BOARD, subboard: '7' });
    expect(parsed.topics.map((entry) => entry.id)).toEqual(['9']);
  });

  it('skips rows without a title link and links to other pages or hosts', () => {
    const plain = '<tr class="b-list__row"><td>no title</td></tr>';
    const wrongPath = topic('8').replaceAll('C.php', 'Z.php');
    const otherHost = topic('7').replaceAll('C.php?', 'https://evil.invalid/C.php?');
    const notARow = '<tr class="other"><td>x</td></tr>';
    const parsed = parseBahamutBoardPage(
      html(plain + wrongPath + otherHost + notARow + topic('6')),
      BOARD,
    );
    expect(parsed.topics.map((entry) => entry.id)).toEqual(['6']);
  });

  it.each([
    [
      'a missing permalink',
      '<tr class="b-list__row"><td><p class="b-list__main__title">No link</p></td></tr>',
      'permalink',
    ],
    ['a non numeric id', topic('abc'), 'Invalid topic ID'],
    ['a zero id', topic('0'), 'Invalid topic ID'],
    ['an unterminated title', topic('9').replace('</p>', ''), 'Unterminated topic title'],
  ])('fails closed on %s', (_name, row, message) => {
    expect(() => parseBahamutBoardPage(html(row), BOARD)).toThrow(message);
  });

  it('refuses a list ordering select that is missing', () => {
    expect(() => parseBahamutBoardPage('<table class="b-list"></table>', BOARD)).toThrow(
      'Board is not ordered by thread creation',
    );
  });

  it('reads an anchor title as well as a paragraph title', () => {
    const row =
      '<tr class="b-list__row"><td><a class="b-list__main__title" href="C.php?bsn=12345&amp;snA=33">Anchor title</a></td></tr>';
    expect(parseBahamutBoardPage(html(row), BOARD).topics).toEqual([
      { id: '33', title: 'Anchor title', sticky: false },
    ]);
  });
});
