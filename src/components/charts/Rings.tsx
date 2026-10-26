import { RING_COLORS } from './palette.ts';

interface RingSpec {
  value: number;
  goal: number;
  color: string;
  label: string;
}

/** Apple Fitness-style concentric rings with a same-hue track. */
export function Rings({
  move,
  exercise,
  stand,
  size = 120,
}: {
  move: { value: number; goal: number };
  exercise?: { value: number; goal: number } | null;
  stand?: { value: number; goal: number } | null;
  size?: number;
}) {
  const rings: RingSpec[] = [
    { ...move, color: RING_COLORS.move, label: 'Подвижность' },
    ...(exercise && exercise.goal > 0 ? [{ ...exercise, color: RING_COLORS.exercise, label: 'Упражнения' }] : []),
    ...(stand && stand.goal > 0 ? [{ ...stand, color: RING_COLORS.stand, label: 'С разминкой' }] : []),
  ];
  const stroke = size * 0.105;
  const gap = size * 0.02;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={rings.map((r) => `${r.label} ${Math.round((r.value / r.goal) * 100)}%`).join(', ')}>
      {rings.map((r, i) => {
        const radius = size / 2 - stroke / 2 - i * (stroke + gap);
        const circ = 2 * Math.PI * radius;
        const pct = r.goal > 0 ? r.value / r.goal : 0;
        const shown = Math.min(pct, 1);
        return (
          <g key={r.label} transform={`rotate(-90 ${size / 2} ${size / 2})`}>
            <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={r.color} strokeOpacity={0.18} strokeWidth={stroke} />
            {shown > 0 && (
              <circle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={r.color}
                strokeWidth={stroke}
                strokeLinecap="round"
                strokeDasharray={`${circ * shown} ${circ}`}
              />
            )}
            {pct > 1 && (
              // overflow lap: a second pass with a surface ring so it reads as "more than 100 %"
              <circle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={r.color}
                strokeWidth={stroke}
                strokeLinecap="round"
                strokeDasharray={`${circ * Math.min(pct - 1, 0.98)} ${circ}`}
                style={{ filter: 'drop-shadow(0 0 1.5px var(--surface))' }}
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}
