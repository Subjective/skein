// Questions the agent asks (Claude Code's AskUserQuestion, Codex's requestUserInput), on the composer's top edge as
// Cursor shows them: one question at a time with ‹ 2 of 3 › to step through them, its options as rows (a number to
// pick each; boxes to tick when several can be picked), and a last row to type an answer of your own. Skip passes
// over one question, Skip all over every one; Submit sends what was answered. A question the harness asks while
// another waits shows after it.
// Keys (a List, VIM-MODEL "Questions"): j / k move over the rows (past the last: the composer; past the first: the
// trays above or the thread); 1-9 pick an option (as a click: on to the next question, never sending); enter picks the row and goes on (Submit on the last question);
// space picks (ticks) without going on; i / a / o, or enter on the last row, type your own answer (enter goes on, esc
// back to the rows); h / l (tab / shift-tab) the previous / next question; s skips this one, S all of them; mod-enter
// submits now; esc gives the keys back to the composer.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ApprovalRequest, Question, QuestionAnswer } from '@shared/types';
import { registerTab } from '../../input/surfaces';
import { Button, Checkbox, cx, Icon, IconButton } from '../../ui/primitives';
import { VimField, type VimFieldHandle } from '../../ui/VimField';
import { animate, MOTION } from '../../ui/motion';

/** What has been answered so far, per question: kept while the request waits, so leaving the tab keeps it. */
interface Draft { at: number; picks: number[][]; text: string[]; other: boolean[] }
const drafts = new Map<string, Draft>();
const draftOf = (r: ApprovalRequest): Draft => {
  let d = drafts.get(r.requestId);
  if (!d) { const n = r.questions?.length ?? 0; d = { at: 0, picks: Array.from({ length: n }, () => []), text: Array(n).fill(''), other: Array(n).fill(false) }; drafts.set(r.requestId, d); }
  return d;
};
/** One question's answer: its picks, and what was typed while that row is chosen. null when it has neither. */
const answerOf = (d: Draft, i: number): QuestionAnswer => {
  const text = d.other[i] ? d.text[i].trim() : '';
  return d.picks[i].length || text ? { picks: [...d.picks[i]], ...(text ? { text } : {}) } : null;
};

export interface QuestionTrayProps {
  tabId: string;
  req: ApprovalRequest;
  /** The rows have the keys. */
  cursor: boolean;
  onCursor(on: boolean): void;
  /** j past the last row, esc (back to the composer); k past the first (the trays above, or the thread). */
  onLeaveDown(): void;
  onLeaveUp(): void;
  /** Send the answers, one per question (null: skipped); null skips them all. */
  onAnswer(answers: QuestionAnswer[] | null): void;
}

export function QuestionTray(p: QuestionTrayProps) {
  const qs: Question[] = p.req.questions ?? [];
  const d = draftOf(p.req);
  const [, redraw] = useState(0);
  const set = (f: (d: Draft) => void) => { f(d); redraw(n => n + 1); };
  const at = Math.min(d.at, qs.length - 1), q = qs[at];
  const rows = q.options.length + (q.other ? 1 : 0), otherRow = q.other ? q.options.length : -1;
  const [row, setRow] = useState(0);
  const [typing, setTyping] = useState(false);
  const box = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null), field = useRef<VimFieldHandle>(null);
  const props = useRef(p); props.current = p;
  const pend = useRef('');
  const last = at === qs.length - 1;
  const answered = (i: number) => !!answerOf(d, i);

  const go = (to: number) => {
    if (to < 0 || to >= qs.length || to === at) return;
    set(x => { x.at = to; });
    setRow(Math.max(0, qs[to].options.length ? (qs[to].multi ? 0 : Math.max(0, d.picks[to][0] ?? (d.other[to] ? qs[to].options.length : 0))) : 0));
    setTyping(false);
  };
  const submit = () => { drafts.delete(p.req.requestId); p.onAnswer(qs.map((_, i) => answerOf(d, i))); };
  /** On to the next question, or send on the last. */
  const onward = () => { if (last) submit(); else go(at + 1); };
  const skip = () => { set(x => { x.picks[at] = []; x.other[at] = false; }); onward(); };
  const skipAll = () => { drafts.delete(p.req.requestId); p.onAnswer(null); };

  /** Choose option i: one of a single-choice question (and go on with `next`), or tick / untick it. */
  const pick = (i: number, next: boolean) => {
    if (i === otherRow) { setRow(i); type(); return; }
    if (!q.options[i]) return;
    setRow(i);
    if (q.multi) { set(x => { const s = x.picks[at]; x.picks[at] = s.includes(i) ? s.filter(v => v !== i) : [...s, i].sort((a, b) => a - b); }); return; }
    set(x => { x.picks[at] = [i]; x.other[at] = false; });
    if (next) onward();
  };
  /** Type an answer of your own: the last row's field takes the keys. */
  /** `click`: the field was clicked, and focuses itself. */
  const type = (click = false) => {
    if (otherRow < 0) return;
    setRow(otherRow); setTyping(true);
    if (!q.multi) set(x => { x.picks[at] = []; x.other[at] = true; });
    else set(x => { x.other[at] = true; });
    if (!click) field.current?.focus(true);   // now: keys typed straight after i go into it
  };
  const stopTyping = (to?: number) => {
    setTyping(false);
    (document.activeElement as HTMLElement | null)?.blur();
    if (to != null) setRow(Math.max(0, Math.min(rows - 1, to)));
    props.current.onCursor(true);
  };

  // the keys, while the rows have them (the field below takes them while you type)
  const on = p.cursor && !typing;
  useEffect(() => {
    if (!on) return;
    return registerTab(p.tabId, {
      kind: 'list',
      mode: () => 'NORMAL',
      key: k => {
        const pending = pend.current; pend.current = '';
        if (/^[1-9]$/.test(k)) { const i = +k - 1; if (i < q.options.length) pick(i, !q.multi && !last); return true; }   // as a click: never sends by itself
        switch (k) {
          case 'j': case 'down': if (row >= rows - 1) props.current.onLeaveDown(); else setRow(row + 1); return true;
          case 'k': case 'up': if (row <= 0) props.current.onLeaveUp(); else setRow(row - 1); return true;
          case 'g': if (pending === 'g') { setRow(0); return true; } pend.current = 'g'; return true;
          case 'G': setRow(rows - 1); return true;
          case 'h': case 'left': case 'shift-tab': go(at - 1); return true;
          case 'l': case 'right': case 'tab': go(at + 1); return true;
          case 'space': case 'x': if (row === otherRow) type(); else pick(row, false); return true;
          case 'enter':
            if (row === otherRow) { type(); return true; }
            if (q.multi) { if (answered(at)) onward(); else pick(row, false); return true; }
            pick(row, true); return true;
          case 'i': case 'a': case 'o': case 'c': type(); return true;
          case 's': skip(); return true;
          case 'S': skipAll(); return true;
          case 'mod-enter': case 'ctrl-enter': submit(); return true;
          case 'esc': props.current.onLeaveDown(); return true;
          default: return false;
        }
      },
    });
  }, [on, p.tabId, row, at, rows]); // eslint-disable-line react-hooks/exhaustive-deps
  // the keys came back to the rows (k from the composer): a field left focused gives them up
  useEffect(() => { if (p.cursor && !typing && document.activeElement === field.current?.el()) (document.activeElement as HTMLElement).blur(); }, [p.cursor, typing]);

  // The tray grows out of the composer's top edge as it comes, and eases to each question's height; the question
  // itself slides in from the side it was stepped to.
  const was = useRef({ h: 0, at });
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const to = el.offsetHeight, from = was.current.h || 0, dir = Math.sign(at - was.current.at);
    if (from !== to) animate(el, [{ height: `${from || Math.min(to, 40)}px` }, { height: `${to}px` }], MOTION.base);
    if (dir) animate(body.current, [{ opacity: 0, transform: `translateX(${dir * 14}px)` }, { opacity: 1, transform: 'none' }], MOTION.base);
    was.current = { h: to, at };
  }, [at, p.req.requestId]);

  const kb = p.cursor || typing;
  const nOk = qs.filter((_, i) => answered(i)).length;
  return (
    <div ref={box} className={cx('asktray', kb && 'kb')} role="group" aria-label={p.req.title} data-src={`ask:${p.req.requestId}`}
      onMouseDown={e => { if (!(e.target as Element).closest('textarea, button, .ask-other')) { e.preventDefault(); if (typing) stopTyping(); else p.onCursor(true); } }}>
      <div className="ask-h">
        <Icon name="ask" className="ask-ic" />
        <div className="ask-q" ref={body}>
          {(q.header || p.req.from) && <div className="ask-k">{[q.header, p.req.from].filter(Boolean).join(' · ')}{q.multi && <span className="ask-any">Pick any</span>}</div>}
          <div className="ask-t">{q.text}</div>
        </div>
        {qs.length > 1 && (
          <div className="ask-pg" aria-label={`Question ${at + 1} of ${qs.length}`}>
            <IconButton icon="chev" className="ask-prev" small label="Previous question" keys="h" disabled={at === 0} onMouseDown={e => e.preventDefault()} onClick={() => go(at - 1)} />
            <span className="ask-n">{at + 1} of {qs.length}</span>
            <IconButton icon="chev" small label="Next question" keys="l" disabled={last} onMouseDown={e => e.preventDefault()} onClick={() => go(at + 1)} />
          </div>
        )}
      </div>
      <div className="ask-opts" role={q.multi ? 'group' : 'radiogroup'} aria-label={q.text}>
        {q.options.map((o, i) => {
          const chosen = d.picks[at].includes(i);
          return (
            <div key={i} role={q.multi ? 'checkbox' : 'radio'} aria-checked={chosen} className={cx('ask-o', p.cursor && !typing && row === i && 'cur', chosen && 'on')}
              onMouseEnter={() => { if (!typing) setRow(i); }} onClick={() => { p.onCursor(true); pick(i, !q.multi && !last); }}>
              {q.multi ? <Checkbox on={chosen} label={o.label} onChange={() => pick(i, false)} /> : <span className="ask-b">{i + 1}</span>}
              <span className="ask-l"><span className="ask-lt">{o.label}</span>{o.description && <span className="ask-d">{o.description}</span>}</span>
              {!q.multi && <Icon name="check" className="ask-ok" />}
            </div>
          );
        })}
        {q.other && (
          <div className={cx('ask-o', 'ask-other', (p.cursor || typing) && row === otherRow && 'cur', d.other[at] && d.text[at].trim() && 'on', typing && 'typing')}
            onMouseEnter={() => { if (!typing) setRow(otherRow); }} onMouseDown={e => { const click = !!(e.target as Element).closest('textarea'); if (!click) e.preventDefault(); type(click); }}>
            {q.multi ? <Checkbox on={d.other[at] && !!d.text[at].trim()} label="Your own answer" onChange={v => (v ? type() : set(x => { x.other[at] = false; }))} />
              : q.options.length ? <span className="ask-b">{q.options.length + 1}</span> : <Icon name="pencil" className="ask-pen" />}
            <VimField key={`${p.req.requestId}:${at}`} ref={field} tabId={p.tabId} value={d.text[at]} className={cx('ask-f', q.secret && 'secret')} startMode="INSERT"
              placeholder={q.options.length ? 'Type your own answer' : 'Type your answer'} maxHeight={96}
              onChange={v => set(x => { x.text[at] = v; if (v.trim()) { x.other[at] = true; if (!q.multi) x.picks[at] = []; } })}
              onEnter={() => { stopTyping(); if (answered(at)) onward(); }}
              onLeave={() => stopTyping()} onLeaveUp={() => stopTyping(otherRow - 1)} onLeaveDown={() => { stopTyping(); props.current.onLeaveDown(); }} />
          </div>
        )}
      </div>
      <div className="ask-f-row">
        {qs.length > 1 && <Button small variant="ghost" className="ask-all" title="Skip every question · S" onMouseDown={e => e.preventDefault()} onClick={skipAll}>Skip all</Button>}
        <span className="sp" />
        <Button small title={last ? 'Send without answering this one · s' : 'Go on without answering · s'} onMouseDown={e => e.preventDefault()} onClick={skip}>Skip</Button>
        {last
          ? <Button small variant="primary" disabled={!answered(at) && !nOk} title="Send your answers · enter" onMouseDown={e => e.preventDefault()} onClick={submit}>Submit</Button>
          : <Button small variant="primary" disabled={!answered(at)} title="Next question · enter" onMouseDown={e => e.preventDefault()} onClick={() => go(at + 1)}>Next</Button>}
      </div>
    </div>
  );
}
