import { lazy, Suspense, useEffect, useState } from "react";
import HeroFallback from "./HeroFallback";

// One-line swap point for the landing visual. Nothing else imports the Orb chain.
const LazyHeroVisual = lazy(() => import("./OrbBackground"));

function getHeavyVisualBlockReason() {
  if (typeof window === "undefined") {
    return "no window";
  }

  if (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return "prefers-reduced-motion";
  }

  const connection =
    navigator.connection ||
    navigator.mozConnection ||
    navigator.webkitConnection;
  if (connection?.saveData === true) {
    return "saveData";
  }

  if (
    typeof navigator.hardwareConcurrency === "number" &&
    navigator.hardwareConcurrency <= 2
  ) {
    return "low hardwareConcurrency";
  }

  if (
    typeof navigator.deviceMemory === "number" &&
    navigator.deviceMemory <= 2
  ) {
    return "low deviceMemory";
  }

  try {
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl2", {
      failIfMajorPerformanceCaveat: false,
    });
    if (!gl) {
      return "WebGL2 unavailable";
    }
  } catch {
    return "WebGL2 probe error";
  }

  return null;
}

export default function HeroVisual() {
  const [allowImport, setAllowImport] = useState(false);
  const [orbFailed, setOrbFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let idleId = null;
    let timeoutId = null;
    let rafId = null;

    const schedule = () => {
      // Wait for first paint before starting the idle callback.
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const blockReason = getHeavyVisualBlockReason();
        if (blockReason) {
          if (import.meta.env.DEV) {
            console.warn(`[HeroVisual] Orb skipped: ${blockReason}`);
          }
          return;
        }
        if (cancelled) {
          return;
        }
        if (typeof window.requestIdleCallback === "function") {
          idleId = window.requestIdleCallback(
            () => {
              idleId = null;
              if (!cancelled) {
                setAllowImport(true);
              }
            },
            { timeout: 500 },
          );
        } else {
          timeoutId = window.setTimeout(() => {
            timeoutId = null;
            if (!cancelled) {
              setAllowImport(true);
            }
          }, 1);
        }
      });
    };

    const onVisibilityChange = () => {
      if (!document.hidden) {
        schedule();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    schedule();

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
      if (idleId !== null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
    >
      <Suspense fallback={<HeroFallback />}>
        {allowImport && !orbFailed ? (
          <LazyHeroVisual onFailure={() => setOrbFailed(true)} />
        ) : (
          <HeroFallback />
        )}
      </Suspense>
    </div>
  );
}
