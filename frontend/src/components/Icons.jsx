export function InfoIcon({ className = "h-5 w-5 shrink-0 text-primary" }) {
  return (
    <svg
      className={className}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="8" />
      <path d="M10 9v5M10 6.2h.01" strokeLinecap="round" />
    </svg>
  );
}

export function PlusIcon({ className = "h-5 w-5 shrink-0 text-ink" }) {
  return (
    <svg
      className={className}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      aria-hidden="true"
    >
      <path d="M10 4v12M4 10h12" strokeLinecap="round" />
    </svg>
  );
}

export function EmergencyIcon({ className = "h-5 w-5 shrink-0 text-primary-on-dark" }) {
  return (
    <svg
      className={className}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      aria-hidden="true"
    >
      <polygon
        points="7,2.5 13,2.5 17.5,7 17.5,13 13,17.5 7,17.5 2.5,13 2.5,7"
        strokeLinejoin="round"
      />
      <path d="M10 6.5v4.5M10 13.5h.01" strokeLinecap="round" />
    </svg>
  );
}

export function ErrorIcon({ className = "h-5 w-5 shrink-0 text-ink" }) {
  return (
    <svg
      className={className}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      aria-hidden="true"
    >
      <path d="M10 3 2.5 16.5h15L10 3Z" strokeLinejoin="round" />
      <path d="M10 8v4M10 14.2h.01" strokeLinecap="round" />
    </svg>
  );
}
