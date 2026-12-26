import { InfoIcon } from "./Icons";

export default function DisclaimerBanner() {
  return (
    <aside
      aria-label="Screening aid disclaimer"
      className="border-b border-hairline bg-canvas-parchment px-md py-xs sm:px-lg sm:py-sm"
    >
      <div className="mx-auto flex w-full max-w-3xl items-center gap-sm">
        <InfoIcon />
        <p className="text-caption-strong text-ink">
          Screening aid only, not a medical diagnosis.
        </p>
      </div>
    </aside>
  );
}
