import { forwardRef, useEffect, useRef, useState, type InputHTMLAttributes } from 'react';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'onBlur' | 'onKeyDown'> & {
  value: number | string;
  onCommit: (value: number) => void;
  onEditEnd?: () => void;
};

/** Typing is local; only a complete, in-range value may reach the document. */
export const NumericInput = forwardRef<HTMLInputElement, Props>(function NumericInput({value, onCommit, onEditEnd, ...props}, ref) {
  const [text, setText] = useState<string | null>(null);
  const pending = useRef<{value: number | string} | null>(null);
  useEffect(() => {
    if (pending.current && pending.current.value !== value) {
      pending.current = null;
      setText(null);
    }
  }, [value]);
  return <input {...props} ref={ref} type="number" value={text ?? value}
    onChange={event => {
      pending.current ??= {value};
      setText(event.currentTarget.value);
    }}
    onBlur={event => {
      const edit = pending.current, input = event.currentTarget, next = input.valueAsNumber;
      pending.current = null;
      setText(null);
      if (edit?.value === value && input.value !== '' && Number.isFinite(next)
        && !input.validity.rangeUnderflow && !input.validity.rangeOverflow) onCommit(next);
      onEditEnd?.();
    }}
    onKeyDown={event => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') { pending.current = null; setText(null); }
      event.currentTarget.blur();
    }} />;
});
