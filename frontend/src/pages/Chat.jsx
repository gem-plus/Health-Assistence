import { useEffect, useRef, useState } from "react";
import { sendChat } from "../api/client";

const MAX_MESSAGE_CHARS = 2000;
const SLOW_SERVER_DELAY_MS = 5000;

const LOCAL_GREETING =
  "Hello. Please describe your symptom — including where it is, how long it has been present, and whether it has changed recently.";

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

function extractRedFlags(response) {
  if (Array.isArray(response?.red_flags) && response.red_flags.length > 0) {
    return response.red_flags;
  }
  if (
    Array.isArray(response?.symptom_summary?.red_flags) &&
    response.symptom_summary.red_flags.length > 0
  ) {
    return response.symptom_summary.red_flags;
  }
  return [];
}

function Chat() {
  const [turns, setTurns] = useState([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSlowServer, setIsSlowServer] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [symptomSummary, setSymptomSummary] = useState(null);
  const [showComingSoon, setShowComingSoon] = useState(false);

  const slowTimerRef = useRef(null);
  const nextIdRef = useRef(1);

  useEffect(() => {
    return () => {
      if (slowTimerRef.current !== null) {
        clearTimeout(slowTimerRef.current);
      }
    };
  }, []);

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
      const redFlags = extractRedFlags(data);
      const replyId = `turn-${nextIdRef.current++}`;

      setTurns((prev) => [
        ...prev,
        {
          id: replyId,
          role: "assistant",
          content: data.reply,
          redFlags,
        },
      ]);

      if (data.needs_more_info === false && data.symptom_summary) {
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
    if (!trimmed || trimmed.length > MAX_MESSAGE_CHARS || isLoading) {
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
    if (isLoading || turns.length === 0) {
      return;
    }
    void submitTurns(turns);
  }

  const isSendDisabled =
    isLoading ||
    input.trim().length === 0 ||
    input.length > MAX_MESSAGE_CHARS;

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      {/* Persistent, non-dismissible, non-animated screening disclaimer */}
      <aside
        aria-label="Screening aid disclaimer"
        className="border-b border-hairline bg-canvas-parchment px-md py-sm sm:px-lg"
      >
        <div className="mx-auto flex max-w-editorial items-center gap-sm">
          <InfoIcon />
          <p className="text-caption-strong text-ink">
            Screening aid only, not a medical diagnosis.
          </p>
        </div>
      </aside>

      <header className="border-b border-hairline bg-canvas px-md py-md sm:px-lg">
        <div className="mx-auto max-w-editorial">
          <h1 className="font-display text-tagline text-ink sm:text-display-md">
            Symptom Screening Chat
          </h1>
          <p className="mt-xxs text-caption text-ink-muted-80">
            Conversation stays in memory only and is cleared when you leave this page.
          </p>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-editorial flex-1 flex-col px-md py-lg sm:px-lg">
        <div
          role="log"
          aria-live="polite"
          aria-label="Symptom screening messages"
          className="flex flex-1 flex-col gap-md"
        >
          {/* Local greeting (never sent to /chat) */}
          <div className="flex justify-start">
            <div className="max-w-[85%] rounded-lg border border-hairline bg-canvas-parchment px-md py-sm text-body text-ink sm:max-w-[75%]">
              <p className="text-caption-strong text-ink-muted-80">Assistant</p>
              <p className="mt-xxs whitespace-pre-wrap">{LOCAL_GREETING}</p>
            </div>
          </div>

          {turns.map((turn) => {
            if (turn.role === "user") {
              return (
                <div key={turn.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-lg bg-primary px-md py-sm text-body text-on-primary sm:max-w-[75%]">
                    <p className="sr-only">You</p>
                    <p className="whitespace-pre-wrap">{turn.content}</p>
                  </div>
                </div>
              );
            }

            if (turn.redFlags && turn.redFlags.length > 0) {
              return (
                <div key={turn.id} className="flex justify-start">
                  <div
                    role="alert"
                    className="w-full max-w-[90%] rounded-lg border-2 border-primary-on-dark bg-surface-tile-1 px-md py-md text-on-dark sm:max-w-[80%]"
                  >
                    <div className="flex items-center gap-xs">
                      <EmergencyIcon />
                      <span className="text-caption-strong text-primary-on-dark">
                        Urgent Safety Alert
                      </span>
                    </div>
                    <p className="mt-xs whitespace-pre-wrap text-body text-on-dark">
                      {turn.content}
                    </p>
                    <p className="mt-xs text-caption text-body-muted">
                      Flagged concern: {turn.redFlags.join(", ")}
                    </p>
                  </div>
                </div>
              );
            }

            return (
              <div key={turn.id} className="flex justify-start">
                <div className="max-w-[85%] rounded-lg border border-hairline bg-canvas-parchment px-md py-sm text-body text-ink sm:max-w-[75%]">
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
                className="max-w-[85%] rounded-lg border border-hairline bg-canvas-parchment px-md py-sm text-caption text-ink-muted-80 sm:max-w-[75%]"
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
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="mt-lg flex flex-wrap items-center justify-between gap-sm rounded-lg border border-ink bg-canvas-parchment px-md py-sm"
          >
            <div className="flex items-center gap-xs">
              <ErrorIcon />
              <p className="text-caption text-ink">{errorMessage}</p>
            </div>
            <button
              type="button"
              onClick={handleRetry}
              disabled={isLoading}
              className="min-h-[44px] rounded-pill border border-primary bg-canvas px-md py-xs text-caption-strong text-primary disabled:border-hairline disabled:text-ink-muted-80"
            >
              Retry
            </button>
          </div>
        )}

        {symptomSummary && (
          <section
            aria-label="Symptom intake complete"
            className="mt-lg rounded-lg border border-hairline bg-canvas-parchment p-md"
          >
            <p className="text-body-strong text-ink">
              Thanks, I have what I need
            </p>
            <div className="mt-sm flex flex-wrap items-center gap-sm">
              <button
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
            </div>
          </section>
        )}

        <form
          onSubmit={handleFormSubmit}
          className="mt-lg border-t border-hairline pt-md"
        >
          <label
            htmlFor="symptom-chat-input"
            className="block text-caption-strong text-ink"
          >
            Describe your symptom
          </label>
          <textarea
            id="symptom-chat-input"
            rows={3}
            maxLength={MAX_MESSAGE_CHARS}
            value={input}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            disabled={isLoading}
            placeholder="Type your symptom details here..."
            className="mt-xs w-full rounded-sm border border-hairline bg-canvas p-sm text-body text-ink placeholder:text-ink-muted-80 disabled:bg-canvas-parchment disabled:text-ink-muted-80"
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
        </form>
      </main>
    </div>
  );
}

export default Chat;
