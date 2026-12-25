import { useEffect, useRef, useState } from "react";
import { EmergencyIcon, ErrorIcon, InfoIcon } from "../components/Icons";

const SLOW_SERVER_DELAY_MS = 5000;

// Visual intensity increases low -> urgent using DESIGN.md tokens, border weight, and icon.
// Labels and all health text come only from /assess or fixed UI strings.
const RISK_STYLES = {
  low: {
    label: "Low concern",
    card: "border border-ink-muted-48 bg-canvas-parchment text-ink",
    accent: "text-ink focus-visible:outline-primary",
    body: "text-ink",
    divider: "border-hairline",
    disclaimer: "text-ink",
    Icon: InfoIcon,
    iconClass: "h-5 w-5 shrink-0 text-primary",
  },
  moderate: {
    label: "Moderate concern",
    card: "border-2 border-primary bg-surface-pearl text-ink",
    accent: "text-primary focus-visible:outline-primary",
    body: "text-ink",
    divider: "border-hairline",
    disclaimer: "text-ink",
    Icon: InfoIcon,
    iconClass: "h-5 w-5 shrink-0 text-primary",
  },
  high: {
    label: "High concern",
    card: "border-2 border-ink bg-canvas-parchment text-ink",
    accent: "text-ink focus-visible:outline-primary",
    body: "text-ink",
    divider: "border-hairline",
    disclaimer: "text-ink",
    Icon: ErrorIcon,
    iconClass: "h-5 w-5 shrink-0 text-ink",
  },
  urgent: {
    label: "Urgent",
    card: "border-2 border-primary-on-dark bg-surface-tile-1 text-on-dark",
    accent: "text-primary-on-dark focus-visible:outline-on-dark",
    body: "text-on-dark",
    divider: "border-primary-on-dark",
    disclaimer: "text-on-dark",
    Icon: EmergencyIcon,
    iconClass: "h-5 w-5 shrink-0 text-primary-on-dark",
  },
};

const UNKNOWN_LEVEL_MESSAGE = "We couldn't prepare your result. Please try again.";
const COPY_FAILED_MESSAGE = "Could not copy the summary. Please try again.";

function buildSummaryText(result, symptomFields) {
  const style = RISK_STYLES[result.risk_level];
  const reasons = Array.isArray(result.reasons) ? result.reasons : [];
  return [
    style.label,
    result.recommendation,
    ...reasons,
    "",
    ...symptomFields.map(({ label, value }) => `${label}: ${value}`),
    "",
    result.disclaimer,
  ].join("\n");
}

function getBasisText(inputsUsed) {
  const image = inputsUsed?.image === true;
  const symptoms = inputsUsed?.symptoms === true;
  if (symptoms && image) {
    return "Your symptoms and your photo";
  }
  if (symptoms) {
    return "Your symptoms only. Adding a clear photo can give a better result.";
  }
  if (image) {
    return "Your photo only";
  }
  return null;
}

export default function Result({
  result,
  isLoading = false,
  isSlowServer = false,
  errorMessage = "",
  symptomFields = [],
  notedConcerns = [],
  hasMissingFields = false,
  photoUrl = null,
  onRetry,
  onStartOver,
  onAddPhoto,
  headingRef,
}) {
  const [copyStatus, setCopyStatus] = useState("");
  const loadingRef = useRef(null);

  useEffect(() => {
    setCopyStatus("");
  }, [result]);

  useEffect(() => {
    if (isLoading && loadingRef.current) {
      loadingRef.current.focus();
    }
  }, [isLoading]);

  useEffect(() => {
    if (result && RISK_STYLES[result.risk_level] && headingRef?.current) {
      headingRef.current.focus();
    }
  }, [result, headingRef]);

  const style = result ? RISK_STYLES[result.risk_level] : null;
  const reasons = Array.isArray(result?.reasons) ? result.reasons : [];
  const basisText = getBasisText(result?.inputs_used);
  const hasImage = result?.inputs_used?.image === true;

  async function handleCopySummary() {
    if (!style) {
      return;
    }
    const text = buildSummaryText(result, symptomFields);
    try {
      if (!navigator?.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(text);
      setCopyStatus("Copied");
    } catch {
      setCopyStatus(COPY_FAILED_MESSAGE);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <main
        tabIndex={0}
        aria-label="Result details"
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary-focus"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-md px-md py-md sm:px-lg sm:py-lg">
          {isLoading && (
            <div
              ref={loadingRef}
              role="status"
              aria-live="polite"
              tabIndex={-1}
              className="rounded-lg border border-hairline bg-canvas-parchment p-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-focus"
            >
              <p className="text-body text-ink">Preparing your result...</p>
              {isSlowServer && (
                <p className="mt-xxs text-caption text-ink">
                  The server may be waking up, this can take up to a minute.
                </p>
              )}
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-sm rounded-lg border border-ink bg-canvas-parchment p-md"
            >
              <div className="flex min-w-0 items-center gap-xs">
                <ErrorIcon />
                <p className="break-words text-caption text-ink">{errorMessage}</p>
              </div>
              <button
                type="button"
                onClick={onRetry}
                className="min-h-[44px] shrink-0 rounded-pill border border-primary bg-canvas px-md py-xs text-caption-strong text-primary"
              >
                Retry
              </button>
            </div>
          )}

          {!isLoading && !errorMessage && result && style && (
            <>
              <p role="status" aria-live="polite" className="sr-only">
                {`Result ready: ${style.label}`}
              </p>

              <section
                aria-labelledby="result-risk-heading"
                className={`rounded-lg p-md sm:p-lg ${style.card}`}
              >
                <div className="flex items-start gap-xs">
                  <style.Icon className={style.iconClass} />
                  <div className="min-w-0">
                    <h2
                      id="result-risk-heading"
                      ref={headingRef}
                      tabIndex={-1}
                      className={`text-tagline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${style.accent}`}
                    >
                      {style.label}
                    </h2>
                    <p className={`mt-xs whitespace-pre-wrap text-body ${style.body}`}>
                      {result.recommendation}
                    </p>
                  </div>
                </div>
                <p
                  className={`mt-sm border-t pt-sm text-caption ${style.divider} ${style.disclaimer}`}
                >
                  {result.disclaimer}
                </p>
              </section>

              {reasons.length > 0 && (
                <section
                  aria-labelledby="result-reasons-heading"
                  className="rounded-lg border border-hairline bg-canvas-parchment p-md"
                >
                  <h2
                    id="result-reasons-heading"
                    className="text-body-strong text-ink"
                  >
                    Why you are seeing this
                  </h2>
                  <ul className="mt-xs list-disc space-y-xxs pl-lg text-body text-ink">
                    {reasons.map((reason, index) => (
                      <li key={`${index}-${reason}`} className="break-words">
                        {reason}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {basisText && (
                <section
                  aria-labelledby="result-basis-heading"
                  className="rounded-lg border border-hairline bg-surface-pearl p-md"
                >
                  <h2
                    id="result-basis-heading"
                    className="text-body-strong text-ink"
                  >
                    What this is based on
                  </h2>
                  <p className="mt-xxs text-body text-ink">{basisText}</p>
                </section>
              )}

              {hasMissingFields && (
                <div className="flex items-start gap-xs rounded-lg border border-hairline bg-canvas-parchment p-sm">
                  <InfoIcon />
                  <p className="text-caption text-ink-muted-80">
                    Some details were missing, so this result may be less reliable.
                  </p>
                </div>
              )}

              <section
                aria-labelledby="result-told-heading"
                className="rounded-lg border border-hairline bg-canvas-parchment p-md text-ink"
              >
                <h2 id="result-told-heading" className="text-body-strong text-ink">
                  What you told me
                </h2>
                {photoUrl && (
                  <img
                    src={photoUrl}
                    alt="Photo you added"
                    width="160"
                    height="120"
                    className="mt-xs block aspect-[4/3] h-auto w-[160px] max-w-full rounded-sm border border-hairline bg-canvas object-contain"
                  />
                )}
                <dl className="mt-xs space-y-xxs">
                  {symptomFields.map(({ label, value }) => (
                    <div key={label} className="flex flex-wrap items-baseline gap-xs">
                      <dt className="text-caption-strong text-ink">{label}:</dt>
                      <dd
                        className={`break-words text-body ${
                          value === "Not provided" ? "text-ink-muted-80" : "text-ink"
                        }`}
                      >
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
                {notedConcerns.length > 0 && (
                  <div className="mt-sm">
                    <h3 className="text-caption-strong text-ink">
                      Other details mentioned
                    </h3>
                    <ul className="mt-xxs list-disc space-y-xxs pl-lg text-body text-ink">
                      {notedConcerns.map((item, index) => (
                        <li key={`${index}-${item}`} className="break-words">
                          {item}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            </>
          )}

          {!isLoading && !errorMessage && result && !style && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-sm rounded-lg border border-ink bg-canvas-parchment p-md"
            >
              <div className="flex min-w-0 items-center gap-xs">
                <ErrorIcon />
                <p className="break-words text-caption text-ink">
                  {UNKNOWN_LEVEL_MESSAGE}
                </p>
              </div>
              <button
                type="button"
                onClick={onRetry}
                className="min-h-[44px] shrink-0 rounded-pill border border-primary bg-canvas px-md py-xs text-caption-strong text-primary"
              >
                Retry
              </button>
            </div>
          )}
        </div>
      </main>

      <div className="shrink-0 border-t border-hairline bg-canvas px-md py-xs sm:px-lg sm:py-sm">
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-sm">
          {style && (
            <button
              type="button"
              onClick={handleCopySummary}
              className="min-h-[44px] rounded-pill bg-primary px-[22px] py-[11px] text-body text-on-primary"
            >
              Copy summary
            </button>
          )}
          {style && !hasImage && (
            <button
              type="button"
              onClick={onAddPhoto}
              className="min-h-[44px] rounded-pill border border-primary bg-canvas px-[22px] py-[11px] text-body text-primary"
            >
              Add a photo
            </button>
          )}
          <button
            type="button"
            onClick={onStartOver}
            className="min-h-[44px] rounded-pill border border-primary bg-canvas px-[22px] py-[11px] text-body text-primary"
          >
            Start over
          </button>
        </div>
        <p
          role="status"
          aria-live="polite"
          className="mx-auto mt-xxs w-full max-w-3xl text-caption text-ink-muted-80"
        >
          {copyStatus}
        </p>
      </div>
    </div>
  );
}
