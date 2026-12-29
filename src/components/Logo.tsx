export function RookLogo({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      className={className}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="7" fill="#0F1B33" stroke="#2E7CF6" strokeOpacity="0.4" strokeWidth="1.2" />
      <path
        d="M9.5 7.5h3v3h2.3v-3h2.4v3h2.3v-3h3v5.4L20.3 15v6.4l2.2 1.8v2.3H9.5v-2.3l2.2-1.8V15l-2.2-2.1V7.5z"
        fill="#F1F5F9"
      />
      <path d="M11.7 15h8.6" stroke="#2E7CF6" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}
