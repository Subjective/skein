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

const html = (md: string) => renderToStaticMarkup(createElement(Markdown, { text: md }));

describe('GFM blocks', () => {
  it('nest lists and keep an ordered list numbered by its own items', () => {
    const h = html('1. one\n2. two\n   - a\n   - b\n3. three');
    expect(h).toMatch(/^<ol><li data-ml="0-0"[^>]*><p>one<\/p><\/li><li data-ml="1-1"[^>]*><p>two<\/p><ul><li data-ml="2-2"/);
    expect(h.match(/<li/g)).toHaveLength(5);
  });
  it('draw task boxes, strikethrough and bold italics', () => {
    const h = html('- [x] done ~~gone~~\n- [ ] todo ***both***');
    expect(h).toContain('class="task done"');
    expect(h).toContain('aria-label="Not done"');
    expect(h).toContain('<s>gone</s>');
    expect(h).toContain('<i><b>both</b></i>');
  });
  it('nest quotes, keep a line break as written, and draw a rule', () => {
    const h = html('> a\n> b\n>\n> > c\n\n---');
    expect(h).toBe('<blockquote data-ml="0-3"><p data-ml="0-1">a<br/>b</p><blockquote data-ml="3-3"><p data-ml="3-3">c</p></blockquote></blockquote><hr data-ml="5-5"/>');
  });
  it('scale headings by level', () => {
    expect(html('# A\n## B\n### C')).toBe('<h1 data-ml="0-0">A</h1><h2 data-ml="1-1">B</h2><h3 data-ml="2-2">C</h3>');
  });
  it('label a fence with its language, colour it, and keep the code alone in pre', () => {
    const h = html('```python\nx = "y"\n```');
    expect(h).toContain('data-lang="Python"');
    expect(h).toMatch(/<pre class="out code" data-ml="0-2" data-fence="">x = <span class="sx-s">&quot;y&quot;<\/span><\/pre>/);
    expect(html('- item\n\n  ```\n  a\n    b\n  ```')).toContain('>a\n  b</pre>');
  });
  it('show HTML and reference links as written', () => {
    expect(html('<div>x</div>')).toContain('&lt;div&gt;x&lt;/div&gt;');
    expect(html('Owl.[^1]')).toBe('<p data-ml="0-0">Owl.[^1]</p>');
  });
  it('keep each table cell in its column, empty ones too', () => {
    const cells = (md: string) => [...html(md).matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map(r => [...r[1].matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map(c => c[1]));
    expect(cells('|   | A | B |\n|---|---|---|\n| x | 1 | 2 |')).toEqual([['', 'A', 'B'], ['x', '1', '2']]);
    expect(cells('| a | b | c |\n|--|--|--|\n| | | 3 |\n| 1 | |')).toEqual([['a', 'b', 'c'], ['', '', '3'], ['1', '', '']]);
    expect(cells('a | b\n--|--\n | 2')).toEqual([['a', 'b'], ['2', '']]);
    expect(cells('| a | b |\n|--|--|\n| `x \\| y` | z |')).toEqual([['a', 'b'], ['<code>x | y</code>', 'z']]);
  });
  it('lead a link to a file with its icon, not a web link', () => {
    expect(html('[App.tsx](src/App.tsx#L5)')).toMatch(/<a class="clink f"[^>]*><svg class="fi"/);
    expect(html('[docs](https://a.io)')).toMatch(/<a class="clink" [^>]*>docs<\/a>/);
  });
});

describe('spaces', () => {
  it('keep the space after a mark at the start of a line', () => {
    expect(html('~~0~~ 1')).toBe('<p data-ml="0-0"><s>0</s> 1</p>');
    expect(html('> **Paid:** One\n> **Due:** Two')).toBe('<blockquote data-ml="0-1"><p data-ml="0-1"><b>Paid:</b> One<br/><b>Due:</b> Two</p></blockquote>');
  });
});

describe('mermaid fences', () => {
  const html = (md: string) => renderToStaticMarkup(createElement(Markdown, { text: md }));
  it('draw as a diagram once the fence is closed, marked with the whole fence as its source', () => {
    expect(html('Look:\n\n```mermaid\nflowchart LR\n  A --> B\n```')).toMatch(/<div class="cblk mmd" data-ml="2-5">/);
  });
  it('stay code while a reply is still writing the fence', () => {
    const h = html('```mermaid\nflowchart LR\n  A -->');
    expect(h).not.toContain('mmd');
    expect(h).toContain('<pre class="out code"');
  });
});
