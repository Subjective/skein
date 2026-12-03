import { describe, expect, it } from 'vitest';
import { imageTarget } from './images';

const base = { machine: 'm', dir: '/p/docs', root: '/p' };
describe('imageTarget', () => {
  it('loads a web address or data URL as it is', () => {
    expect(imageTarget('https://x.com/a.png', base)).toEqual({ url: 'https://x.com/a.png' });
    expect(imageTarget('data:image/png;base64,AA', base)).toEqual({ url: 'data:image/png;base64,AA' });
  });
  it('reads a path from the base: relative to its folder, a leading / from its root', () => {
    expect(imageTarget('shot.png', base)).toEqual({ machine: 'm', path: '/p/docs/shot.png' });
    expect(imageTarget('./img/a%20b.jpg?raw=1', base)).toEqual({ machine: 'm', path: '/p/docs/img/a b.jpg' });
    expect(imageTarget('/res/icon.svg', base)).toEqual({ machine: 'm', path: '/p/res/icon.svg' });
    expect(imageTarget('/abs/icon.png', { machine: 'm', dir: '/t' })).toEqual({ machine: 'm', path: '/abs/icon.png' });
    expect(imageTarget('~/a.png', base)).toEqual({ machine: 'm', path: '~/a.png' });
    expect(imageTarget('C:\\pics\\a.png', base)).toEqual({ machine: 'm', path: 'C:\\pics\\a.png' });
    expect(imageTarget('file:///C:/pics/a.png', base)).toEqual({ machine: 'm', path: 'C:/pics/a.png' });
  });
  it('is null for another scheme or a file that is not an image', () => {
    expect(imageTarget('ftp://x/a.png', base)).toBeNull();
    expect(imageTarget('notes.md', base)).toBeNull();
  });
});
