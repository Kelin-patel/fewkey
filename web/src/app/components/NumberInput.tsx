import { useState } from 'react';

export interface NumberInputProps {
  id?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Called with every valid value as it is typed. */
  onCommit(value: number): void;
  'aria-label'?: string;
  'aria-describedby'?: string;
}

/**
 * A number field that commits only valid values (finite, within [min, max]). The text being
 * typed is kept while the field has focus, so intermediate states ("1", "1.") do not jump; on
 * blur it shows the committed value again.
 */
export function NumberInput({
  id,
  value,
  min,
  max,
  step = 1,
  onCommit,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
}: NumberInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const parse = (text: string): number | null => {
    const v = Number(text);
    return text.trim() !== '' && Number.isFinite(v) && v >= min && v <= max ? v : null;
  };
  return (
    <input
      type="number"
      id={id}
      min={min}
      max={max}
      step={step}
      value={draft ?? String(value)}
      aria-invalid={draft !== null && parse(draft) === null}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      onChange={(e) => {
        const text = e.target.value;
        setDraft(text);
        const v = parse(text);
        if (v !== null) onCommit(v);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}
