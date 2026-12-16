import { useMemo } from 'react';

interface SparklineChartProps {
  data: number[];
  width?: number;
  height?: number;
  color?: string;
  fillColor?: string;
  maxPoints?: number;
}

export function SparklineChart({
  data,
  width = 200,
  height = 50,
  color = 'var(--color-accent)',
  fillColor,
  maxPoints = 60,
}: SparklineChartProps) {
  const points = useMemo(() => {
    if (data.length === 0) return '';

    const trimmed = data.length > maxPoints ? data.slice(-maxPoints) : data;
    const min = Math.min(...trimmed);
    const max = Math.max(...trimmed);
    const range = max - min || 1;
    const padding = 2;
    const innerH = height - padding * 2;
    const step = (width - padding * 2) / Math.max(trimmed.length - 1, 1);

    return trimmed
      .map((v, i) => {
        const x = padding + i * step;
        const y = padding + innerH - ((v - min) / range) * innerH;
        return `${x},${y}`;
      })
      .join(' ');
  }, [data, width, height, maxPoints]);

  if (data.length === 0) {
    return (
      <svg width={width} height={height} className="text-text-muted">
        <text x={width / 2} y={height / 2} textAnchor="middle" fontSize="10" fill="currentColor">
          No data
        </text>
      </svg>
    );
  }

  return (
    <svg width={width} height={height}>
      {fillColor && (
        <polygon
          points={`${points} ${width - 2},${height - 2} 2,${height - 2}`}
          style={{ fill: fillColor }}
          opacity={0.2}
        />
      )}
      <polyline points={points} fill="none" style={{ stroke: color }} strokeWidth={1.5} />
    </svg>
  );
}
