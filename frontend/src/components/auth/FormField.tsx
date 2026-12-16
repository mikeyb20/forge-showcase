interface FormFieldBaseProps {
  id: string;
  label: string;
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  placeholder?: string;
}

interface InputFieldProps extends FormFieldBaseProps {
  as?: 'input';
  type?: string;
  autoComplete?: string;
  minLength?: number;
  maxLength?: number;
}

interface TextareaFieldProps extends FormFieldBaseProps {
  as: 'textarea';
  rows?: number;
}

export type FormFieldProps = InputFieldProps | TextareaFieldProps;

const inputBase =
  'w-full bg-surface-tertiary border rounded-md px-3 py-2 text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent/50 transition-colors';
const inputNormal = `${inputBase} border-border-default focus:border-border-focus`;
const inputError = `${inputBase} border-error focus:border-error`;

export function FormField(props: FormFieldProps) {
  const { id, label, required, value, onChange, error, placeholder } = props;
  const className = error ? inputError : inputNormal;

  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-text-secondary mb-1">
        {label}
      </label>
      {props.as === 'textarea' ? (
        <textarea
          id={id}
          required={required}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`${className} resize-y`}
          placeholder={placeholder}
          rows={props.rows}
          aria-invalid={error ? true : undefined}
        />
      ) : (
        <input
          id={id}
          type={props.type ?? 'text'}
          autoComplete={props.autoComplete}
          required={required}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={className}
          placeholder={placeholder}
          minLength={props.minLength}
          maxLength={props.maxLength}
          aria-invalid={error ? true : undefined}
        />
      )}
      {error && <p className="mt-1 text-sm text-error">{error}</p>}
    </div>
  );
}
