import { useId, type ReactNode } from 'react';

export function Section({ title, hint, children, defaultOpen = true }: { title: string; hint?: string; children: ReactNode; defaultOpen?: boolean }) {
  return (
    <details className="card section" open={defaultOpen}>
      <summary>
        <span>{title}</span>
        {hint && <small>{hint}</small>}
      </summary>
      <div className="section-body">{children}</div>
    </details>
  );
}

interface FieldProps {
  label: string;
  error?: string;
  help?: string;
  children: (id: string) => ReactNode;
  wide?: boolean;
}

export function Field({ label, error, help, children, wide }: FieldProps) {
  const id = useId();
  return (
    <div className={`field${wide ? ' wide' : ''}${error ? ' invalid' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {error ? <span className="error">{error}</span> : help ? <span className="help">{help}</span> : null}
    </div>
  );
}

export function TextInput(props: { label: string; value: string; onChange: (v: string) => void; error?: string; placeholder?: string; wide?: boolean; type?: string }) {
  return (
    <Field label={props.label} error={props.error} wide={props.wide}>
      {(id) => (
        <input id={id} type={props.type ?? 'text'} value={props.value} placeholder={props.placeholder} onChange={(e) => props.onChange(e.target.value)} />
      )}
    </Field>
  );
}

export function TextArea(props: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; error?: string }) {
  return (
    <Field label={props.label} error={props.error} wide>
      {(id) => <textarea id={id} rows={3} value={props.value} placeholder={props.placeholder} onChange={(e) => props.onChange(e.target.value)} />}
    </Field>
  );
}

export function NumberInput(props: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  error?: string;
  help?: string;
  min?: number;
  step?: number;
  prefix?: string;
  suffix?: ReactNode;
}) {
  return (
    <Field label={props.label} error={props.error} help={props.help}>
      {(id) => (
        <div className="affix">
          {props.prefix && <span className="prefix">{props.prefix}</span>}
          <input
            id={id}
            type="number"
            inputMode="decimal"
            min={props.min ?? 0}
            step={props.step ?? 1}
            value={Number.isFinite(props.value) ? props.value : ''}
            onChange={(e) => props.onChange(e.target.value === '' ? 0 : Number(e.target.value))}
          />
          {props.suffix}
        </div>
      )}
    </Field>
  );
}

export function Select<T extends string | number>(props: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  error?: string;
}) {
  return (
    <Field label={props.label} error={props.error}>
      {(id) => (
        <select
          id={id}
          value={String(props.value)}
          onChange={(e) => {
            const match = props.options.find((o) => String(o.value) === e.target.value);
            if (match) props.onChange(match.value);
          }}
        >
          {props.options.map((o) => (
            <option key={String(o.value)} value={String(o.value)}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export function Toggle(props: { label: string; checked: boolean; onChange: (v: boolean) => void; help?: string }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      <span>
        {props.label}
        {props.help && <small>{props.help}</small>}
      </span>
    </label>
  );
}

/** Multi-select rendered as toggle chips. */
export function Chips<T extends string>(props: { label: string; options: readonly { value: T; label: string }[]; selected: readonly T[]; onChange: (v: T[]) => void; help?: string }) {
  return (
    <div className="field wide">
      <span className="label">{props.label}</span>
      <div className="chips" role="group" aria-label={props.label}>
        {props.options.map((o) => {
          const on = props.selected.includes(o.value);
          return (
            <button
              type="button"
              key={o.value}
              className={`chip${on ? ' on' : ''}`}
              aria-pressed={on}
              onClick={() => props.onChange(on ? props.selected.filter((v) => v !== o.value) : [...props.selected, o.value])}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      {props.help && <span className="help">{props.help}</span>}
    </div>
  );
}

export function Slider(props: { label: string; value: number; onChange: (v: number) => void }) {
  const id = useId();
  return (
    <div className="slider">
      <label htmlFor={id}>{props.label}</label>
      <input id={id} type="range" min={1} max={5} step={1} value={props.value} onChange={(e) => props.onChange(Number(e.target.value))} />
      <output htmlFor={id}>{props.value}</output>
    </div>
  );
}
