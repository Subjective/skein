// A file's language for the code editor: Lezer grammars by file name, from @codemirror/language-data, each loaded
// the first time a file needs it (one small chunk per language).
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { LanguageDescription, type LanguageSupport } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { highlightCode } from '@lezer/highlight';
import { langOfFence, type Tok } from '../../views/tools/highlight';
import { codeClasses } from './theme';

const loaded = new Map<string, Promise<LanguageSupport | null>>();
/** Grammars already loaded, to use at once (a chat code block draws coloured on its first paint). */
const ready = new Map<string, LanguageSupport | null>();
function load(d: LanguageDescription): Promise<LanguageSupport | null> {
  let p = loaded.get(d.name);
  if (!p) { p = d.load().catch(() => null).then(s => { ready.set(d.name, s); return s; }); loaded.set(d.name, p); }
  return p;
}
/** Extra names language-data does not know, as Skein's badges do (views/tools/highlight.ts). */
const ALIAS: Record<string, string> = { '.bashrc': 'x.sh', '.zshrc': 'x.sh', '.profile': 'x.sh', vimrc: 'x.vim', '.vimrc': 'x.vim', '.gitignore': 'x.properties', '.npmrc': 'x.properties', '.editorconfig': 'x.properties', 'pnpm-lock.yaml': 'x.yaml' };

export function languageFor(path: string): Promise<LanguageSupport | null> {
  const name = path.replace(/^.*[\\/]/, '');
  const d = LanguageDescription.matchFilename(languages, ALIAS[name.toLowerCase()] || (name.toLowerCase().startsWith('.env') ? 'x.properties' : name));
  if (!d) return Promise.resolve(null);
  if (d.name === 'Markdown') return Promise.resolve(markdownLang());
  return load(d);
}

/** A code fence's grammar from its info string (`python`, `py`, `tsx`, `console`), the names chat replies know
 *  (views/tools/highlight.ts) included. Null for one neither knows. */
export function fenceLanguage(info: string): LanguageDescription | null {
  const n = info.trim().split(/[\s{]/)[0];
  if (!n) return null;
  return LanguageDescription.matchLanguageName(languages, n) ?? LanguageDescription.matchFilename(languages, `x.${n.toLowerCase()}`)
    ?? LanguageDescription.matchLanguageName(languages, langOfFence(n)?.name ?? '');
}

/** Markdown with GFM, its fenced code highlighted in the fence's own language (Source and Preview alike). */
export const markdownLang = () => markdown({ base: markdownLanguage, codeLanguages: fenceLanguage });

/** A fence's code split into lines of sx-* tokens by its grammar (theme.ts codeClasses), as chat code blocks draw it.
 *  `now` is the tokens if the grammar is loaded already, else undefined; `later` loads it. Null: no grammar for it. */
export function fenceTokens(info: string, code: string): { now?: Tok[][] | null; later: () => Promise<Tok[][] | null> } {
  const d = fenceLanguage(info);
  if (!d) return { now: null, later: async () => null };
  if (d.name === 'Markdown' && !ready.has(d.name)) ready.set(d.name, markdownLang());   // with its own fences coloured
  const draw = (s: LanguageSupport | null) => {
    if (!s) return null;
    const lines: Tok[][] = [[]];
    highlightCode(code, s.language.parser.parse(code), codeClasses, (text, cls) => lines[lines.length - 1].push([cls, text]), () => lines.push([]));
    return lines;
  };
  return { now: ready.has(d.name) ? draw(ready.get(d.name)!) : undefined, later: () => load(d).then(draw) };
}
