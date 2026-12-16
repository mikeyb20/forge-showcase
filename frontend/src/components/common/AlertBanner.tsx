interface AlertBannerProps {
  type: 'error' | 'success';
  message: string;
}

const styles = {
  error: 'bg-error/10 border border-error/30 text-error',
  success: 'bg-success/10 border border-success/30 text-success',
} as const;

export function AlertBanner({ type, message }: AlertBannerProps) {
  return (
    <div className={`rounded-md px-3 py-2 text-sm ${styles[type]}`} role="alert">
      {message}
    </div>
  );
}
