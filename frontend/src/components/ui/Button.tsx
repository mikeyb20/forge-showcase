import { Spinner } from '../common/Spinner.tsx';

export type ButtonVariant = 'primary' | 'tonal' | 'secondary' | 'danger' | 'ghost';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  loading?: boolean;
  fullWidth?: boolean;
}

// Variant classes mirror docs/ui_design_guide.md §Buttons. One `primary` (filled) button per
// screen for its main action; the other actions are `tonal` (fix item 52). Tonal is a light accent
// tint in light themes and the same fill as primary in dark themes.
const variantClasses: Record<ButtonVariant, string> = {
  primary: 'bg-accent hover:bg-accent-hover text-on-accent font-medium',
  tonal: 'bg-tonal hover:bg-tonal-hover text-on-tonal ring-1 ring-inset ring-tonal-border font-medium',
  secondary:
    'bg-surface-tertiary hover:bg-surface-elevated text-text-primary border border-border-default',
  danger: 'bg-error/10 hover:bg-error/20 text-error border border-error/30',
  ghost: 'hover:bg-surface-tertiary text-text-secondary',
};

export function Button({
  variant = 'primary',
  loading,
  fullWidth,
  className,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  const classes = [
    'inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md transition-colors',
    'disabled:opacity-50 disabled:cursor-not-allowed',
    variantClasses[variant],
    fullWidth ? 'w-full' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button className={classes} disabled={disabled || loading} {...rest}>
      {loading && <Spinner size="sm" />}
      {children}
    </button>
  );
}
