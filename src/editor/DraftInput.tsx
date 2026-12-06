import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import { useTypingGrace } from './typingGrace';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'onBlur' | 'onKeyDown'> & {
  value: string;
  /** Apply a draft. Return the value as stored, or null when the draft isn't valid yet (it then waits for more typing). */
  onApply: (draft: string) => string | null;
  onEditEnd?: () => void;
};

/**
 * A typed text field that applies itself once typing pauses (TYPING_GRACE_MS), and again on Enter or leaving the field.
 * The draft stays in the box while the person types, even when the stored value comes back normalised. A change from
 * elsewhere replaces the draft. Leaving with an invalid draft shows the stored value; Escape restores the value from
 * before this edit.
 */
export function DraftInput({ value, onApply, onEditEnd, ...props }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const grace = useTypingGrace();
  const apply = useRef(onApply);
  apply.current = onApply;
  const edit = useRef<{ before: string; applied: string | null } | null>(null);
  const escaped = useRef(false);

  useEffect(() => {
    const current = edit.current;
    if (!current || value === (current.applied ?? current.before)) return;
    grace.cancel();
    edit.current = null;
    setDraft(null);
  }, [value, grace]);

  const applyDraft = (text: string) => {
    const current = edit.current;
    if (!current || text === (current.applied ?? current.before)) return;
    const stored = apply.current(text);
    if (stored !== null) current.applied = stored;
  };
  const finish = (text: string) => {
    grace.cancel();
    // A value filled in without keystrokes (autofill, a scripted tool) still applies when the field is left; Escape doesn't.
    if (!edit.current && !escaped.current && text !== value) edit.current = { before: value, applied: null };
    escaped.current = false;
    applyDraft(text);
    edit.current = null;
    setDraft(null);
    onEditEnd?.();
  };

  return <input {...props} value={draft ?? value}
    onChange={event => {
      const text = event.currentTarget.value;
      edit.current ??= { before: value, applied: null };
      setDraft(text);
      grace.schedule(() => applyDraft(text));
    }}
    onBlur={event => finish(event.currentTarget.value)}
    onKeyDown={event => {
      if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
      if (event.key === 'Escape') {
        event.preventDefault();
        grace.cancel();
        const current = edit.current;
        if (current?.applied != null && current.applied !== current.before) apply.current(current.before);
        edit.current = null;
        escaped.current = true;
        setDraft(null);
        event.currentTarget.blur();
      }
    }} />;
}
