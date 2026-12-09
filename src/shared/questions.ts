// Questions the agent asks (Claude Code's AskUserQuestion, Codex's requestUserInput): how an answer reads, for the
// harness and for the transcript.
import type { Question, QuestionAnswer } from './types';

/** One answer in words: the options picked, then what was typed. null when it was skipped (or left empty). */
export function answerWords(q: Question, a: QuestionAnswer | undefined): string[] | null {
  if (!a) return null;
  const w = [...a.picks.flatMap(i => (q.options[i] ? [q.options[i].label] : [])), ...(a.text?.trim() ? [a.text.trim()] : [])];
  return w.length ? w : null;
}

/** The transcript's record once questions are answered: a block titled with how many were answered, each question
 *  in full with its answer under it (a skipped one says so). Skipping them all is one line. A secret answer (Codex's
 *  isSecret) isn't shown. */
export function answeredNote(qs: Question[], as: QuestionAnswer[]): { text: string; title?: string; icon: 'ask' } {
  const words = qs.map((q, i) => answerWords(q, as[i]));
  const n = words.filter(Boolean).length;
  if (!n) return { text: qs.length > 1 ? 'Skipped the questions' : 'Skipped the question', icon: 'ask' };
  const shown = (q: Question, w: string[]) => (q.secret ? '••••••' : w.join(', '));
  return {
    title: qs.length === 1 ? 'Answered 1 question' : n < qs.length ? `Answered ${n} of ${qs.length} questions` : `Answered ${qs.length} questions`,
    icon: 'ask',
    // the question, then (a hard break) its answer in bold, as one item
    text: qs.map((q, i) => `- ${q.text.replace(/\s+/g, ' ').trim()}  \n  ${words[i] ? `**${shown(q, words[i]!)}**` : '*Skipped*'}`).join('\n'),
  };
}
