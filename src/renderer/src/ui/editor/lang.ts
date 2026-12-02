// A file's language for the code editor: Lezer grammars by file name, from @codemirror/language-data, each loaded
// the first time a file needs it (one small chunk per language).
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { LanguageDescription, type LanguageSupport } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { langOfFence } from '../../views/tools/highlight';

const loaded = new Map<string, Promise<LanguageSupport | null>>();
/** Extra names language-data does not know, as Skein's badges do (views/tools/highlight.ts). */
const ALIAS: Record<string, string> = { '.bashrc': 'x.sh', '.zshrc': 'x.sh', '.profile': 'x.sh', vimrc: 'x.vim', '.vimrc': 'x.vim', '.gitignore': 'x.properties', '.npmrc': 'x.properties', '.editorconfig': 'x.properties', 'pnpm-lock.yaml': 'x.yaml' };

export function languageFor(path: string): Promise<LanguageSupport | null> {
  const name = path.replace(/^.*[\\/]/, '');
  const d = LanguageDescription.matchFilename(languages, ALIAS[name.toLowerCase()] || (name.toLowerCase().startsWith('.env') ? 'x.properties' : name));
  if (!d) return Promise.resolve(null);
  if (d.name === 'Markdown') return Promise.resolve(markdownLang());
  let p = loaded.get(d.name);
  if (!p) { p = d.load().catch(() => null); loaded.set(d.name, p); }
  return p;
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
