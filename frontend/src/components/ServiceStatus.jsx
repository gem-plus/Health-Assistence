export default function ServiceStatus({ status, onRetry, className = "" }) {
  const isReady = status === "ready";
  const isFailed = status === "failed";
  const dotClass = isReady
    ? "bg-green-600"
    : isFailed
      ? "bg-red-600"
      : "bg-yellow-500";
  const label = isReady ? "Ready" : isFailed ? "Not ready" : "Waking up...";

  return (
    <div
      className={`flex items-center gap-2 rounded-pill border border-hairline bg-canvas/95 px-3 py-2 shadow-sm ${className}`.trim()}
      aria-live="polite"
      aria-label="Service status"
    >
      <span
        className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${dotClass}`}
        aria-hidden="true"
      />
      <span className="text-caption text-ink">{label}</span>
      {isFailed && (
        <button
          type="button"
          onClick={onRetry}
          className="min-h-[44px] rounded-pill border border-primary bg-canvas px-3 py-1 text-caption-strong text-primary"
        >
          Retry
        </button>
      )}
    </div>
  );
}
