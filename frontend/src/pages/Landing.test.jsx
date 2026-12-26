import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const orbState = {
  mounts: 0,
  unmounts: 0,
  cleanups: 0,
  importReads: 0,
  failNext: false,
};

vi.mock("../components/OrbBackground", () => ({
  get default() {
    orbState.importReads += 1;
    return function OrbBackgroundStub({ onFailure }) {
      useEffect(() => {
        orbState.mounts += 1;
        if (orbState.failNext) {
          orbState.failNext = false;
          onFailure?.();
        }
        return () => {
          orbState.unmounts += 1;
          orbState.cleanups += 1;
        };
      }, []);
      return <canvas data-testid="orb-stub-canvas" />;
    };
  },
}));

import App from "../App";

const FORBIDDEN = [
  "detect cancer",
  "identify melanoma",
  "AI doctor",
  "85.7",
  "71.3",
  "%",
  "accurate",
  "safe",
  "benign",
  "reliable",
  "instant results",
];

let idleCallbacks;
let idleOptions;
let fakeGl;
let originalGetContext;

function installBrowserMocks({ reducedMotion = false, webgl = true } = {}) {
  idleCallbacks = [];
  idleOptions = [];
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation((query) => ({
    matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
  vi.stubGlobal("requestIdleCallback", vi.fn((cb, options) => {
    idleCallbacks.push(cb);
    idleOptions.push(options);
    return idleCallbacks.length;
  }));
  vi.stubGlobal("cancelIdleCallback", vi.fn());
  vi.stubGlobal("requestAnimationFrame", vi.fn((cb) => {
    cb(0);
    return 1;
  }));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  fakeGl = {
    getExtension: vi.fn(() => ({ loseContext: vi.fn() })),
  };
  originalGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = vi.fn(function getContext(type) {
    if (type === "webgl2") {
      return webgl ? fakeGl : null;
    }
    return null;
  });
}

function flushIdle() {
  act(() => {
    while (idleCallbacks.length > 0) {
      idleCallbacks.shift()();
    }
  });
}

describe("Landing page", () => {
  beforeEach(() => {
    orbState.mounts = 0;
    orbState.unmounts = 0;
    orbState.cleanups = 0;
    orbState.importReads = 0;
    orbState.failNext = false;
    installBrowserMocks();
    Object.defineProperty(navigator, "connection", {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(navigator, "hardwareConcurrency", {
      value: 8,
      configurable: true,
    });
    Object.defineProperty(navigator, "deviceMemory", {
      value: 8,
      configurable: true,
    });
  });

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    document.documentElement.classList.remove("landing-view");
    document.body.classList.remove("landing-view");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders the banner, h1, button, all four sections, footer, and skip link with exact copy", () => {
    render(<App />);

    expect(
      screen.getByText("Screening aid only, not a medical diagnosis."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Skip to main content" })).toHaveAttribute(
      "href",
      "#main-content",
    );
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Describe it. Add a photo. Know what to do next.",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "A screening aid that looks at your symptoms and a photo of a skin spot, then suggests how soon to see a doctor.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Start screening" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Takes about two minutes. No account needed."),
    ).toBeInTheDocument();

    expect(screen.getByRole("heading", { name: "How it works" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "What this tool cannot do" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Your privacy" })).toBeInTheDocument();

    const steps = screen.getAllByRole("listitem");
    expect(steps[0].textContent).toBe("1Describe your symptom: answer a few short questions.");
    expect(steps[1].textContent).toBe("2Add a photo: optional, but it improves the result.");
    expect(steps[2].textContent).toBe("3Get guidance: see how soon to talk to a doctor, and why.");

    const limitations = screen.getAllByRole("listitem").slice(3);
    expect(limitations.map((li) => li.textContent)).toEqual([
      "It cannot diagnose or rule out any condition",
      "It can miss serious conditions",
      "If you are worried or something changes, see a doctor no matter what this tool says",
      "If you have an emergency symptom, call your local emergency number",
    ]);

    expect(
      screen.getByText(
        "This app does not save your conversation or your photo. Your text is processed by an external AI service, and your photo is analyzed on a separate server. Do not include your name or other identifying details.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Academic project. Not a medical device."),
    ).toBeInTheDocument();
  });

  it("contains none of the forbidden claims", () => {
    const { container } = render(<App />);
    const text = container.textContent.toLowerCase();
    for (const phrase of FORBIDDEN) {
      expect(text).not.toContain(phrase.toLowerCase());
    }
  });

  it("mounts the visual only after idle and keeps Start clickable before it mounts", () => {
    render(<App />);

    expect(orbState.importReads).toBe(0);
    expect(orbState.mounts).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Start screening" }));
    expect(screen.getByRole("log", { name: "Conversation" })).toBeInTheDocument();

    flushIdle();
    expect(orbState.importReads).toBe(0);
    expect(orbState.mounts).toBe(0);
  });

  it("mounts the visual after idle on a capable device and unmounts it on Start", async () => {
    const { container } = render(<App />);

    expect(orbState.mounts).toBe(0);
    flushIdle();

    await waitFor(() => {
      expect(orbState.mounts).toBe(1);
    });
    expect(screen.getByTestId("orb-stub-canvas")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Start screening" }));

    expect(orbState.unmounts).toBe(1);
    expect(orbState.cleanups).toBe(1);
    expect(screen.queryByTestId("orb-stub-canvas")).not.toBeInTheDocument();
    expect(container.querySelector("canvas")).toBeNull();
    expect(screen.getByRole("log", { name: "Conversation" })).toBeInTheDocument();
    expect(
      screen.getByText("Screening aid only, not a medical diagnosis."),
    ).toBeInTheDocument();
    expect(document.documentElement).not.toHaveClass("landing-view");
    expect(document.body).not.toHaveClass("landing-view");
  });

  it("schedules idle with a timeout and never loses the probe WebGL context", () => {
    render(<App />);

    expect(idleOptions).toEqual([{ timeout: 500 }]);
    expect(fakeGl.getExtension).not.toHaveBeenCalled();
    expect(document.documentElement).toHaveClass("landing-view");
    expect(document.body).toHaveClass("landing-view");
  });

  it("falls back to the static glow if the Orb shader fails", async () => {
    orbState.failNext = true;
    const { container } = render(<App />);
    flushIdle();

    await waitFor(() => expect(orbState.mounts).toBe(1));
    expect(screen.queryByTestId("orb-stub-canvas")).not.toBeInTheDocument();
    expect(container.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
  });

  it.each([
    ["prefers-reduced-motion", { reducedMotion: true }],
    ["no WebGL", { webgl: false }],
    ["saveData", { saveData: true }],
    ["low hardwareConcurrency", { hardwareConcurrency: 2 }],
    ["low deviceMemory", { deviceMemory: 2 }],
  ])("renders the CSS fallback without dynamic import for %s", async (label, opts) => {
    if (opts.saveData !== undefined) {
      Object.defineProperty(navigator, "connection", {
        value: { saveData: opts.saveData },
        configurable: true,
      });
    }
    if (opts.hardwareConcurrency !== undefined) {
      Object.defineProperty(navigator, "hardwareConcurrency", {
        value: opts.hardwareConcurrency,
        configurable: true,
      });
    }
    if (opts.deviceMemory !== undefined) {
      Object.defineProperty(navigator, "deviceMemory", {
        value: opts.deviceMemory,
        configurable: true,
      });
    }
    if (opts.reducedMotion || opts.webgl === false) {
      installBrowserMocks(opts);
    }

    const { container } = render(<App />);
    flushIdle();

    expect(orbState.importReads).toBe(0);
    expect(orbState.mounts).toBe(0);
    expect(screen.queryByTestId("orb-stub-canvas")).not.toBeInTheDocument();
    expect(container.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Start screening" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Screening aid only, not a medical diagnosis."),
    ).toBeInTheDocument();
  });

  it("handles a rapid double-click on Start without errors or duplicate views", async () => {
    render(<App />);
    flushIdle();
    await waitFor(() => expect(orbState.mounts).toBe(1));

    const start = screen.getByRole("button", { name: "Start screening" });
    fireEvent.click(start);
    fireEvent.click(start);

    expect(orbState.unmounts).toBe(1);
    expect(screen.queryByRole("button", { name: "Start screening" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("log", { name: "Conversation" })).toHaveLength(1);
  });

  it("keeps the disclaimer banner visible in every state", () => {
    const { rerender } = render(<App />);
    expect(
      screen.getByText("Screening aid only, not a medical diagnosis."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Start screening" }));
    rerender(<App />);
    expect(
      screen.getByText("Screening aid only, not a medical diagnosis."),
    ).toBeInTheDocument();
  });
});
