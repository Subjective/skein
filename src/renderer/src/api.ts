// The bridge to the main process (src/preload). Electron's build omits the browser demo data entirely.
import type { SkeinBridge } from '@shared/api';

declare global { interface Window { skein?: SkeinBridge } }
declare const __SKEIN_DESKTOP__: boolean;

export const inElectron = (typeof __SKEIN_DESKTOP__ !== 'undefined' && __SKEIN_DESKTOP__)
  || (typeof window !== 'undefined' && !!window.skein);
export const api: SkeinBridge = inElectron
  ? window.skein!
  : (await import('./dev/fakeApi')).fakeApi;
