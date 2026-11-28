export function Logo({ size = 24, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className={className}
      role="img"
      aria-label="Yagu"
    >
      <rect width="64" height="64" rx="14" fill="#064e3b" />
      <g fill="#fbbf24">
        <path
          d="M16 27 L20 9 L33 21 Z"
          stroke="#fbbf24"
          strokeWidth="5"
          strokeLinejoin="round"
        />
        <path
          d="M48 27 L44 9 L31 21 Z"
          stroke="#fbbf24"
          strokeWidth="5"
          strokeLinejoin="round"
        />
        <ellipse cx="32" cy="38" rx="20" ry="18" />
      </g>
      <g fill="#b45309">
        <circle cx="32" cy="27" r="1.8" />
        <circle cx="23" cy="30" r="1.4" />
        <circle cx="41" cy="30" r="1.4" />
        <circle cx="18" cy="44" r="1.5" />
        <circle cx="46" cy="44" r="1.5" />
      </g>
      <g fill="#064e3b">
        <circle cx="24" cy="39" r="2.6" />
        <circle cx="40" cy="39" r="2.6" />
        <ellipse cx="32" cy="48" rx="2.4" ry="1.8" />
      </g>
    </svg>
  );
}
