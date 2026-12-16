import { forwardRef } from 'react';

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  id: string;
  label?: string;
  error?: string;
}

// Mirrors docs/ui_design_guide.md §Form Inputs.
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { id, label, error, className, ...rest },
  ref,
) {
  const errorId = error ? `${id}-error` : undefined;
  return (
    <div>
      {label && (
        <label htmlFor={id} className="block text-sm font-medium text-text-secondary mb-1">
          {label}
        </label>
      )}
      <input
        id={id}
        ref={ref}
        aria-invalid={error ? true : undefined}
        aria-describedby={errorId}
        className={[
          'w-full bg-surface-tertiary border border-border-default rounded-md px-3 py-2',
          'text-text-primary placeholder:text-text-muted',
          'focus:outline-none focus:border-border-focus focus:ring-1 focus:ring-accent/50',
          'transition-colors',
          error ? 'border-error' : '',
          className ?? '',
        ]
          .filter(Boolean)
          .join(' ')}
        {...rest}
      />
      {error && (
        <p id={errorId} className="mt-1 text-sm text-error">
          {error}
        </p>
      )}
    </div>
  );
});
