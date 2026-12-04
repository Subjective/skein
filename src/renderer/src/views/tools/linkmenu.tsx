// A web link's right-click menu (a reply, a Markdown preview, a terminal): open it in a Skein browser tab or in the
// system's default browser. A plain click still opens the default browser; shift-enter / O in a reader (or a
// modifier click) opens a tab, as it opens a file in a new split.
import { api } from '../../api';
import * as A from '../../state/actions';
import type { Tab } from '../../state/layout';
import { openLayer } from '../../state/store';
import { Menu, type MenuItem } from '../../ui/Menu';
import { Icon } from '../../ui/primitives';
import { openTool } from './open';

type Where = 'tab' | 'os';

/** The link in a new Browser tab beside `from` (for an SSH thread, localhost is that machine's). */
export const openInTab = (url: string, from: Tab = A.currentTab()) => openTool('browser', from, url);

/** Open `url` here (a Browser tab) or in the default browser. */
export function openLink(url: string, where: Where, from?: Tab) {
  if (where === 'tab') openInTab(url, from); else void api.app.openExternal(url);
}

/** The menu at the pointer (or under a link the keyboard is on). */
export function openLinkMenu(url: string, at: DOMRect, from?: Tab) {
  const items: MenuItem<Where>[] = [
    { label: 'New tab', icon: <Icon name="newtab" />, data: 'tab' },
    { label: 'Default browser', icon: <Icon name="external" />, data: 'os' },
  ];
  openLayer(close => <Menu<Where> anchor={at} place="bottom-start" width={200} className="link-menu" items={items} onClose={close}
    onPick={it => { if (it.data) openLink(url, it.data, from); }} />);
}

/** A web page's address (the only kind a Browser tab opens). */
export const webUrl = (u: string) => /^https?:\/\//i.test(u);
