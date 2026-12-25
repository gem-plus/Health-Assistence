import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import Result from "./Result";

const DISCLAIMER =
  "This tool is a screening aid, not a medical diagnosis. It cannot confirm or rule out any condition. Always consult a qualified healthcare professional.";

const RISK_CASES = [
  {
    level: "low",
    label: "Low concern",
    recommendation:
      "No strong warning signs were detected by this tool, but that does NOT rule anything out; keep an eye on it and see a doctor if it changes, bleeds, itches, or grows.",
    cardClasses: ["border-ink-muted-48", "bg-canvas-parchment"],
    iconClass: "text-primary",
    iconShape: "circle",
  },
  {
    level: "moderate",
    label: "Moderate concern",
    recommendation: "Book an appointment with a doctor or dermatologist soon.",
    cardClasses: ["border-2", "border-primary", "bg-surface-pearl"],
    iconClass: "text-primary",
    iconShape: "circle",
  },
  {
    level: "high",
    label: "High concern",
    recommendation: "Arrange to see a doctor or dermatologist as soon as possible.",
    cardClasses: ["border-2", "border-ink", "bg-canvas-parchment"],
    iconClass: "text-ink",
    iconShape: "triangle",
  },
  {
    level: "urgent",
    label: "Urgent",
    recommendation: "Contact emergency services or a doctor right away.",
    cardClasses: ["border-2", "border-primary-on-dark", "bg-surface-tile-1"],
    iconClass: "text-primary-on-dark",
    iconShape: "polygon",
  },
];

const REASONS = [
  "Reported symptoms include recent changes to the spot or lesion.",
  "The image analysis gave a higher-than-usual score (0.23) to a pattern associated with melanoma.",
];

function makeResult(overrides = {}) {
  return {
    risk_level: "low",
    recommendation: RISK_CASES[0].recommendation,
    reasons: [...REASONS],
    image_findings: {
      probabilities: {
        akiec: 0.01,
        bcc: 0.02,
        bkl: 0.03,
        df: 0.01,
        mel: 0.918273,
        nv: 0.92,
        vasc: 0.01,
      },
      top_class: "TOP_CLASS_SENTINEL",
      flagged_classes: ["FLAGGED_CLASS_SENTINEL"],
      uncertain: false,
    },
    inputs_used: { image: true, symptoms: true },
    disclaimer: DISCLAIMER,
    thresholds_version: "THRESHOLDS_SENTINEL",
    ...overrides,
  };
}

const SYMPTOM_FIELDS = [
  { label: "Symptoms", value: "dark spot" },
  { label: "Location", value: "arm" },
  { label: "Duration", value: "Not provided" },
  { label: "Recent change", value: "Yes" },
  { label: "Bleeding / itching / pain", value: "Not provided" },
];

function renderResult(props = {}) {
  const headingRef = { current: null };
  return render(
    <Result
      result={makeResult()}
      symptomFields={SYMPTOM_FIELDS}
      notedConcerns={[]}
      onRetry={vi.fn()}
      onStartOver={vi.fn()}
      onAddPhoto={vi.fn()}
      headingRef={headingRef}
      {...props}
    />,
  );
}

describe("Result screen", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(RISK_CASES)(
    "renders $level with the exact label, icon, recommendation, reasons, and disclaimer",
    ({ level, label, recommendation, cardClasses, iconClass, iconShape }) => {
      const headingRef = { current: null };
      const { container } = renderResult({
        result: makeResult({ risk_level: level, recommendation }),
        headingRef,
      });

      const heading = screen.getByRole("heading", { name: label });
      expect(heading).toHaveAttribute("tabindex", "-1");
      expect(heading).toHaveFocus();
      expect(heading).toHaveClass("focus-visible:outline-2");
      expect(screen.getByText(recommendation)).toBeInTheDocument();
      expect(screen.getByText(DISCLAIMER)).toBeInTheDocument();
      expect(screen.getByText(DISCLAIMER)).toHaveClass("text-caption");
      expect(screen.getByRole("heading", { name: "Why you are seeing this" })).toBeInTheDocument();
      for (const reason of REASONS) {
        expect(screen.getByText(reason)).toBeInTheDocument();
      }
      expect(screen.getByText(`Result ready: ${label}`).closest("[role='status']")).toHaveAttribute(
        "aria-live",
        "polite",
      );

      const card = heading.closest("section");
      for (const className of cardClasses) {
        expect(card).toHaveClass(className);
      }
      const icon = card.querySelector("svg");
      expect(icon).toHaveClass(iconClass);
      expect(icon).toHaveAttribute("aria-hidden", "true");
      if (iconShape === "circle") {
        expect(icon.querySelector("circle")).toBeTruthy();
      } else if (iconShape === "polygon") {
        expect(icon.querySelector("polygon")).toBeTruthy();
      } else {
        expect(icon.querySelector("polygon")).toBeNull();
        expect(icon.querySelector("path[d^='M10 3']")).toBeTruthy();
      }
    },
  );

  it("keeps the low level calm with no green, checkmark, shield, or success wording", () => {
    const { container } = renderResult({ result: makeResult({ risk_level: "low" }) });
    const card = screen.getByRole("heading", { name: "Low concern" }).closest("section");
    const text = card.textContent.toLowerCase();

    expect(text).not.toMatch(/safe|success|benign|harmless|no worry|all clear/i);
    expect(card.querySelector("svg path[d*='check'], svg polyline")).toBeNull();
    expect(card.className).not.toMatch(/green|emerald|teal|success/);
    expect(container.textContent).not.toMatch(/safe|success|all clear/i);
  });

  it("never exposes top_class, probabilities, flagged_classes, or thresholds_version", () => {
    const { container } = renderResult();
    for (const sentinel of [
      "TOP_CLASS_SENTINEL",
      "FLAGGED_CLASS_SENTINEL",
      "THRESHOLDS_SENTINEL",
      "0.918273",
      "image_findings",
      "thresholds_version",
    ]) {
      expect(container.textContent).not.toContain(sentinel);
    }
  });

  it("hides the reasons section entirely when reasons is empty", () => {
    renderResult({ result: makeResult({ reasons: [] }) });
    expect(screen.queryByRole("heading", { name: "Why you are seeing this" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Low concern" })).toBeInTheDocument();
  });

  it("wraps very long reasons and symptom values without clipping", () => {
    const longReason = "R".repeat(220);
    renderResult({
      result: makeResult({ reasons: [longReason] }),
      symptomFields: [{ label: "Symptoms", value: "S".repeat(180) }],
    });
    expect(screen.getByText(longReason)).toHaveClass("break-words");
    expect(screen.getByText("S".repeat(180))).toHaveClass("break-words");
  });

  it.each([
    [{ image: true, symptoms: true }, "Your symptoms and your photo", false],
    [
      { image: false, symptoms: true },
      "Your symptoms only. Adding a clear photo can give a better result.",
      true,
    ],
    [{ image: true, symptoms: false }, "Your photo only", false],
  ])("renders the basis copy for inputs_used %o", (inputsUsed, expectedCopy, expectsAddPhoto) => {
    const onAddPhoto = vi.fn();
    renderResult({
      result: makeResult({ inputs_used: inputsUsed }),
      onAddPhoto,
    });

    expect(screen.getByRole("heading", { name: "What this is based on" })).toBeInTheDocument();
    expect(screen.getByText(expectedCopy)).toBeInTheDocument();
    if (expectsAddPhoto) {
      fireEvent.click(screen.getByRole("button", { name: "Add a photo" }));
      expect(onAddPhoto).toHaveBeenCalledTimes(1);
    } else {
      expect(screen.queryByRole("button", { name: "Add a photo" })).not.toBeInTheDocument();
    }
  });

  it("shows the neutral missing-details note only when missing_fields is non-empty", () => {
    const { rerender } = renderResult({ hasMissingFields: true });
    const note = screen.getByText(
      "Some details were missing, so this result may be less reliable.",
    );
    expect(note).toHaveClass("text-ink-muted-80");
    expect(note.closest("div").className).not.toMatch(/warning|red|amber/);
    expect(note.parentElement.querySelector("svg")).toHaveClass("text-primary");

    rerender(
      <Result
        result={makeResult()}
        symptomFields={SYMPTOM_FIELDS}
        hasMissingFields={false}
      />,
    );
    expect(
      screen.queryByText("Some details were missing, so this result may be less reliable."),
    ).not.toBeInTheDocument();
  });

  it("shows read-only symptom fields and a photo thumbnail only when a photo was added", () => {
    const { rerender } = renderResult({ photoUrl: "blob:photo-1" });
    expect(screen.getByRole("heading", { name: "What you told me" })).toBeInTheDocument();
    expect(screen.getByAltText("Photo you added")).toHaveAttribute("src", "blob:photo-1");
    expect(screen.getByText("dark spot")).toBeInTheDocument();
    expect(screen.getAllByText("Not provided")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Replace" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();

    rerender(
      <Result
        result={makeResult()}
        symptomFields={SYMPTOM_FIELDS}
        photoUrl={null}
      />,
    );
    expect(screen.queryByAltText("Photo you added")).not.toBeInTheDocument();
  });

  it("copies only the safe plain-text summary and announces Copied", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    renderResult({ photoUrl: "blob:photo-1" });

    fireEvent.click(screen.getByRole("button", { name: "Copy summary" }));

    await waitFor(() => {
      expect(screen.getByText("Copied")).toBeInTheDocument();
    });
    expect(screen.getByText("Copied")).toHaveAttribute("aria-live", "polite");
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0][0];
    expect(copied).toContain("Low concern");
    expect(copied).toContain(RISK_CASES[0].recommendation);
    for (const reason of REASONS) {
      expect(copied).toContain(reason);
    }
    expect(copied).toContain("Symptoms: dark spot");
    expect(copied).toContain("Duration: Not provided");
    expect(copied).toContain(DISCLAIMER);
    for (const sentinel of [
      "TOP_CLASS_SENTINEL",
      "FLAGGED_CLASS_SENTINEL",
      "THRESHOLDS_SENTINEL",
      "0.918273",
      "blob:photo-1",
    ]) {
      expect(copied).not.toContain(sentinel);
    }
  });

  it("announces a friendly message when the clipboard is unavailable", async () => {
    vi.stubGlobal("navigator", { clipboard: undefined });
    renderResult();

    fireEvent.click(screen.getByRole("button", { name: "Copy summary" }));

    await waitFor(() => {
      expect(
        screen.getByText("Could not copy the summary. Please try again."),
      ).toBeInTheDocument();
    });
  });

  it("shows the slow-server note while loading", () => {
    renderResult({ result: null, isLoading: true, isSlowServer: true });

    expect(screen.getByText("Preparing your result...")).toBeInTheDocument();
    const loadingStatus = screen.getByText("Preparing your result...").closest("[role='status']");
    expect(loadingStatus).toHaveAttribute("aria-live", "polite");
    expect(loadingStatus).toHaveFocus();
    expect(
      screen.getByText("The server may be waking up, this can take up to a minute."),
    ).toBeInTheDocument();
  });

  it("shows the friendly error with Retry", () => {
    const onRetry = vi.fn();
    renderResult({
      result: null,
      errorMessage: "The screening service is temporarily unavailable.",
      onRetry,
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "The screening service is temporarily unavailable.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(DISCLAIMER)).not.toBeInTheDocument();
  });

  it("falls back to a friendly error when risk_level is unknown", () => {
    const onRetry = vi.fn();
    renderResult({ result: makeResult({ risk_level: "unknown" }), onRetry });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "We couldn't prepare your result. Please try again.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("keeps Start over reachable in every state and keeps the disclaimer readable", () => {
    const onStartOver = vi.fn();
    const { rerender } = renderResult({ result: null, isLoading: true, onStartOver });
    expect(screen.getByRole("button", { name: "Start over" })).toBeInTheDocument();

    rerender(<Result result={makeResult()} onStartOver={onStartOver} />);
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(onStartOver).toHaveBeenCalledTimes(1);
    expect(screen.getByText(DISCLAIMER)).toBeVisible();
  });

  it("keeps the scrolling result region keyboard-focusable and the copy live region stable", () => {
    const { container } = renderResult();
    const scrollRegion = screen.getByRole("main", { name: "Result details" });
    expect(scrollRegion).toHaveAttribute("tabindex", "0");
    expect(scrollRegion).toHaveClass("focus-visible:outline-primary-focus");
    expect(scrollRegion).toHaveClass("overflow-y-auto");
    const liveRegions = container.querySelectorAll("[role='status'][aria-live='polite']");
    expect(liveRegions).toHaveLength(2);
    expect(liveRegions[1]).toHaveTextContent("");
  });
});
