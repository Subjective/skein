import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown, trimUrl } from './markdown';

/** The links a reply renders, as [text, href]. */
const links = (md: string) => [...renderToStaticMarkup(createElement(Markdown, { text: md })).matchAll(/<a class="clink" data-href="([^"]*)"[^>]*>(.*?)<\/a>/g)]
  .map(m => [m[2].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&'), m[1].replace(/&amp;/g, '&')]);

describe('bare URLs in a reply', () => {
  it('link localhost with a port, a path and a query with & and empty values', () => {
    for (const u of ['http://localhost:3020/d/stuff?ho=da&ha=sa', 'http://localhost:3020/d/stuff?ho=&ha=', 'http://127.0.0.1:8080/', 'https://example.com/a/b#frag'])
      expect(links(`Open ${u} now`)).toEqual([[u, u]]);
  });
  it('leave trailing punctuation and an unmatched closing paren to the sentence', () => {
    expect(links('It runs at http://localhost:3020.')).toEqual([['http://localhost:3020', 'http://localhost:3020']]);
    expect(links('(see https://example.com/x), then "https://a.io/b"!')).toEqual([['https://example.com/x', 'https://example.com/x'], ['https://a.io/b', 'https://a.io/b']]);
    expect(links('https://en.wikipedia.org/wiki/Knot_(mathematics)')).toEqual([['https://en.wikipedia.org/wiki/Knot_(mathematics)', 'https://en.wikipedia.org/wiki/Knot_(mathematics)']]);
  });
  it('link www. and <autolinks>, in bold, lists and tables', () => {
    expect(links('Try www.example.com.')).toEqual([['www.example.com', 'https://www.example.com']]);
    expect(links('<https://example.com/x?a=1&b=2>')).toEqual([['https://example.com/x?a=1&b=2', 'https://example.com/x?a=1&b=2']]);
    expect(links('- **https://example.com/a**\n\n| a |\n|---|\n| http://localhost:5173 |')).toEqual([['https://example.com/a', 'https://example.com/a'], ['http://localhost:5173', 'http://localhost:5173']]);
  });
  it('keep URLs in inline code and fenced code as code', () => {
    expect(links('Run `curl http://localhost:3020/x`')).toEqual([]);
    expect(links('```\nhttp://localhost:3020\n```')).toEqual([]);
  });
  it('do not link a malformed scheme or a URL inside a word', () => {
    expect(links('http:/localhost:3020/d')).toEqual([]);
    expect(links('xhttp://a.com and user@www.a.com')).toEqual([]);
  });
});

describe('Markdown links', () => {
  it('render their label, with a URL label not nested', () => {
    expect(links('[the docs](https://example.com/skein) and [https://a.io](https://a.io)')).toEqual([['the docs', 'https://example.com/skein'], ['https://a.io', 'https://a.io']]);
  });
  it('keep one level of parentheses in the href', () => {
    expect(links('[Knot](https://en.wikipedia.org/wiki/Knot_(mathematics)).')).toEqual([['Knot', 'https://en.wikipedia.org/wiki/Knot_(mathematics)']]);
  });
});

describe('trimUrl', () => {
  it('cuts sentence punctuation only', () => {
    expect(trimUrl('https://a.io/x?y=1&z=;')).toBe('https://a.io/x?y=1&z=');
    expect(trimUrl('https://a.io/(b)')).toBe('https://a.io/(b)');
    expect(trimUrl('https://a.io/b)')).toBe('https://a.io/b');
  });
});
