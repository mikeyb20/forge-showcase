import { useId, useMemo } from 'react';

export interface UsageDayPoint {
  /** "YYYY-MM-DD" */
  day: string;
  value: number;
}

interface UsageDayChartProps {
  /** Short name, used for the title and the table caption, e.g. "Spend per day". */
  title: string;
  points: UsageDayPoint[];
  /** How a value reads in the tooltip, the table and the max label. */
  format: (v: number) => string;
  height?: number;
  color?: string;
}

const WIDTH = 600; // viewBox units; the SVG stretches to its container

/** "Dec 5" from "2026-12-05", without time-zone shifts. */
function shortDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return day;
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/**
 * One value per day as a line with a soft fill, drawn like SparklineChart (plain SVG, no
 * chart library), but stretched to the container and with a zero baseline. Each day has a
 * hover target with a native tooltip, and the values are repeated in a visually hidden table.
 */
export function UsageDayChart({
  title,
  points,
  format,
  height = 120,
  color = 'var(--color-accent)',
}: UsageDayChartProps) {
  const titleId = useId();
  const pad = 4;
  const innerH = height - pad * 2;
  const max = points.reduce((m, p) => Math.max(m, p.value), 0);
  const step = points.length > 1 ? (WIDTH - pad * 2) / (points.length - 1) : 0;

  const coords = useMemo(
    () =>
      points.map((p, i) => {
        const x = points.length > 1 ? pad + i * step : WIDTH / 2;
        const y = pad + innerH - (max > 0 ? (p.value / max) * innerH : 0);
        return [x, y] as const;
      }),
    [points, step, innerH, max],
  );
  const line = coords.map(([x, y]) => `${x},${y}`).join(' ');
  const first = points[0];
  const last = points[points.length - 1];

  return (
    <figure className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between text-xs text-text-muted">
        <figcaption id={titleId} className="font-medium text-text-secondary">
          {title}
        </figcaption>
        <span>max {format(max)}</span>
      </div>
      {points.length === 0 ? (
        <p className="text-sm text-text-muted">No data</p>
      ) : (
        <svg
          role="img"
          aria-label={`${title}, ${points.length} days, highest ${format(max)}`}
          viewBox={`0 0 ${WIDTH} ${height}`}
          preserveAspectRatio="none"
          className="w-full"
          style={{ height }}
          data-testid="usage-chart"
          data-points={points.length}
        >
          <title>{`${title}, ${points.length} days, highest ${format(max)}`}</title>
          <line
            x1={pad} x2={WIDTH - pad} y1={height - pad} y2={height - pad}
            style={{ stroke: 'var(--color-border-default)' }}
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
          {points.length > 1 && (
            <polygon
              points={`${line} ${WIDTH - pad},${height - pad} ${pad},${height - pad}`}
              style={{ fill: color }}
              opacity={0.15}
            />
          )}
          <polyline
            points={line}
            fill="none"
            style={{ stroke: color }}
            strokeWidth={2}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          {/* One full-height hover strip per day; its <title> is the tooltip. */}
          {points.map((p, i) => (
            <rect
              key={p.day}
              x={coords[i][0] - Math.max(step, 2) / 2}
              y={0}
              width={Math.max(step, 2)}
              height={height}
              fill="transparent"
            >
              <title>{`${shortDay(p.day)}: ${format(p.value)}`}</title>
            </rect>
          ))}
        </svg>
      )}
      {first && last && (
        <div className="flex justify-between text-[11px] text-text-muted" aria-hidden="true">
          <span>{shortDay(first.day)}</span>
          <span>{shortDay(last.day)}</span>
        </div>
      )}
      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Value</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.day}>
              <td>{p.day}</td>
              <td>{format(p.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
