import { Spinner } from './Spinner.tsx';

interface SubmitButtonProps {
  loading: boolean;
  loadingText: string;
  children: React.ReactNode;
  fullWidth?: boolean;
}

export function SubmitButton({ loading, loadingText, children, fullWidth }: SubmitButtonProps) {
  return (
    <button
      type="submit"
      disabled={loading}
      className={`bg-accent hover:bg-accent-hover text-on-accent font-medium px-4 py-2 rounded-md
                 transition-colors disabled:opacity-50 disabled:cursor-not-allowed
                 flex items-center justify-center gap-2 ${fullWidth ? 'w-full' : ''}`}
    >
      {loading ? (
        <>
          <Spinner size="sm" />
          {loadingText}
        </>
      ) : (
        children
      )}
    </button>
  );
}
