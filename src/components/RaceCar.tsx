/** Side-view F1 car used by Race Replay and Token Grand Prix. */
export function RaceCar({
  color,
  ghost = false,
  width = 40,
  className = '',
}: {
  color: string;
  ghost?: boolean;
  width?: number;
  className?: string;
}) {
  const height = (width * 14) / 44;
  const stroke = ghost ? color : 'none';
  const fill = ghost ? 'transparent' : color;
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 44 14"
      aria-hidden="true"
      className={className}
      style={ghost ? { opacity: 0.55 } : undefined}
    >
      {/* rear wing */}
      <rect x="1" y="2" width="2.5" height="7" rx="0.6" fill={fill} stroke={stroke} strokeWidth="0.8" />
      <rect x="1" y="2" width="6" height="1.6" rx="0.6" fill={fill} stroke={stroke} strokeWidth="0.8" />
      {/* body */}
      <path
        d="M4 9 L8 6.2 L17 5.6 L20 3.6 L24 3.6 L26 5.6 L37 6.6 L42 8.4 L42 9.6 L4 10.4 Z"
        fill={fill}
        stroke={ghost ? color : 'rgba(0,0,0,0.25)'}
        strokeWidth="0.6"
        strokeLinejoin="round"
      />
      {/* cockpit / halo */}
      <path d="M19.5 5.4 Q22 2.4 24.6 5.4" fill="none" stroke={ghost ? color : '#0f172a'} strokeWidth="0.9" />
      {/* front wing */}
      <rect x="38" y="9.4" width="5.5" height="1.3" rx="0.5" fill={fill} stroke={stroke} strokeWidth="0.8" />
      {/* wheels */}
      <circle cx="10" cy="10.6" r="3" fill={ghost ? 'transparent' : '#0f172a'} stroke={ghost ? color : '#0f172a'} strokeWidth="0.9" />
      <circle cx="10" cy="10.6" r="1.1" fill={ghost ? 'transparent' : '#94a3b8'} />
      <circle cx="34" cy="10.6" r="3" fill={ghost ? 'transparent' : '#0f172a'} stroke={ghost ? color : '#0f172a'} strokeWidth="0.9" />
      <circle cx="34" cy="10.6" r="1.1" fill={ghost ? 'transparent' : '#94a3b8'} />
    </svg>
  );
}

export const LANE_COLORS = [
  '#2563eb',
  '#7c3aed',
  '#dc2626',
  '#ea580c',
  '#0d9488',
  '#ca8a04',
  '#db2777',
  '#16a34a',
  '#0891b2',
  '#9333ea',
];
