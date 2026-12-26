import { useEffect } from "react";
import DisclaimerBanner from "../components/DisclaimerBanner";
import HeroVisual from "../components/HeroVisual";

const HOW_IT_WORKS = [
  {
    number: "1",
    title: "Describe your symptom: ",
    text: "answer a few short questions.",
  },
  {
    number: "2",
    title: "Add a photo: ",
    text: "optional, but it improves the result.",
  },
  {
    number: "3",
    title: "Get guidance: ",
    text: "see how soon to talk to a doctor, and why.",
  },
];

const LIMITATIONS = [
  "It cannot diagnose or rule out any condition",
  "It can miss serious conditions",
  "If you are worried or something changes, see a doctor no matter what this tool says",
  "If you have an emergency symptom, call your local emergency number",
];

export default function Landing({ onStart }) {
  useEffect(() => {
    document.documentElement.classList.add("landing-view");
    document.body.classList.add("landing-view");
    return () => {
      document.documentElement.classList.remove("landing-view");
      document.body.classList.remove("landing-view");
    };
  }, []);

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-md focus:top-xs focus:z-50 focus:rounded-pill focus:bg-primary focus:px-lg focus:py-sm focus:text-body focus:text-on-primary"
      >
        Skip to main content
      </a>

      <div className="sticky top-0 z-20 bg-canvas">
        <DisclaimerBanner />
      </div>

      <main id="main-content" tabIndex={-1} className="outline-none">
        <section className="relative isolate flex min-h-[560px] items-center overflow-hidden border-b border-hairline bg-canvas-parchment sm:min-h-[620px]">
          <div className="pointer-events-none absolute inset-0 z-0">
            <HeroVisual />
          </div>

          <div className="relative z-10 mx-auto w-full max-w-editorial px-lg py-xxl sm:px-xl sm:py-section">
            <div className="mx-auto max-w-xl rounded-lg bg-canvas px-lg py-lg sm:px-xl sm:py-xl">
              <h1 className="text-display-md text-ink sm:text-display-lg lg:text-hero-display">
                Describe it. Add a photo. Know what to do next.
              </h1>
              <p className="mt-lg text-body text-ink">
                A screening aid that looks at your symptoms and a photo of a skin
                spot, then suggests how soon to see a doctor.
              </p>
              <div className="mt-xl">
                <button
                  type="button"
                  onClick={onStart}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-pill bg-primary px-[22px] py-[11px] text-body text-on-primary"
                >
                  Start screening
                </button>
                <p className="mt-sm text-caption text-ink-muted-80">
                  Takes about two minutes. No account needed.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section
          aria-labelledby="how-it-works-heading"
          className="border-b border-hairline bg-canvas"
        >
          <div className="mx-auto w-full max-w-editorial px-lg py-xxl sm:px-xl">
            <h2
              id="how-it-works-heading"
              className="text-tagline text-ink"
            >
              How it works
            </h2>
            <ol className="mt-lg grid gap-lg sm:grid-cols-3">
              {HOW_IT_WORKS.map((step) => (
                <li key={step.number} className="rounded-lg border border-hairline bg-surface-pearl p-lg">
                  <p className="text-caption-strong text-primary">{step.number}</p>
                  <h3 className="mt-xs text-body-strong text-ink">{step.title}</h3>
                  <p className="mt-xxs text-body text-ink">{step.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section
          aria-labelledby="cannot-do-heading"
          className="border-b border-hairline bg-canvas-parchment"
        >
          <div className="mx-auto w-full max-w-editorial px-lg py-xxl sm:px-xl">
            <h2 id="cannot-do-heading" className="text-tagline text-ink">
              What this tool cannot do
            </h2>
            <ul className="mt-lg list-disc space-y-sm pl-lg text-body text-ink">
              {LIMITATIONS.map((item) => (
                <li key={item} className="pl-xxs">
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section
          aria-labelledby="privacy-heading"
          className="border-b border-hairline bg-canvas"
        >
          <div className="mx-auto w-full max-w-editorial px-lg py-xxl sm:px-xl">
            <h2 id="privacy-heading" className="text-tagline text-ink">
              Your privacy
            </h2>
            <p className="mt-lg max-w-3xl text-body text-ink">
              This app does not save your conversation or your photo. Your text
              is processed by an external AI service, and your photo is analyzed
              on a separate server. Do not include your name or other identifying
              details.
            </p>
          </div>
        </section>
      </main>

      <footer className="bg-canvas-parchment px-lg py-lg sm:px-xl">
        <div className="mx-auto w-full max-w-editorial">
          <p className="text-fine-print text-ink-muted-80">
            Academic project. Not a medical device.
          </p>
        </div>
      </footer>
    </div>
  );
}
