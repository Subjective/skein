// One chunk, loaded by useTerminal on the first shell or harness TUI. The terminal cache,
// disposal and scrollback APIs can be used without loading xterm in a chat-only window.
export { Terminal } from '@xterm/xterm';
export { FitAddon } from '@xterm/addon-fit';
export { WebglAddon } from '@xterm/addon-webgl';
export { ImageAddon } from '@xterm/addon-image';
export { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
