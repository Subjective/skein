// Questions the agent asks (Claude Code's AskUserQuestion, Codex's requestUserInput): how an answer reads, for the
// harness and for the transcript.
import type { Question, QuestionAnswer } from './types';

/** One answer in words: the options picked, then what was typed. null when it was skipped (or left empty). */
export function answerWords(q: Question, a: QuestionAnswer | undefined): string[] | null {
  if (!a) return null;
  const w = [...a.picks.flatMap(i => (q.options[i] ? [q.options[i].label] : [])), ...(a.text?.trim() ? [a.text.trim()] : [])];
  return w.length ? w : null;
}

/** The transcript's line once questions are answered: the answer to one question, or a block with each question's
 *  answer. A secret answer (Codex's isSecret) isn't shown. */
export function answeredNote(qs: Question[], as: QuestionAnswer[]): { text: string; title?: string; icon: 'ask' } {
  const words = qs.map((q, i) => answerWords(q, as[i]));
  const n = words.filter(Boolean).length;
  if (!n) return { text: qs.length > 1 ? 'Skipped the questions' : 'Skipped the question', icon: 'ask' };
  const shown = (q: Question, w: string[]) => (q.secret ? '••••••' : w.join(', '));
  if (qs.length === 1) return { text: `Answered: ${shown(qs[0], words[0]!)}`, icon: 'ask' };
  return {
    title: n < qs.length ? `Answered ${n} of ${qs.length} questions` : `Answered ${qs.length} questions`,
    icon: 'ask',
    text: qs.map((q, i) => `- **${q.header || q.text}** ${words[i] ? shown(q, words[i]!) : '*skipped*'}`).join('\n'),
  };
}
