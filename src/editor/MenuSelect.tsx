import { Children, isValidElement, useLayoutEffect, useRef, useState, type SelectHTMLAttributes, type OptionHTMLAttributes } from 'react';
import { ActionMenu } from './ActionMenu';

/** Keep the form value/change contract; share the menu's controlled presentation. */
export function MenuSelect(props: SelectHTMLAttributes<HTMLSelectElement>) {
  const native = useRef<HTMLSelectElement>(null);
  const [label, setLabel] = useState(props['aria-label'] ?? 'Choose value');
  const [inheritedDisabled, setInheritedDisabled] = useState(false);
  const [choice, setChoice] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  useLayoutEffect(() => setInheritedDisabled(Boolean(native.current?.closest('fieldset')?.disabled)));
  useLayoutEffect(() => { if (native.current?.validity.valid) setInvalid(false); });
  useLayoutEffect(() => {
    const field = native.current?.closest('label');
    const name = props['aria-label'] ?? (field?.firstChild?.nodeType === Node.TEXT_NODE ? field.firstChild.textContent : field?.querySelector('span:not(.select-control)')?.textContent);
    if (name?.trim()) setLabel(name.trim());
  }, [props['aria-label']]);
  const options = Children.toArray(props.children).filter(isValidElement<OptionHTMLAttributes<HTMLOptionElement>>);
  const selected = String(props.value ?? choice ?? props.defaultValue ?? options[0]?.props.value ?? options[0]?.props.children ?? '');
  const text = (option: typeof options[number]) => Children.toArray(option.props.children).join('');
  return <span className="select-control">
    <select {...props} ref={native} hidden aria-hidden="true" tabIndex={-1} onInvalid={event => { props.onInvalid?.(event); event.preventDefault(); setInvalid(true); native.current?.parentElement?.querySelector('button')?.focus(); }} />
    <ActionMenu selection required={props.required} invalid={invalid} accessibleLabel={label} disabled={props.disabled || inheritedDisabled || !options.length} label={options.length ? text(options.find(option => String(option.props.value ?? text(option)) === selected) ?? options[0]) : 'Choose value'} items={options.map(option => {
      const value = String(option.props.value ?? text(option));
      return { label: text(option), disabled: option.props.disabled, selected: value === selected, onSelect: () => {
        if (!native.current) return;
        setChoice(value);
        native.current.value = value;
        native.current.dispatchEvent(new Event('change', { bubbles: true }));
      } };
    })} />
    {invalid && <small role="alert">Choose a value.</small>}
  </span>;
}
