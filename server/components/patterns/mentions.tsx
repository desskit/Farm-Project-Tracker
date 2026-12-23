'use client';
/** Tagging people with @: a text box that offers names, and text that shows them. */
import { useId, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react';
import { mentionQuery, splitMentions, type Mentionable } from '@/lib/domain/mentions';
import { Textarea } from '@/components/ui';
import s from './mentions.module.css';

/** A note or reply with its tags picked out; ones for `me` stand out more. */
export function MentionText({ body, people, me }: { body: string; people: Mentionable[]; me?: string }) {
  return (
    <>
      {splitMentions(body, people).map((p, i) =>
        p.ids ? <span key={i} className={`${s.tag} ${me && p.ids.includes(me) ? s.me : ''}`}>{p.text}</span> : p.text,
      )}
    </>
  );
}

/**
 * A textarea that offers matching names after an "@", wherever the cursor is.
 * Tap a name, or use the arrow keys and Enter; Esc puts the list away.
 */
export function MentionTextarea({
  value, onValue, people, ...rest
}: { value: string; onValue: (v: string) => void; people: Mentionable[] } & Omit<ComponentProps<'textarea'>, 'value' | 'onChange'>) {
  const wrap = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [picked, setPicked] = useState(0);
  const [closed, setClosed] = useState(false);

  const before = value.slice(0, caret);
  const q = closed ? null : mentionQuery(before);
  const matches = q == null ? [] : people.filter((p) => p.name.toLowerCase().startsWith(q.toLowerCase()) && p.name.toLowerCase() !== q.toLowerCase()).slice(0, 6);
  const active = Math.min(picked, matches.length - 1);

  function choose(p: Mentionable) {
    const start = caret - (q?.length ?? 0);
    const after = value.slice(caret);
    const at = start + p.name.length + 1;
    onValue(value.slice(0, start) + p.name + (after.startsWith(' ') ? '' : ' ') + after);
    setCaret(at);
    // Once React has put the new text in, carry on typing after the name.
    requestAnimationFrame(() => {
      const el = wrap.current?.querySelector('textarea');
      el?.focus();
      el?.setSelectionRange(at, at);
    });
  }

  function onKeyDown(e: KeyboardEvent) {
    if (!matches.length || e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setPicked((active + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
    // After a space Enter means a new line: the name may already be finished.
    else if (e.key === 'Enter' && !q?.endsWith(' ')) choose(matches[active]);
    else if (e.key === 'Escape') setClosed(true);
    else return;
    e.preventDefault();
  }

  return (
    <div className={s.wrap} ref={wrap}>
      <Textarea
        {...rest}
        value={value}
        onChange={(e) => {
          onValue(e.target.value);
          setCaret(e.target.selectionStart);
          setPicked(0);
          setClosed(false);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={onKeyDown}
        aria-autocomplete="list"
        aria-controls={matches.length ? listId : undefined}
        aria-activedescendant={matches.length ? `${listId}-${active}` : undefined}
      />
      {matches.length > 0 && (
        <div className={s.names} role="listbox" id={listId} aria-label="People to tag">
          {matches.map((p, i) => (
            <button
              key={p.id}
              id={`${listId}-${i}`}
              type="button"
              role="option"
              aria-selected={i === active}
              tabIndex={-1}
              className={s.name}
              onMouseDown={(e) => e.preventDefault()} // keep the phone keyboard up
              onClick={() => choose(p)}
            >
              @{p.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
