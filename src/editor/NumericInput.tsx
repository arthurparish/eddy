import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type InputHTMLAttributes } from 'react';
import { useTypingGrace } from './typingGrace';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'onBlur' | 'onKeyDown'> & {
  value: number | string;
  onCommit: (value: number) => void;
  onEditEnd?: () => void;
};

/**
 * Typing applies itself once it pauses (TYPING_GRACE_MS), and again on Enter or leaving the field. Only a complete,
 * in-range number is applied: "-", "0." or an out-of-range value wait for more typing. What the person typed stays in
 * the box while they keep typing, even after an apply echoes back a rounded value. A change from elsewhere (undo, an
 * agent) replaces the box. Escape restores the value from before this edit.
 */
export const NumericInput = forwardRef<HTMLInputElement, Props>(function NumericInput({value, onCommit, onEditEnd, ...props}, ref) {
  const [text, setText] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!, []);
  const grace = useTypingGrace();
  const commit = useRef(onCommit);
  commit.current = onCommit;
  // The value before this edit, the last number this field applied, and whether that apply is still to come back as `value`.
  const edit = useRef<{before: number | string; applied: number | null; echo: boolean} | null>(null);

  useEffect(() => {
    const current = edit.current;
    if (!current) return;
    if (current.echo) { current.echo = false; return; }
    // Someone else changed the value while this field was being edited: theirs wins.
    grace.cancel();
    edit.current = null;
    setText(null);
  }, [value, grace]);

  const typedNumber = () => {
    const element = input.current;
    // A trailing decimal point or a bare "-0" means the person is still typing the number.
    if (!element || element.value.trim() === '' || /\.$|^-0*$/.test(element.value.trim()) || !Number.isFinite(element.valueAsNumber)
      || element.validity.rangeUnderflow || element.validity.rangeOverflow) return null;
    return element.valueAsNumber;
  };
  const apply = (next: number) => {
    const current = edit.current;
    if (!current) return;
    current.applied = next;
    current.echo = true;
    commit.current(next);
    // An apply the document refused, or one that left the value as it was, never echoes back.
    window.setTimeout(() => { if (edit.current === current) current.echo = false; }, 0);
  };
  const flush = () => {
    grace.cancel();
    const current = edit.current, next = typedNumber();
    if (!current || next === null) return;
    if (next === (current.applied ?? Number(current.before))) return;
    apply(next);
  };
  const finish = () => {
    flush();
    edit.current = null;
    setText(null);
    onEditEnd?.();
  };

  return <input {...props} ref={input} type="number" value={text ?? value}
    onChange={event => {
      edit.current ??= {before: value, applied: null, echo: false};
      setText(event.currentTarget.value);
      grace.schedule(flush);
    }}
    onBlur={finish}
    onKeyDown={event => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        grace.cancel();
        const current = edit.current;
        if (current?.applied != null && Number(current.before) !== current.applied) apply(Number(current.before));
        edit.current = null;
        setText(null);
      }
      event.currentTarget.blur();
    }} />;
});
