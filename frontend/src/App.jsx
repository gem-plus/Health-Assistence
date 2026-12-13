import { useState } from "react";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = ["image/jpeg", "image/png"];
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

const RISK_LEVELS = [
  {
    level: "Low",
    label: "Low Risk",
    summary: "Routine monitoring recommended. Re-evaluate if symptoms change.",
    icon: "check",
  },
  {
    level: "Moderate",
    label: "Moderate Risk",
    summary: "Schedule a primary care or dermatology visit for closer review.",
    icon: "info",
  },
  {
    level: "High",
    label: "High Risk",
    summary: "Prompt clinical evaluation advised; model sensitivity flags mel/bcc early.",
    icon: "alert",
  },
  {
    level: "Urgent",
    label: "Urgent Risk",
    summary: "Seek timely medical attention from a qualified healthcare professional.",
    icon: "urgent",
  },
];

function RiskIcon({ type }) {
  if (type === "check") {
    return (
      <svg
        className="h-5 w-5 shrink-0 text-ink"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        aria-hidden="true"
      >
        <circle cx="10" cy="10" r="8" />
        <path d="M6.5 10.2 8.8 12.5 13.5 7.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (type === "info") {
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
  if (type === "alert") {
    return (
      <svg
        className="h-5 w-5 shrink-0 text-ink"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        aria-hidden="true"
      >
        <path
          d="M10 3 2.5 16.5h15L10 3Z"
          strokeLinejoin="round"
        />
        <path d="M10 8v4M10 14.2h.01" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg
      className="h-5 w-5 shrink-0 text-primary"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      aria-hidden="true"
    >
      <polygon points="7,2.5 13,2.5 17.5,7 17.5,13 13,17.5 7,17.5 2.5,13 2.5,7" strokeLinejoin="round" />
      <path d="M10 6.5v4.5M10 13.5h.01" strokeLinecap="round" />
    </svg>
  );
}

function App() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [symptoms, setSymptoms] = useState("");
  const [selectedFile, setSelectedFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [fileError, setFileError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  function handleFileChange(event) {
    const file = event.target.files?.[0];
    setFileError("");
    setStatusMessage("");

    if (!file) {
      setSelectedFile(null);
      setPreviewUrl("");
      return;
    }

    if (!ALLOWED_MIME_TYPES.includes(file.type)) {
      setSelectedFile(null);
      setPreviewUrl("");
      setFileError("Only JPEG and PNG images are accepted.");
      return;
    }

    if (file.size > MAX_IMAGE_BYTES) {
      setSelectedFile(null);
      setPreviewUrl("");
      setFileError("Image must be 5 MB or smaller.");
      return;
    }

    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
  }

  function handleClear() {
    setSymptoms("");
    setSelectedFile(null);
    setPreviewUrl("");
    setFileError("");
    setStatusMessage("");
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setStatusMessage("");

    if (!symptoms.trim() && !selectedFile) {
      setStatusMessage("Enter a symptom description or select a JPEG/PNG image to continue.");
      return;
    }

    setIsSubmitting(true);
    try {
      let imageProbabilities = null;

      if (selectedFile) {
        const formData = new FormData();
        formData.append("file", selectedFile);
        const imgRes = await fetch(`${API_BASE_URL}/image-screen`, {
          method: "POST",
          body: formData,
        });
        if (!imgRes.ok) {
          throw new Error(`Image screening returned status ${imgRes.status}.`);
        }
        const imgData = await imgRes.json();
        imageProbabilities = imgData.probabilities ?? null;
      }

      if (symptoms.trim()) {
        const chatRes = await fetch(`${API_BASE_URL}/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: [{ role: "user", content: symptoms.trim() }],
          }),
        });
        if (!chatRes.ok) {
          throw new Error(`Symptom intake returned status ${chatRes.status}.`);
        }
        const chatData = await chatRes.json();
        setStatusMessage(
          chatData.reply ||
            (imageProbabilities
              ? "Image screening and symptom intake completed."
              : "Symptom intake completed.")
        );
      } else if (imageProbabilities) {
        const assessRes = await fetch(`${API_BASE_URL}/assess`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ image_probabilities: imageProbabilities }),
        });
        if (!assessRes.ok) {
          throw new Error(`Risk assessment returned status ${assessRes.status}.`);
        }
        const assessData = await assessRes.json();
        setStatusMessage(
          `Risk level: ${assessData.risk_level || "assessed"}. ${
            assessData.recommendation || "Consult a qualified healthcare professional."
          }`
        );
      }
    } catch (error) {
      setStatusMessage(
        `Unable to reach the screening backend (${error.message}). Start the FastAPI orchestrator on ${API_BASE_URL} to run live screening.`
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-canvas text-ink">
      {/* Global Nav */}
      <header className="bg-surface-black text-on-dark">
        <nav
          aria-label="Global navigation"
          className="mx-auto flex h-[44px] max-w-store items-center justify-between px-lg"
        >
          <a
            href="#top"
            className="text-nav-link font-semibold text-on-dark no-underline"
          >
            Health Screening
          </a>

          <div className="hidden items-center gap-[20px] min-[834px]:flex">
            <a href="#pipeline" className="text-nav-link text-body-muted no-underline hover:text-on-dark">
              Pipeline
            </a>
            <a href="#workspace" className="text-nav-link text-body-muted no-underline hover:text-on-dark">
              Screening
            </a>
            <a href="#transparency" className="text-nav-link text-body-muted no-underline hover:text-on-dark">
              Performance
            </a>
            <a href="#risk-tiers" className="text-nav-link text-body-muted no-underline hover:text-on-dark">
              Risk Tiers
            </a>
          </div>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-nav-menu"
            className="rounded-sm bg-ink px-sm py-xxs text-nav-link text-on-dark active:scale-95 min-[834px]:hidden"
          >
            {mobileMenuOpen ? "Close" : "Menu"}
          </button>
        </nav>

        {mobileMenuOpen && (
          <div
            id="mobile-nav-menu"
            className="border-t border-surface-tile-2 bg-surface-black px-lg py-sm min-[834px]:hidden"
          >
            <div className="flex flex-col gap-xs">
              <a
                href="#pipeline"
                onClick={() => setMobileMenuOpen(false)}
                className="py-xxs text-caption text-body-muted no-underline"
              >
                Pipeline
              </a>
              <a
                href="#workspace"
                onClick={() => setMobileMenuOpen(false)}
                className="py-xxs text-caption text-body-muted no-underline"
              >
                Screening
              </a>
              <a
                href="#transparency"
                onClick={() => setMobileMenuOpen(false)}
                className="py-xxs text-caption text-body-muted no-underline"
              >
                Performance
              </a>
              <a
                href="#risk-tiers"
                onClick={() => setMobileMenuOpen(false)}
                className="py-xxs text-caption text-body-muted no-underline"
              >
                Risk Tiers
              </a>
            </div>
          </div>
        )}
      </header>

      {/* Frosted Sub-Nav */}
      <div className="frosted-nav sticky top-0 z-20">
        <div className="mx-auto flex h-[52px] max-w-store items-center justify-between px-lg">
          <span className="font-display text-tagline text-ink">
            Health Screening Assistant
          </span>
          <div className="flex items-center gap-lg">
            <a
              href="#transparency"
              className="hidden text-button-utility text-ink no-underline min-[736px]:inline"
            >
              Baseline Metrics
            </a>
            <a
              href="#workspace"
              className="rounded-pill bg-primary px-[16px] py-[6px] text-button-utility text-on-primary no-underline active:scale-95"
            >
              Start Screening
            </a>
          </div>
        </div>
      </div>

      {/* Fixed, Non-Dismissible Screening Aid Disclaimer */}
      <aside
        aria-label="Screening aid notice"
        className="border-b border-hairline bg-canvas-parchment px-lg py-sm"
      >
        <div className="mx-auto flex max-w-editorial items-start gap-sm">
          <svg
            className="mt-[2px] h-5 w-5 shrink-0 text-primary"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            aria-hidden="true"
          >
            <circle cx="10" cy="10" r="8" />
            <path d="M10 9v5M10 6.2h.01" strokeLinecap="round" />
          </svg>
          <p className="text-caption text-ink">
            <strong className="font-semibold">Screening aid only, not a medical diagnosis.</strong>{" "}
            This final-year academic prototype does not provide medical advice or replace evaluation by a qualified healthcare professional.
          </p>
        </div>
      </aside>

      <main id="top">
        {/* Hero Tile (Light) */}
        <section className="bg-canvas px-lg py-xxl md:py-section">
          <div className="mx-auto max-w-editorial text-center">
            <p className="text-caption-strong uppercase tracking-wider text-ink-muted-80">
              Academic Multimodal Prototype
            </p>
            <h1 className="mt-sm font-display text-[28px] font-semibold leading-[1.1] tracking-[-0.28px] text-ink sm:text-[34px] min-[1069px]:text-hero-display">
              Multimodal symptom and skin-lesion screening.
            </h1>
            <p className="mx-auto mt-md max-w-2xl font-display text-lead-airy text-ink-muted-80 md:text-lead">
              Describe your symptoms, optionally upload a lesion photograph, and review structured risk guidance.
            </p>
            <div className="mt-xl flex flex-wrap items-center justify-center gap-md">
              <a
                href="#workspace"
                className="rounded-pill bg-primary px-[22px] py-[11px] text-body text-on-primary no-underline active:scale-95"
              >
                Start Screening
              </a>
              <a
                href="#pipeline"
                className="rounded-pill border border-primary bg-transparent px-[22px] py-[11px] text-body text-primary no-underline active:scale-95"
              >
                How It Works
              </a>
            </div>
          </div>
        </section>

        {/* Pipeline Tile (Dark) */}
        <section id="pipeline" className="bg-surface-tile-1 px-lg py-xxl text-on-dark md:py-section">
          <div className="mx-auto max-w-store">
            <div className="mx-auto max-w-editorial text-center">
              <h2 className="font-display text-display-md text-on-dark md:text-display-lg">
                Three-stage screening pipeline.
              </h2>
              <p className="mt-sm text-lead-airy text-body-muted">
                Every request flows through a thin FastAPI orchestrator, keeping model inference and API keys off the browser.
              </p>
            </div>

            <div className="mt-xxl grid grid-cols-1 gap-lg min-[834px]:grid-cols-3">
              <article className="rounded-lg bg-surface-tile-2 p-lg">
                <p className="text-caption-strong text-primary-on-dark">01 · Symptom Intake</p>
                <h3 className="mt-xs font-display text-tagline text-on-dark">
                  Clarifying Follow-Ups
                </h3>
                <p className="mt-sm text-body text-body-muted">
                  Parses user-described symptoms through an external LLM API and asks targeted clarifying questions.
                </p>
              </article>

              <article className="rounded-lg bg-surface-tile-2 p-lg">
                <p className="text-caption-strong text-primary-on-dark">02 · Image Screening</p>
                <h3 className="mt-xs font-display text-tagline text-on-dark">
                  Seven-Class Lesion Model
                </h3>
                <p className="mt-sm text-body text-body-muted">
                  Sends validated JPEG/PNG uploads to the separate ONNX lesion-model service across classes akiec, bcc, bkl, df, mel, nv, and vasc.
                </p>
              </article>

              <article className="rounded-lg bg-surface-tile-2 p-lg">
                <p className="text-caption-strong text-primary-on-dark">03 · Risk Fusion</p>
                <h3 className="mt-xs font-display text-tagline text-on-dark">
                  Sensitivity-First Triage
                </h3>
                <p className="mt-sm text-body text-body-muted">
                  Combines symptom context and image probabilities, flagging melanoma and basal cell carcinoma at lower thresholds.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* Screening Workspace Tile (Parchment) - No animations or decorative effects */}
        <section id="workspace" className="bg-canvas-parchment px-lg py-xxl md:py-section">
          <div className="mx-auto max-w-editorial">
            <div className="text-center">
              <h2 className="font-display text-display-md text-ink md:text-display-lg">
                Screening workspace.
              </h2>
              <p className="mt-sm text-body text-ink-muted-80">
                Uploaded images and symptom notes are not persisted.
              </p>
            </div>

            <form
              onSubmit={handleSubmit}
              className="mt-xl rounded-lg border border-hairline bg-canvas p-lg"
            >
              <div>
                <label htmlFor="symptom-input" className="block text-body-strong text-ink">
                  Symptom description
                </label>
                <p className="mt-xxs text-caption text-ink-muted-80">
                  Note duration, itching, bleeding, or recent changes in size or color.
                </p>
                <textarea
                  id="symptom-input"
                  rows={4}
                  value={symptoms}
                  onChange={(e) => setSymptoms(e.target.value)}
                  placeholder="Describe what you are noticing..."
                  className="mt-sm w-full rounded-sm border border-hairline bg-canvas p-sm text-body text-ink placeholder:text-ink-muted-48"
                />
              </div>

              <div className="mt-lg border-t border-divider-soft pt-lg">
                <label htmlFor="lesion-upload" className="block text-body-strong text-ink">
                  Optional skin-lesion image
                </label>
                <p className="mt-xxs text-caption text-ink-muted-80">
                  JPEG or PNG only, maximum 5 MB.
                </p>
                <input
                  id="lesion-upload"
                  type="file"
                  accept="image/jpeg,image/png"
                  onChange={handleFileChange}
                  className="mt-sm block w-full text-caption text-ink file:mr-md file:rounded-pill file:border-0 file:bg-surface-pearl file:px-md file:py-xs file:text-caption-strong file:text-ink"
                />

                {fileError && (
                  <p role="alert" className="mt-xs text-caption-strong text-ink">
                    {fileError}
                  </p>
                )}

                {previewUrl && (
                  <div className="mt-md">
                    <img
                      src={previewUrl}
                      alt="Uploaded skin lesion preview"
                      className="max-h-56 rounded-sm border border-hairline object-contain"
                    />
                  </div>
                )}
              </div>

              <div className="mt-xl flex flex-wrap items-center gap-sm">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="rounded-pill bg-primary px-[22px] py-[11px] text-body text-on-primary active:scale-95 disabled:opacity-60"
                >
                  {isSubmitting ? "Screening..." : "Run Screening Check"}
                </button>
                <button
                  type="button"
                  onClick={handleClear}
                  className="rounded-md border-[3px] border-divider-soft bg-surface-pearl px-[14px] py-[8px] text-caption text-ink-muted-80 active:scale-95"
                >
                  Clear
                </button>
              </div>

              {statusMessage && (
                <div
                  role="status"
                  className="mt-lg rounded-sm border border-hairline bg-canvas-parchment p-md text-body text-ink"
                >
                  {statusMessage}
                </div>
              )}
            </form>
          </div>
        </section>

        {/* Baseline Performance & Risk Tiers Tile (Light) */}
        <section id="transparency" className="bg-canvas px-lg py-xxl md:py-section">
          <div className="mx-auto max-w-store">
            <div className="mx-auto max-w-editorial text-center">
              <h2 className="font-display text-display-md text-ink md:text-display-lg">
                Measured baseline performance.
              </h2>
              <p className="mt-sm text-body text-ink-muted-80">
                On the held-out test set, the baseline model achieves approximately 85.7% overall accuracy and 71.3% melanoma recall — roughly 1 in 3 melanomas are missed, many predicted as benign nevi.
              </p>
            </div>

            <div id="risk-tiers" className="mt-xxl grid grid-cols-1 gap-lg sm:grid-cols-2 min-[1069px]:grid-cols-4">
              {RISK_LEVELS.map((tier) => (
                <article
                  key={tier.level}
                  className="rounded-lg border border-hairline bg-canvas p-lg"
                >
                  <div className="flex items-center gap-xs">
                    <RiskIcon type={tier.icon} />
                    <h3 className="text-body-strong text-ink">{tier.label}</h3>
                  </div>
                  <p className="mt-sm text-caption text-ink-muted-80">{tier.summary}</p>
                </article>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-hairline bg-canvas-parchment px-lg py-[64px] text-ink-muted-80">
        <div className="mx-auto max-w-store">
          <div className="grid grid-cols-1 gap-lg sm:grid-cols-2">
            <div>
              <h2 className="text-caption-strong text-ink">Health Screening Assistant</h2>
              <ul className="mt-xs list-none p-0">
                <li>
                  <a href="#pipeline" className="text-dense-link text-ink-muted-80 no-underline hover:text-primary">
                    Screening Pipeline
                  </a>
                </li>
                <li>
                  <a href="#workspace" className="text-dense-link text-ink-muted-80 no-underline hover:text-primary">
                    Screening Workspace
                  </a>
                </li>
                <li>
                  <a href="#transparency" className="text-dense-link text-ink-muted-80 no-underline hover:text-primary">
                    Baseline Performance
                  </a>
                </li>
              </ul>
            </div>
            <div>
              <h2 className="text-caption-strong text-ink">Clinical Boundaries</h2>
              <p className="mt-xs text-caption text-ink-muted-80">
                Academic prototype only. Not a certified medical device. Always consult a qualified clinician for diagnosis or treatment decisions.
              </p>
            </div>
          </div>

          <div className="mt-xl border-t border-hairline pt-lg text-fine-print text-ink-muted-80">
            Health Screening Assistant · Academic Project · Screening Aid Only
          </div>
        </div>
      </footer>
    </div>
  );
}

export default App;
