import { useEffect, useMemo, useRef, useState } from "react";
import { analyzeImage, assess, sendChat } from "../api/client";
import DisclaimerBanner from "../components/DisclaimerBanner";
import { EmergencyIcon, ErrorIcon, InfoIcon, PlusIcon } from "../components/Icons";
import ServiceStatus from "../components/ServiceStatus";
import Result from "./Result";
import { preparePhotoFile } from "../utils/photoFile";

const MAX_MESSAGE_CHARS = 2000;
const SLOW_SERVER_DELAY_MS = 5000;
const NEAR_BOTTOM_THRESHOLD_PX = 80;
const MAX_TEXTAREA_HEIGHT_PX = 150;
const PHOTO_SUCCESS_MESSAGE =
  "Thanks, I received your photo. I will use it together with your symptoms in the next step.";
const PHOTO_SKIP_MESSAGE =
  "No problem. The result will be based on your symptoms only and may be less reliable.";
const PHOTO_TIPS = [
  "Good light",
  "In focus",
  "Spot fills most of the frame",
  "No filters",
];
const CHAT_ROLES = new Set(["user", "assistant"]);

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

function Chat({
  view: controlledView,
  onViewChange,
  isReady = true,
  serviceStatus = "ready",
  onRetryReady,
}) {
  const [turns, setTurns] = useState([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSlowServer, setIsSlowServer] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [symptomSummary, setSymptomSummary] = useState(null);
  const [internalView, setInternalView] = useState("chat");
  const view = controlledView ?? internalView;
  const setView = (nextView) => {
    setInternalView(nextView);
    onViewChange?.(nextView);
  };
  const [assessResult, setAssessResult] = useState(null);
  const [assessSignature, setAssessSignature] = useState(null);
  const [assessError, setAssessError] = useState("");
  const [isAssessing, setIsAssessing] = useState(false);
  const [isAssessSlowServer, setIsAssessSlowServer] = useState(false);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [photoStatus, setPhotoStatus] = useState("none");
  const [photoFile, setPhotoFile] = useState(null);
  const [photoUrl, setPhotoUrl] = useState(null);
  const [photoError, setPhotoError] = useState("");
  const [photoAccepted, setPhotoAccepted] = useState(false);
  const [imageResult, setImageResult] = useState(null);
  const [isPhotoUploading, setIsPhotoUploading] = useState(false);
  const [isPhotoSlowServer, setIsPhotoSlowServer] = useState(false);

  const slowTimerRef = useRef(null);
  const photoSlowTimerRef = useRef(null);
  const assessSlowTimerRef = useRef(null);
  const assessRequestIdRef = useRef(0);
  const resultHeadingRef = useRef(null);
  const photoUrlRef = useRef(null);
  const photoTurnIdRef = useRef(null);
  const photoRequestIdRef = useRef(0);
  const fileInputRef = useRef(null);
  const nextIdRef = useRef(1);
  const scrollContainerRef = useRef(null);
  const textareaRef = useRef(null);
  const isNearBottomRef = useRef(true);
  const hasMountedRef = useRef(false);
  const wasLoadingRef = useRef(false);
  const wasIntakeEndedRef = useRef(false);
  const wasResultViewRef = useRef(false);
  const hasMountedInputRef = useRef(false);
  const firstActionRef = useRef(null);

  const hasEmergency = turns.some((turn) => turn.emergency === true);
  const isComplete = symptomSummary !== null;
  const isIntakeEnded = hasEmergency || isComplete;
  const showPhotoBanner = isComplete && !hasEmergency && photoStatus === "none";
  const canContinue =
    isComplete &&
    !hasEmergency &&
    (photoStatus === "ready" || photoStatus === "skipped");
  const inputSignature = useMemo(
    () => JSON.stringify([symptomSummary, imageResult]),
    [symptomSummary, imageResult],
  );
  const cachedAssessResult =
    assessSignature === inputSignature ? assessResult : null;
  const notedFields = getNotedFields(symptomSummary);
  const notedConcerns = getNotedConcerns(symptomSummary);
  const hasMissingFields = Array.isArray(symptomSummary?.missing_fields)
    ? symptomSummary.missing_fields.length > 0
    : false;

  useEffect(() => {
    const viewport =
      typeof window !== "undefined" ? window.visualViewport : null;
    if (!viewport) {
      return undefined;
    }

    const updateAppHeight = () => {
      document.documentElement.style.setProperty(
        "--app-height",
        `${Math.round(viewport.height)}px`,
      );
    };

    updateAppHeight();
    viewport.addEventListener("resize", updateAppHeight);
    return () => {
      viewport.removeEventListener("resize", updateAppHeight);
      document.documentElement.style.removeProperty("--app-height");
    };
  }, []);

  useEffect(() => {
    return () => {
      if (slowTimerRef.current !== null) {
        clearTimeout(slowTimerRef.current);
      }
      if (photoSlowTimerRef.current !== null) {
        clearTimeout(photoSlowTimerRef.current);
      }
      if (assessSlowTimerRef.current !== null) {
        clearTimeout(assessSlowTimerRef.current);
      }
      assessRequestIdRef.current += 1;
      if (photoUrlRef.current && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(photoUrlRef.current);
      }
      photoUrlRef.current = null;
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
  }, [
    turns.length,
    isLoading,
    errorMessage,
    symptomSummary,
    photoStatus,
    photoError,
    photoAccepted,
    isPhotoUploading,
    isPhotoSlowServer,
  ]);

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

  useEffect(() => {
    if (!hasMountedInputRef.current) {
      hasMountedInputRef.current = true;
      return;
    }
    clearAssessCache();
  }, [inputSignature]);

  useEffect(() => {
    if (view === "chat" && wasResultViewRef.current) {
      firstActionRef.current?.focus();
    }
    wasResultViewRef.current = view === "result";
  }, [view]);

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
      const payload = turnsToSend
        .filter(({ role }) => CHAT_ROLES.has(role))
        .map(({ role, content }) => ({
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
      !isReady ||
      isIntakeEnded ||
      !trimmed ||
      trimmed.length > MAX_MESSAGE_CHARS ||
      isLoading ||
      isPhotoUploading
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
    if (isLoading || isPhotoUploading || isIntakeEnded || turns.length === 0) {
      return;
    }
    void submitTurns(turns);
  }

  function clearPhotoSlowTimer() {
    if (photoSlowTimerRef.current !== null) {
      clearTimeout(photoSlowTimerRef.current);
      photoSlowTimerRef.current = null;
    }
    setIsPhotoSlowServer(false);
  }

  function clearAssessSlowTimer() {
    if (assessSlowTimerRef.current !== null) {
      clearTimeout(assessSlowTimerRef.current);
      assessSlowTimerRef.current = null;
    }
    setIsAssessSlowServer(false);
  }

  function clearAssessCache() {
    assessRequestIdRef.current += 1;
    clearAssessSlowTimer();
    setIsAssessing(false);
    setAssessError("");
    setAssessResult(null);
    setAssessSignature(null);
  }

  async function runAssess(signature) {
    const requestId = ++assessRequestIdRef.current;
    setIsAssessing(true);
    setAssessError("");
    clearAssessSlowTimer();
    assessSlowTimerRef.current = setTimeout(() => {
      setIsAssessSlowServer(true);
    }, SLOW_SERVER_DELAY_MS);

    try {
      const data = await assess({
        imageProbabilities: imageResult?.probabilities ?? null,
        symptomSummary,
      });
      if (requestId !== assessRequestIdRef.current) {
        return;
      }
      setAssessResult(data);
      setAssessSignature(signature);
    } catch (error) {
      if (requestId !== assessRequestIdRef.current) {
        return;
      }
      setAssessError(
        error?.message || "We couldn't prepare your result. Please try again.",
      );
    } finally {
      if (requestId === assessRequestIdRef.current) {
        clearAssessSlowTimer();
        setIsAssessing(false);
      }
    }
  }

  function handleContinue() {
    if (
      hasEmergency ||
      !isComplete ||
      (photoStatus !== "ready" && photoStatus !== "skipped")
    ) {
      return;
    }
    setView("result");
    if (cachedAssessResult || isAssessing) {
      return;
    }
    void runAssess(inputSignature);
  }

  function handleAssessRetry() {
    if (isAssessing || !isComplete || hasEmergency) {
      return;
    }
    void runAssess(inputSignature);
  }

  function handleAddPhotoFromResult() {
    clearAssessCache();
    handleRemovePhoto();
    setView("chat");
    setShowJumpToLatest(false);
  }

  function revokePhotoUrl() {
    if (photoUrlRef.current && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(photoUrlRef.current);
    }
    photoUrlRef.current = null;
    setPhotoUrl(null);
  }

  function openPhotoPicker() {
    fileInputRef.current?.click();
  }

  function removePhotoTurn() {
    const turnId = photoTurnIdRef.current;
    photoTurnIdRef.current = null;
    if (turnId !== null) {
      setTurns((prev) => prev.filter((turn) => turn.id !== turnId));
    }
  }

  async function uploadPhoto(fileToSend) {
    const requestId = ++photoRequestIdRef.current;
    setIsPhotoUploading(true);
    setPhotoError("");
    setPhotoAccepted(false);
    clearPhotoSlowTimer();
    photoSlowTimerRef.current = setTimeout(() => {
      setIsPhotoSlowServer(true);
    }, SLOW_SERVER_DELAY_MS);

    try {
      const result = await analyzeImage(fileToSend);
      if (requestId !== photoRequestIdRef.current) {
        return;
      }
      // Kept in memory only. Never rendered in the chat.
      setImageResult(result);
      setPhotoAccepted(true);
      setPhotoStatus("ready");
    } catch (error) {
      if (requestId !== photoRequestIdRef.current) {
        return;
      }
      setPhotoStatus("error");
      setPhotoError(
        error?.message || "We couldn't check your photo. Please try again.",
      );
    } finally {
      if (requestId === photoRequestIdRef.current) {
        clearPhotoSlowTimer();
        setIsPhotoUploading(false);
      }
    }
  }

  async function handlePhotoSelected(event) {
    const selected = event.target.files?.[0] ?? null;
    event.target.value = "";
    if (!selected) {
      return;
    }

    let preparedFile;
    try {
      preparedFile = await preparePhotoFile(selected);
    } catch (error) {
      photoRequestIdRef.current += 1;
      revokePhotoUrl();
      removePhotoTurn();
      setPhotoFile(null);
      setImageResult(null);
      setPhotoAccepted(false);
      setPhotoStatus("error");
      setPhotoError(error?.message || "Please choose a JPEG or PNG photo.");
      return;
    }

    photoRequestIdRef.current += 1;
    revokePhotoUrl();
    const nextUrl = URL.createObjectURL(preparedFile);
    photoUrlRef.current = nextUrl;
    setPhotoUrl(nextUrl);
    setPhotoFile(preparedFile);
    setImageResult(null);
    setPhotoAccepted(false);
    setPhotoStatus("uploading");

    const previousTurnId = photoTurnIdRef.current;
    const photoTurnId = `photo-${nextIdRef.current++}`;
    photoTurnIdRef.current = photoTurnId;
    setTurns((prev) => [
      ...prev.filter((turn) => turn.id !== previousTurnId),
      { id: photoTurnId, role: "photo" },
    ]);

    void uploadPhoto(preparedFile);
  }

  function handleRetryPhoto() {
    if (!photoFile || isPhotoUploading) {
      return;
    }
    void uploadPhoto(photoFile);
  }

  function handleRemovePhoto() {
    photoRequestIdRef.current += 1;
    clearPhotoSlowTimer();
    setIsPhotoUploading(false);
    revokePhotoUrl();
    removePhotoTurn();
    setPhotoFile(null);
    setImageResult(null);
    setPhotoAccepted(false);
    setPhotoError("");
    setPhotoStatus("none");
  }

  function handlePhotoImageLoad() {
    if (isNearBottomRef.current) {
      scrollToBottom();
    }
  }

  function handleSkipPhoto() {
    setPhotoStatus("skipped");
  }

  function handleStartOver() {
    clearAssessCache();
    clearSlowTimer();
    clearPhotoSlowTimer();
    photoRequestIdRef.current += 1;
    setIsLoading(false);
    setIsPhotoUploading(false);
    revokePhotoUrl();
    removePhotoTurn();
    setPhotoFile(null);
    setImageResult(null);
    setPhotoAccepted(false);
    setPhotoError("");
    setPhotoStatus("none");
    setTurns([]);
    setInput("");
    setErrorMessage("");
    setSymptomSummary(null);
    setView("chat");
    setShowJumpToLatest(false);
    isNearBottomRef.current = true;
    wasLoadingRef.current = false;
    wasIntakeEndedRef.current = false;
    wasResultViewRef.current = false;
    nextIdRef.current = 1;
  }

  const showServiceOverlay = view === "chat" && !isReady;
  const isSendDisabled =
    !isReady ||
    isLoading ||
    isPhotoUploading ||
    input.trim().length === 0 ||
    input.length > MAX_MESSAGE_CHARS;

  return (
    <div className="app-shell flex min-h-0 flex-col overflow-hidden bg-canvas text-ink">
      {/* Persistent, non-dismissible, non-animated screening disclaimer */}
      <div className="shrink-0">
        <DisclaimerBanner />

        <header className="border-b border-hairline bg-canvas px-md py-xs sm:px-lg sm:py-md">
          <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-sm">
            <div className="flex min-w-0 items-center gap-sm">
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
            {view === "chat" && (
              <ServiceStatus
                status={serviceStatus}
                onRetry={onRetryReady}
                className="shrink-0"
              />
            )}
          </div>
        </header>
      </div>

      {view === "result" ? (
        <Result
          result={cachedAssessResult}
          isLoading={isAssessing}
          isSlowServer={isAssessSlowServer}
          errorMessage={assessError}
          symptomFields={notedFields}
          notedConcerns={notedConcerns}
          hasMissingFields={hasMissingFields}
          photoUrl={photoUrl}
          onRetry={handleAssessRetry}
          onStartOver={handleStartOver}
          onAddPhoto={handleAddPhotoFromResult}
          headingRef={resultHeadingRef}
        />
      ) : (
        <>
          <main className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={scrollContainerRef}
              role="log"
              aria-live="polite"
              aria-label="Conversation"
              tabIndex={0}
              onScroll={handleScroll}
              className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary-focus"
            >
              <div className="mx-auto flex w-full max-w-3xl flex-col gap-md px-md py-md sm:px-lg sm:py-lg">
                {/* Local greeting (never sent to /chat) */}
                <div className="flex justify-start">
                  <div className="max-w-[85%] break-words rounded-lg border border-hairline bg-canvas-parchment px-md py-sm text-body text-ink sm:max-w-[75%]">
                    <p className="text-caption-strong text-ink-muted-80">Assistant</p>
                    <p className="mt-xxs whitespace-pre-wrap">{LOCAL_GREETING}</p>
                  </div>
                </div>

                {turns.map((turn) => {
                  if (turn.role === "photo") {
                    return (
                      <div key={turn.id}>
                        <div className="flex justify-end">
                          <div className="max-w-[85%] rounded-lg border border-hairline bg-canvas-parchment px-sm py-sm sm:max-w-[75%]">
                            <p className="sr-only">You</p>
                            <img
                              src={photoUrl}
                              alt="Photo you added"
                              width="200"
                              height="150"
                              onLoad={handlePhotoImageLoad}
                              className="block aspect-[4/3] h-auto w-[200px] max-w-full rounded-sm border border-hairline bg-canvas object-contain"
                            />
                            <p className="mt-xs text-caption text-ink-muted-80">
                              Photo added
                            </p>
                            <div className="mt-xs flex flex-wrap gap-xs">
                              <button
                                type="button"
                                onClick={openPhotoPicker}
                                disabled={isPhotoUploading}
                                className="min-h-[44px] rounded-md border border-hairline bg-surface-pearl px-[14px] py-xs text-caption text-ink-muted-80 disabled:text-ink-muted-80"
                              >
                                Replace
                              </button>
                              <button
                                type="button"
                                onClick={handleRemovePhoto}
                                disabled={isPhotoUploading}
                                className="min-h-[44px] rounded-md border border-hairline bg-surface-pearl px-[14px] py-xs text-caption text-ink-muted-80 disabled:text-ink-muted-80"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        </div>
                        {photoAccepted && (
                          <div className="mt-sm flex justify-start">
                            <div
                              role="status"
                              aria-live="polite"
                              className="max-w-[85%] break-words rounded-lg border border-hairline bg-canvas-parchment px-md py-sm text-body text-ink sm:max-w-[75%]"
                            >
                              <p className="text-caption-strong text-ink-muted-80">
                                Assistant
                              </p>
                              <p className="mt-xxs whitespace-pre-wrap">
                                {PHOTO_SUCCESS_MESSAGE}
                              </p>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  }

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

                {isPhotoUploading && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="max-w-[85%] break-words rounded-lg border border-hairline bg-canvas-parchment px-md py-sm text-caption text-ink-muted-80 sm:max-w-[75%]"
                  >
                    <p>Checking your photo...</p>
                    {isPhotoSlowServer && (
                      <p className="mt-xxs text-caption text-ink">
                        The server may be waking up, this can take up to a minute.
                      </p>
                    )}
                  </div>
                )}

                {photoError && (
                  <div
                    role="alert"
                    aria-live="assertive"
                    className="flex flex-wrap items-center justify-between gap-sm rounded-lg border border-ink bg-canvas-parchment px-md py-sm"
                  >
                    <div className="flex min-w-0 items-center gap-xs">
                      <ErrorIcon />
                      <p className="break-words text-caption text-ink">{photoError}</p>
                    </div>
                    <div className="flex flex-wrap gap-xs">
                      {photoFile && (
                        <button
                          type="button"
                          onClick={handleRetryPhoto}
                          disabled={isPhotoUploading}
                          className="min-h-[44px] shrink-0 rounded-pill border border-primary bg-canvas px-md py-xs text-caption-strong text-primary disabled:border-hairline disabled:text-ink-muted-80"
                        >
                          Retry
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleRemovePhoto}
                        disabled={isPhotoUploading}
                        className="min-h-[44px] shrink-0 rounded-md border border-hairline bg-surface-pearl px-[14px] py-xs text-caption text-ink-muted-80"
                      >
                        Remove
                      </button>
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

                {showPhotoBanner && (
                  <section
                    aria-label="Add a photo of the spot"
                    className="rounded-lg border border-hairline bg-canvas-parchment p-md text-ink"
                  >
                    <div className="flex items-start gap-xs">
                      <InfoIcon />
                      <div className="min-w-0">
                        <h2 className="text-body-strong text-ink">
                          Add a photo of the spot
                        </h2>
                        <p className="mt-xxs text-caption text-ink-muted-80">
                          A clear, well-lit, close-up photo helps this tool give a
                          better result.
                        </p>
                        <ul className="mt-xs list-disc space-y-xxs pl-lg text-caption text-ink">
                          {PHOTO_TIPS.map((tip) => (
                            <li key={tip}>{tip}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                    <div className="mt-sm flex flex-wrap gap-xs">
                      <button
                        ref={firstActionRef}
                        type="button"
                        onClick={openPhotoPicker}
                        className="min-h-[44px] rounded-pill bg-primary px-[22px] py-[11px] text-body text-on-primary"
                      >
                        Add photo
                      </button>
                      <button
                        type="button"
                        onClick={handleSkipPhoto}
                        className="min-h-[44px] rounded-pill border border-primary bg-canvas px-[22px] py-[11px] text-body text-primary"
                      >
                        Skip for now
                      </button>
                    </div>
                  </section>
                )}

                {isComplete && photoStatus === "skipped" && (
                  <div className="flex justify-start">
                    <div
                      role="status"
                      aria-live="polite"
                      className="max-w-[85%] break-words rounded-lg border border-hairline bg-canvas-parchment px-md py-sm text-body text-ink sm:max-w-[75%]"
                    >
                      <p className="text-caption-strong text-ink-muted-80">
                        Assistant
                      </p>
                      <p className="mt-xxs whitespace-pre-wrap">{PHOTO_SKIP_MESSAGE}</p>
                    </div>
                  </div>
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

          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png"
            aria-label="Choose a photo"
            tabIndex={-1}
            onChange={handlePhotoSelected}
            className="sr-only"
          />

          {isIntakeEnded ? (
            <div className="shrink-0 border-t border-hairline bg-canvas px-md py-xs sm:px-lg sm:py-sm">
              {isComplete && hasMissingFields && (
                <div className="mx-auto mb-xs flex w-full max-w-3xl items-center gap-xs">
                  <InfoIcon />
                  <p className="text-caption text-ink-muted-80">
                    Some details are missing, so the result may be less reliable.
                  </p>
                </div>
              )}
              <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-sm">
                {canContinue && (
                  <button
                    ref={firstActionRef}
                    type="button"
                    onClick={handleContinue}
                    className="min-h-[44px] rounded-pill bg-primary px-[22px] py-[11px] text-body text-on-primary"
                  >
                    Continue
                  </button>
                )}
                <button
                  ref={isIntakeEnded && !showPhotoBanner && !canContinue ? firstActionRef : undefined}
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
              className="shrink-0 border-t border-hairline bg-canvas px-md py-xs sm:px-lg sm:py-sm"
            >
              <div className="mx-auto w-full max-w-3xl">
                <label
                  htmlFor="symptom-chat-input"
                  className="block text-caption-strong text-ink"
                >
                  Describe your symptom
                </label>
                <div className="mt-xs flex items-start gap-xs">
                  <button
                    type="button"
                    aria-label="Add a photo"
                    onClick={openPhotoPicker}
                    disabled={isLoading || isPhotoUploading}
                    className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full border border-hairline bg-canvas-parchment text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-focus disabled:text-ink-muted-80"
                  >
                    <PlusIcon />
                  </button>
                  <textarea
                    ref={textareaRef}
                    id="symptom-chat-input"
                    rows={1}
                    maxLength={MAX_MESSAGE_CHARS}
                    value={input}
                    onChange={handleInputChange}
                    onKeyDown={handleKeyDown}
                    disabled={isLoading || isPhotoUploading}
                    placeholder="Type your symptom details here..."
                    className="max-h-[150px] min-h-[44px] min-w-0 flex-1 resize-none overflow-y-auto rounded-sm border border-hairline bg-canvas p-sm text-body text-ink placeholder:text-ink-muted-80 disabled:bg-canvas-parchment disabled:text-ink-muted-80"
                  />
                </div>
                <div className="mt-xs flex flex-wrap items-center justify-between gap-sm">
                  <span className="text-caption text-ink-muted-80">
                    {input.length} / {MAX_MESSAGE_CHARS}
                  </span>
                  <div className="group relative inline-flex">
                    <button
                      type="submit"
                      disabled={isSendDisabled}
                      className="min-h-[44px] rounded-pill bg-primary px-[22px] py-[11px] text-body text-on-primary disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Send
                    </button>
                    {showServiceOverlay && (
                      <div
                        role="status"
                        aria-live="polite"
                        className="pointer-events-none absolute bottom-full right-0 z-20 mb-2 hidden w-[min(18rem,calc(100vw-2rem))] rounded-md border border-hairline bg-canvas px-sm py-xs text-caption text-ink shadow-sm group-hover:block group-focus-within:block"
                      >
                        Service is not ready yet. It may take a minute to wake up.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </form>
          )}
        </>
      )}
    </div>
  );
}

export default Chat;







