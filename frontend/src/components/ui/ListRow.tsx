import { CompactRow } from './CompactRow.tsx';

interface ListRowProps {
  leading?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  trailing?: React.ReactNode;
  onClick?: () => void;
}

/** The taller list row (Agenda). Same part as CompactRow at its `regular` size. */
export function ListRow({ leading, title, subtitle, trailing, onClick }: ListRowProps) {
  return (
    <CompactRow
      size="regular"
      leading={leading}
      title={title}
      meta={subtitle}
      trailing={trailing}
      onClick={onClick}
    />
  );
}
