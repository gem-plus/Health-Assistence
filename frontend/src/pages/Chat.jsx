import { useEffect, useRef, useState } from "react";
import { sendChat } from "../api/client";

const MAX_MESSAGE_CHARS = 2000;
const SLOW_SERVER_DELAY_MS = 5000;
const NEAR_BOTTOM_THRESHOLD_PX = 80;
const MAX_TEXTAREA_HEIGHT_PX = 150;

const LOCAL_GREETING =
  "Hello. Please describe your symptom — including where it is, how long it has been present, and whether it has changed recently.";

function getScrollBehavior() {
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return "auto";
  }
  return "smooth";
}

function checkIsNearBottom(container) {
  return (
    container.scrollHeight - container.scrollTop - container.clientHeight <=
    NEAR_BOTTOM_THRESHOLD_PX
  );
}

function InfoIcon() {
  return (
    <svg
      className="h-5 w-5 shrink-0 text-primary"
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

function EmergencyIcon() {
  return (
    <svg
      className="h-5 w-5 shrink-0 text-primary-on-dark"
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

function ErrorIcon() {
  return (
    <svg
      className="h-5 w-5 shrink-0 text-ink"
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

const NOT_PROVIDED = "Not provided";
const UNKNOWN_VALUES = new Set(["", "unknown", "not sure", "unsure", "n/a", "na"]);

function isKnownValue(value) {
  if (value === null || value === undefined) {
    return false;
  }
  if (typeof value === "string") {
    return !UNKNOWN_VALUES.has(value.trim().toLowerCase());
  }
  return true;
}

function formatYesNo(value) {
  if (value === true) {
    return "Yes";
  }
  if (value === false) {
    return "No";
  }
  return NOT_PROVIDED;
}

function getNotedFields(summary) {
  const missing = new Set(
    Array.isArray(summary?.missing_fields) ? summary.missing_fields : [],
  );

  const symptoms = Array.isArray(summary?.primary_symptoms)
    ? summary.primary_symptoms
        .filter((item) => typeof item === "string" && isKnownValue(item))
        .map((item) => item.trim())
    : [];
  const location =
    typeof summary?.body_location === "string" && isKnownValue(summary.body_location)
      ? summary.body_location.trim()
      : null;
  const duration =
    typeof summary?.duration === "string" && isKnownValue(summary.duration)
      ? summary.duration.trim()
      : null;
  const recentChange = isKnownValue(summary?.recent_change)
    ? formatYesNo(summary.recent_change)
    : null;

  const bleedingItchingParts = [];
  if (isKnownValue(summary?.bleeding_or_ulceration)) {
    bleedingItchingParts.push(
      `Bleeding/ulceration: ${formatYesNo(summary.bleeding_or_ulceration)}`,
    );
  }
  if (isKnownValue(summary?.itching_or_pain)) {
    bleedingItchingParts.push(
      `Itching/pain: ${formatYesNo(summary.itching_or_pain)}`,
    );
  }
  const bleedingItching =
    bleedingItchingParts.length > 0 ? bleedingItchingParts.join("; ") : null;

  return [
    {
      label: "Symptoms",
      value:
        !missing.has("primary_symptoms") && symptoms.length > 0
          ? symptoms.join(", ")
          : NOT_PROVIDED,
    },
    {
      label: "Location",
      value: !missing.has("body_location") && location ? location : NOT_PROVIDED,
    },
    {
      label: "Duration",
      value: !missing.has("duration") && duration ? duration : NOT_PROVIDED,
    },
    {
      label: "Recent change",
      value:
        !missing.has("recent_change") && recentChange ? recentChange : NOT_PROVIDED,
    },
    {
      label: "Bleeding / itching / pain",
      value:
        !missing.has("bleeding_or_ulceration / itching_or_pain") && bleedingItching
          ? bleedingItching
          : NOT_PROVIDED,
    },
  ];
}

function getNotedConcerns(summary) {
  if (!Array.isArray(summary?.concerns)) {
    return [];
  }
  return summary.concerns.filter(
    (item) => typeof item === "string" && isKnownValue(item),
  );
}

function Chat() {
  const [turns, setTurns] = useState([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSlowServer, setIsSlowServer] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [symptomSummary, setSymptomSummary] = useState(null);
  const [showComingSoon, setShowComingSoon] = useState(false);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  const slowTimerRef = useRef(null);
  const nextIdRef = useRef(1);
  const scrollContainerRef = useRef(null);
  const textareaRef = useRef(null);
  const isNearBottomRef = useRef(true);
  const hasMountedRef = useRef(false);
  const wasLoadingRef = useRef(false);
  const wasIntakeEndedRef = useRef(false);
  const firstActionRef = useRef(null);

  const hasEmergency = turns.some((turn) => turn.emergency === true);
  const isComplete = symptomSummary !== null;
  const isIntakeEnded = hasEmergency || isComplete;
  const notedFields = getNotedFields(symptomSummary);
  const notedConcerns = getNotedConcerns(symptomSummary);
  const hasMissingFields = Array.isArray(symptomSummary?.missing_fields)
    ? symptomSummary.missing_fields.length > 0
    : false;

  useEffect(() => {
    return () => {
      if (slowTimerRef.current !== null) {
        clearTimeout(slowTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(
      textarea.scrollHeight,
      MAX_TEXTAREA_HEIGHT_PX,
    )}px`;
  }, [input]);

  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    if (isNearBottomRef.current) {
      scrollToBottom();
    } else {
      setShowJumpToLatest(true);
    }
  }, [turns.length, isLoading, errorMessage, symptomSummary, showComingSoon]);

  useEffect(() => {
    if (wasLoadingRef.current && !isLoading) {
      textareaRef.current?.focus();
    }
    wasLoadingRef.current = isLoading;
  }, [isLoading]);

  useEffect(() => {
    if (isIntakeEnded && !wasIntakeEndedRef.current) {
      firstActionRef.current?.focus();
    }
    wasIntakeEndedRef.current = isIntakeEnded;
  }, [isIntakeEnded]);

  function scrollToBottom(behavior = getScrollBehavior()) {
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    const targetTop = container.scrollHeight;
    if (typeof container.scrollTo === "function") {
      container.scrollTo({ top: targetTop, behavior });
    } else {
      container.scrollTop = targetTop;
    }
    isNearBottomRef.current = true;
    setShowJumpToLatest(false);
  }

  function handleScroll() {
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    const nearBottom = checkIsNearBottom(container);
    isNearBottomRef.current = nearBottom;
    if (nearBottom) {
      setShowJumpToLatest(false);
    }
  }

  function handleJumpToLatest() {
    scrollToBottom();
  }

  function clearSlowTimer() {
    if (slowTimerRef.current !== null) {
      clearTimeout(slowTimerRef.current);
      slowTimerRef.current = null;
    }
    setIsSlowServer(false);
  }

  async function submitTurns(turnsToSend) {
    setIsLoading(true);
    setErrorMessage("");
    clearSlowTimer();
    slowTimerRef.current = setTimeout(() => {
      setIsSlowServer(true);
    }, SLOW_SERVER_DELAY_MS);

    try {
      const payload = turnsToSend.map(({ role, content }) => ({
        role,
        content,
      }));
      const data = await sendChat(payload);
      const isEmergency = data.emergency === true;
      const replyId = `turn-${nextIdRef.current++}`;

      setTurns((prev) => [
        ...prev,
        {
          id: replyId,
          role: "assistant",
          content: data.reply,
          emergency: isEmergency,
        },
      ]);

      if (
        data.needs_more_info === false &&
        !isEmergency &&
        data.symptom_summary
      ) {
        setSymptomSummary(data.symptom_summary);
      }
    } catch (error) {
      setErrorMessage(
        error?.message ||
          "Something went wrong while contacting the screening service. Please try again.",
      );
    } finally {
      clearSlowTimer();
      setIsLoading(false);
    }
  }

  function handleSend() {
    const trimmed = input.trim();
    if (
      isIntakeEnded ||
      !trimmed ||
      trimmed.length > MAX_MESSAGE_CHARS ||
      isLoading
    ) {
      return;
    }

    const userTurn = {
      id: `turn-${nextIdRef.current++}`,
      role: "user",
      content: trimmed,
    };
    const nextTurns = [...turns, userTurn];

    setTurns(nextTurns);
    setInput("");
    setShowComingSoon(false);
    void submitTurns(nextTurns);
  }

  function handleFormSubmit(event) {
    event.preventDefault();
    handleSend();
  }

  function handleKeyDown(event) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleSend();
    }
  }

  function handleInputChange(event) {
    const value = event.target.value;
    setInput(value.slice(0, MAX_MESSAGE_CHARS));
  }

  function handleRetry() {
    if (isLoading || isIntakeEnded || turns.length === 0) {
      return;
    }
    void submitTurns(turns);
  }

  function handleStartOver() {
    clearSlowTimer();
    setIsLoading(false);
    setTurns([]);
    setInput("");
    setErrorMessage("");
    setSymptomSummary(null);
    setShowComingSoon(false);
    setShowJumpToLatest(false);
    isNearBottomRef.current = true;
    wasLoadingRef.current = false;
    wasIntakeEndedRef.current = false;
    nextIdRef.current = 1;
  }

  const isSendDisabled =
    isLoading ||
    input.trim().length === 0 ||
    input.length > MAX_MESSAGE_CHARS;

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
      {/* Persistent, non-dismissible, non-animated screening disclaimer */}
      <div className="shrink-0">
        <aside
          aria-label="Screening aid disclaimer"
          className="border-b border-hairline bg-canvas-parchment px-md py-sm sm:px-lg"
        >
          <div className="mx-auto flex w-full max-w-3xl items-center gap-sm">
            <InfoIcon />
            <p className="text-caption-strong text-ink">
              Screening aid only, not a medical diagnosis.
            </p>
          </div>
        </aside>

        <header className="border-b border-hairline bg-canvas px-md py-sm sm:px-lg sm:py-md">
          <div className="mx-auto flex w-full max-w-3xl items-center gap-sm">
            <img
              src="/logos/logo-transparent.avif"
              alt=""
              aria-hidden="true"
              className="h-8 w-8 shrink-0 rounded-sm object-contain"
            />
            <div className="min-w-0">
              <h1 className="font-display text-tagline text-ink sm:text-display-md">
                Symptom Screening Chat
              </h1>
              <p className="mt-xxs text-caption text-ink-muted-80">
                Conversation stays in memory only and is cleared when you leave this page.
              </p>
            </div>
          </div>
        </header>
      </div>

      <main className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollContainerRef}
          role="log"
          aria-live="polite"
          aria-label="Conversation"
          tabIndex={0}
          onScroll={handleScroll}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary-focus"
        >
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-md px-md py-lg sm:px-lg">
            {/* Local greeting (never sent to /chat) */}
            <div className="flex justify-start">
              <div className="max-w-[85%] break-words rounded-lg border border-hairline bg-canvas-parchment px-md py-sm text-body text-ink sm:max-w-[75%]">
                <p className="text-caption-strong text-ink-muted-80">Assistant</p>
                <p className="mt-xxs whitespace-pre-wrap">{LOCAL_GREETING}</p>
              </div>
            </div>

            {turns.map((turn) => {
              if (turn.role === "user") {
                return (
                  <div key={turn.id} className="flex justify-end">
                    <div className="max-w-[85%] break-words rounded-lg bg-primary px-md py-sm text-body text-on-primary sm:max-w-[75%]">
                      <p className="sr-only">You</p>
                      <p className="whitespace-pre-wrap">{turn.content}</p>
                    </div>
                  </div>
                );
              }

              if (turn.emergency) {
                return (
                  <div key={turn.id} className="flex justify-start">
                    <div
                      role="alert"
                      className="w-full max-w-[90%] break-words rounded-lg border-2 border-primary-on-dark bg-surface-tile-1 px-md py-md text-on-dark sm:max-w-[80%]"
                    >
                      <div className="flex items-center gap-xs">
                        <EmergencyIcon />
                        <span className="text-caption-strong text-primary-on-dark">
                          Please get medical help now
                        </span>
                      </div>
                      <p className="mt-xs whitespace-pre-wrap text-body text-on-dark">
                        {turn.content}
                      </p>
                    </div>
                  </div>
                );
              }

              return (
                <div key={turn.id} className="flex justify-start">
                  <div className="max-w-[85%] break-words rounded-lg border border-hairline bg-canvas-parchment px-md py-sm text-body text-ink sm:max-w-[75%]">
                    <p className="text-caption-strong text-ink-muted-80">
                      Assistant
                    </p>
                    <p className="mt-xxs whitespace-pre-wrap">{turn.content}</p>
                  </div>
                </div>
              );
            })}

            {isLoading && (
              <div className="flex justify-start">
                <div
                  role="status"
                  className="max-w-[85%] break-words rounded-lg border border-hairline bg-canvas-parchment px-md py-sm text-caption text-ink-muted-80 sm:max-w-[75%]"
                >
                  <p>Assistant is typing...</p>
                  {isSlowServer && (
                    <p className="mt-xxs text-caption text-ink">
                      The server may be waking up, this can take up to a minute.
                    </p>
                  )}
                </div>
              </div>
            )}

            {errorMessage && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-sm rounded-lg border border-ink bg-canvas-parchment px-md py-sm"
              >
                <div className="flex min-w-0 items-center gap-xs">
                  <ErrorIcon />
                  <p className="break-words text-caption text-ink">{errorMessage}</p>
                </div>
                <button
                  type="button"
                  onClick={handleRetry}
                  disabled={isLoading}
                  className="min-h-[44px] shrink-0 rounded-pill border border-primary bg-canvas px-md py-xs text-caption-strong text-primary disabled:border-hairline disabled:text-ink-muted-80"
                >
                  Retry
                </button>
              </div>
            )}

            {isComplete && (
              <section
                aria-label="What I noted"
                className="rounded-lg border border-hairline bg-canvas-parchment p-md text-ink"
              >
                <h2 className="text-body-strong text-ink">What I noted</h2>
                <dl className="mt-xs space-y-xxs">
                  {notedFields.map(({ label, value }) => (
                    <div key={label} className="flex flex-wrap items-baseline gap-xs">
                      <dt className="text-caption-strong text-ink">{label}:</dt>
                      <dd
                        className={`break-words text-body ${
                          value === NOT_PROVIDED ? "text-ink-muted-80" : "text-ink"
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
            )}
          </div>
        </div>

        {showJumpToLatest && (
          <div className="pointer-events-none absolute inset-x-0 bottom-sm flex justify-center px-md">
            <button
              type="button"
              onClick={handleJumpToLatest}
              className="pointer-events-auto min-h-[44px] rounded-pill border border-hairline bg-canvas px-md py-xs text-caption-strong text-primary"
            >
              Jump to latest
            </button>
          </div>
        )}
      </main>

      {isIntakeEnded ? (
        <div className="shrink-0 border-t border-hairline bg-canvas px-md py-sm sm:px-lg">
          {isComplete && hasMissingFields && (
            <div className="mx-auto mb-xs flex w-full max-w-3xl items-center gap-xs">
              <InfoIcon />
              <p className="text-caption text-ink-muted-80">
                Some details are missing, so the result may be less reliable.
              </p>
            </div>
          )}
          <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-sm">
            {isComplete && (
              <>
                <button
                  ref={firstActionRef}
                  type="button"
                  onClick={() => setShowComingSoon(true)}
                  className="min-h-[44px] rounded-pill bg-primary px-[22px] py-[11px] text-body text-on-primary"
                >
                  Continue
                </button>
                {showComingSoon && (
                  <p role="status" className="text-caption text-ink-muted-80">
                    Next step coming soon
                  </p>
                )}
              </>
            )}
            <button
              ref={isComplete ? undefined : firstActionRef}
              type="button"
              onClick={handleStartOver}
              className="min-h-[44px] rounded-pill border border-primary bg-canvas px-[22px] py-[11px] text-body text-primary"
            >
              Start over
            </button>
          </div>
        </div>
      ) : (
        <form
          onSubmit={handleFormSubmit}
          className="shrink-0 border-t border-hairline bg-canvas px-md py-sm sm:px-lg"
        >
          <div className="mx-auto w-full max-w-3xl">
            <label
              htmlFor="symptom-chat-input"
              className="block text-caption-strong text-ink"
            >
              Describe your symptom
            </label>
            <textarea
              ref={textareaRef}
              id="symptom-chat-input"
              rows={1}
              maxLength={MAX_MESSAGE_CHARS}
              value={input}
              onChange={handleInputChange}
              onKeyDown={handleKeyDown}
              disabled={isLoading}
              placeholder="Type your symptom details here..."
              className="mt-xs max-h-[150px] w-full resize-none overflow-y-auto rounded-sm border border-hairline bg-canvas p-sm text-body text-ink placeholder:text-ink-muted-80 disabled:bg-canvas-parchment disabled:text-ink-muted-80"
            />
            <div className="mt-xs flex flex-wrap items-center justify-between gap-sm">
              <span className="text-caption text-ink-muted-80">
                {input.length} / {MAX_MESSAGE_CHARS}
              </span>
              <button
                type="submit"
                disabled={isSendDisabled}
                className="min-h-[44px] rounded-pill bg-primary px-[22px] py-[11px] text-body text-on-primary disabled:bg-surface-chip-translucent disabled:text-ink-muted-80"
              >
                Send
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}

export default Chat;
