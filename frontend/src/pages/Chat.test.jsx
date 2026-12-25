import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Chat from "./Chat";

function mockJsonResponse(body, { ok = true, status = 200 } = {}) {
  return Promise.resolve({
    ok,
    status,
    json: () => Promise.resolve(body),
  });
}

describe("Chat screen", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("always renders the non-dismissible disclaimer banner", () => {
    render(<Chat />);
    expect(
      screen.getByText("Screening aid only, not a medical diagnosis."),
    ).toBeInTheDocument();
  });

  it("sends only user and assistant turns (excluding the local greeting) in POST /chat", async () => {
    fetch
      .mockReturnValueOnce(
        mockJsonResponse({
          reply: "How long have you noticed this spot?",
          needs_more_info: true,
          emergency: false,
          symptom_summary: null,
        }),
      )
      .mockReturnValueOnce(
        mockJsonResponse({
          reply: "Thank you for sharing those details.",
          needs_more_info: false,
          emergency: false,
          symptom_summary: {
            primary_symptoms: ["dark spot"],
            body_location: "arm",
            duration: "2 weeks",
            onset: "gradual",
            severity: "mild",
            recent_change: true,
            bleeding_or_ulceration: false,
            itching_or_pain: false,
            red_flags: [],
            concerns: [],
          },
        }),
      );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    const sendButton = screen.getByRole("button", { name: "Send" });

    fireEvent.change(input, { target: { value: "I have a dark spot on my arm." } });
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(
        screen.getByText("How long have you noticed this spot?"),
      ).toBeInTheDocument();
    });

    const firstCallBody = JSON.parse(fetch.mock.calls[0][1].body);
    expect(firstCallBody).toEqual({
      messages: [{ role: "user", content: "I have a dark spot on my arm." }],
    });

    fireEvent.change(input, { target: { value: "About two weeks." } });
    fireEvent.click(sendButton);

    await waitFor(() => {
      expect(
        screen.getByText("Thank you for sharing those details."),
      ).toBeInTheDocument();
    });

    const secondCallBody = JSON.parse(fetch.mock.calls[1][1].body);
    expect(secondCallBody).toEqual({
      messages: [
        { role: "user", content: "I have a dark spot on my arm." },
        { role: "assistant", content: "How long have you noticed this spot?" },
        { role: "user", content: "About two weeks." },
      ],
    });
  });

  it("shows the typing indicator while waiting and then renders the reply", async () => {
    let resolveFetch;
    fetch.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "Itchy mole on shoulder" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(screen.getByText("Assistant is typing...")).toBeInTheDocument();
    expect(input).toBeDisabled();

    await act(async () => {
      resolveFetch({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            reply: "Has the mole changed in size or color?",
            needs_more_info: true,
            emergency: false,
            symptom_summary: null,
          }),
      });
    });

    await waitFor(() => {
      expect(
        screen.getByText("Has the mole changed in size or color?"),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText("Assistant is typing...")).not.toBeInTheDocument();
    expect(input).not.toBeDisabled();
  });

  it("shows the slow-server note after 5 seconds", async () => {
    vi.useFakeTimers();
    let resolveFetch;
    fetch.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "Red rash on forearm" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(
      screen.queryByText("The server may be waking up, this can take up to a minute."),
    ).not.toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(5000);
    });

    expect(
      screen.getByText("The server may be waking up, this can take up to a minute."),
    ).toBeInTheDocument();

    await act(async () => {
      resolveFetch({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            reply: "When did the rash first appear?",
            needs_more_info: true,
            emergency: false,
            symptom_summary: null,
          }),
      });
    });
  });

  it("shows an error message and Retry re-sends without duplicating the user message", async () => {
    fetch
      .mockReturnValueOnce(mockJsonResponse({}, { ok: false, status: 502 }))
      .mockReturnValueOnce(
        mockJsonResponse({
          reply: "Thanks, could you share how long it has been there?",
          needs_more_info: true,
          emergency: false,
          symptom_summary: null,
        }),
      );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "Persistent sore on nose" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(
        screen.getByText(
          "The screening service is temporarily unavailable. Please try again shortly.",
        ),
      ).toBeInTheDocument();
    });

    expect(screen.getAllByText("Persistent sore on nose")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(
        screen.getByText("Thanks, could you share how long it has been there?"),
      ).toBeInTheDocument();
    });

    expect(screen.getAllByText("Persistent sore on nose")).toHaveLength(1);
    const retryBody = JSON.parse(fetch.mock.calls[1][1].body);
    expect(retryBody.messages).toEqual([
      { role: "user", content: "Persistent sore on nose" },
    ]);
  });

  it("renders the prominent alert box only when emergency is true", async () => {
    const serverReply =
      "Please contact emergency services or go to the nearest emergency department immediately. " +
      "Do not wait for this tool to assess your symptoms. " +
      "This tool is a screening aid only and is not a diagnosis or complete triage system.";
    fetch.mockReturnValueOnce(
      mockJsonResponse({
        reply: serverReply,
        needs_more_info: false,
        emergency: true,
        emergency_categories: ["chest pain"],
        symptom_summary: {
          primary_symptoms: [],
          body_location: null,
          duration: null,
          onset: null,
          severity: null,
          recent_change: null,
          bleeding_or_ulceration: null,
          itching_or_pain: null,
          red_flags: ["chest pain"],
          concerns: [],
        },
      }),
    );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "I have chest pain" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("Please get medical help now")).toBeInTheDocument();
    });

    const alertBox = screen.getByRole("alert");
    expect(alertBox).toHaveTextContent("Please get medical help now");
    expect(alertBox).toHaveTextContent(serverReply);
    expect(alertBox.querySelector("svg")).toBeInTheDocument();
    expect(alertBox).toHaveClass("bg-surface-tile-1", "border-primary-on-dark");
    expect(alertBox).not.toHaveTextContent("Flagged concern");
    expect(screen.queryByLabelText("Describe your symptom")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start over" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start over" })).toHaveFocus();
  });

  it("renders no alert when concerns or red_flags are present but emergency is false", async () => {
    const serverReply = "Thanks, that is enough for me to summarize.";
    fetch.mockReturnValueOnce(
      mockJsonResponse({
        reply: serverReply,
        needs_more_info: false,
        emergency: false,
        emergency_categories: [],
        symptom_summary: {
          primary_symptoms: ["changing spot"],
          body_location: "left forearm",
          duration: "two weeks",
          onset: "gradual",
          severity: "mild",
          recent_change: true,
          bleeding_or_ulceration: true,
          itching_or_pain: false,
          red_flags: ["chest pain"],
          concerns: ["recent darkening", "bleeding"],
        },
      }),
    );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, {
      target: { value: "A spot on my forearm darkened recently and bled." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("What I noted")).toBeInTheDocument();
    });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Please get medical help now")).not.toBeInTheDocument();
    expect(screen.queryByText(/Flagged concern/)).not.toBeInTheDocument();
    expect(screen.getByText(serverReply)).toBeInTheDocument();
    expect(screen.getByText(serverReply).closest("div")).toHaveClass(
      "bg-canvas-parchment",
      "border-hairline",
    );
    expect(screen.queryByLabelText("Describe your symptom")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send" })).not.toBeInTheDocument();
  });

  it("lists concerns neutrally in the What I noted card", async () => {
    fetch.mockReturnValueOnce(
      mockJsonResponse({
        reply: "Thanks, that is enough for me to summarize.",
        needs_more_info: false,
        emergency: false,
        emergency_categories: [],
        symptom_summary: {
          primary_symptoms: ["changing spot"],
          body_location: "left forearm",
          duration: "two weeks",
          onset: "gradual",
          severity: "mild",
          recent_change: true,
          bleeding_or_ulceration: true,
          itching_or_pain: false,
          red_flags: [],
          concerns: ["recent darkening", "bleeding", "bruise pain"],
        },
      }),
    );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, {
      target: { value: "A spot on my forearm darkened recently and bled." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByRole("region", { name: "What I noted" })).toBeInTheDocument();
    });

    const card = screen.getByRole("region", { name: "What I noted" });
    const rows = Array.from(card.querySelectorAll("dl > div")).map((row) => [
      row.querySelector("dt").textContent,
      row.querySelector("dd").textContent,
    ]);
    expect(rows).toEqual([
      ["Symptoms:", "changing spot"],
      ["Location:", "left forearm"],
      ["Duration:", "two weeks"],
      ["Recent change:", "Yes"],
      ["Bleeding / itching / pain:", "Bleeding/ulceration: Yes; Itching/pain: No"],
    ]);
    const bullets = Array.from(card.querySelectorAll("li")).map((li) => li.textContent);
    expect(bullets).toEqual(["recent darkening", "bleeding", "bruise pain"]);
    expect(card).not.toHaveAttribute("role", "alert");
    expect(card).not.toHaveClass(
      "bg-surface-tile-1",
      "border-primary-on-dark",
      "text-primary-on-dark",
    );
    expect(card).toHaveClass("bg-canvas-parchment", "border-hairline", "text-ink");
    expect(card).not.toHaveTextContent("Flagged concern");
    expect(card).not.toHaveTextContent("Urgent");
  });

  it("Start over clears all state and restores the greeting and composer", async () => {
    fetch
      .mockReturnValueOnce(
        mockJsonResponse({
          reply: "Please contact emergency services immediately.",
          needs_more_info: false,
          emergency: true,
          emergency_categories: ["chest pain"],
          symptom_summary: {
            primary_symptoms: [],
            body_location: null,
            duration: null,
            onset: null,
            severity: null,
            recent_change: null,
            bleeding_or_ulceration: null,
            itching_or_pain: null,
            red_flags: ["chest pain"],
            concerns: [],
          },
        }),
      )
      .mockReturnValueOnce(
        mockJsonResponse({
          reply: "Where is the spot located?",
          needs_more_info: true,
          emergency: false,
          emergency_categories: [],
          symptom_summary: null,
        }),
      );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "I have chest pain" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("Please get medical help now")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Start over" }));

    expect(
      screen.getByText(
        "Hello. Please describe your symptom — including where it is, how long it has been present, and whether it has changed recently.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Please get medical help now")).not.toBeInTheDocument();
    expect(screen.queryByText("I have chest pain")).not.toBeInTheDocument();
    expect(screen.queryByText("What I noted")).not.toBeInTheDocument();
    expect(screen.getByText("0 / 2000")).toBeInTheDocument();

    const freshInput = screen.getByLabelText("Describe your symptom");
    fireEvent.change(freshInput, { target: { value: "A spot on my arm" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("Where is the spot located?")).toBeInTheDocument();
    });
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      messages: [{ role: "user", content: "A spot on my arm" }],
    });
  });

  it("disables input while waiting and enforces the 2000-character limit", () => {
    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    expect(input).toHaveAttribute("maxLength", "2000");

    const overLimit = "a".repeat(2100);
    fireEvent.change(input, { target: { value: overLimit } });

    expect(input.value).toHaveLength(2000);
    expect(screen.getByText("2000 / 2000")).toBeInTheDocument();
  });

  it("shows completion state and coming-soon message when needs_more_info is false", async () => {
    fetch.mockReturnValueOnce(
      mockJsonResponse({
        reply: "I have recorded your symptom details.",
        needs_more_info: false,
        emergency: false,
        emergency_categories: [],
        symptom_summary: {
          primary_symptoms: ["itchy spot"],
          body_location: "back",
          duration: "1 month",
          onset: "gradual",
          severity: "mild",
          recent_change: false,
          bleeding_or_ulceration: false,
          itching_or_pain: true,
          red_flags: [],
          concerns: ["itching"],
        },
      }),
    );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "Itchy spot on back for 1 month" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("What I noted")).toBeInTheDocument();
    });

    expect(screen.queryByLabelText("Describe your symptom")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start over" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add photo" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("Next step coming soon")).toBeInTheDocument();
  });

  it("uses a viewport-locked outer wrapper and scrollable conversation log", () => {
    const { container } = render(<Chat />);
    const wrapper = container.firstChild;
    const log = screen.getByRole("log", { name: "Conversation" });

    expect(wrapper).toHaveClass("app-shell", "overflow-hidden");
    expect(log).toHaveClass("flex-1", "min-h-0", "overflow-y-auto", "overscroll-contain");
    expect(log).toHaveAttribute("aria-live", "polite");
    expect(log).toHaveAttribute("tabindex", "0");
  });

  it("tracks visualViewport height so the composer stays inside the visible phone viewport", () => {
    const listeners = {};
    vi.stubGlobal("visualViewport", {
      height: 640,
      addEventListener: (event, handler) => {
        listeners[event] = handler;
      },
      removeEventListener: (event) => {
        delete listeners[event];
      },
    });

    const { unmount } = render(<Chat />);
    expect(document.documentElement.style.getPropertyValue("--app-height")).toBe("640px");

    visualViewport.height = 520;
    act(() => {
      listeners.resize();
    });
    expect(document.documentElement.style.getPropertyValue("--app-height")).toBe("520px");

    unmount();
    expect(document.documentElement.style.getPropertyValue("--app-height")).toBe("");
  });

  it("places the What I noted card inside the message log and actions below", async () => {
    fetch.mockReturnValueOnce(
      mockJsonResponse({
        reply: "All set.",
        needs_more_info: false,
        emergency: false,
        emergency_categories: [],
        symptom_summary: {
          primary_symptoms: ["itchy spot"],
          body_location: "back",
          duration: "1 month",
          onset: "gradual",
          severity: "mild",
          recent_change: false,
          bleeding_or_ulceration: false,
          itching_or_pain: true,
          red_flags: [],
          concerns: [],
        },
      }),
    );

    render(<Chat />);
    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "Itchy spot" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("What I noted")).toBeInTheDocument();
    });

    const log = screen.getByRole("log", { name: "Conversation" });
    expect(log).toContainElement(screen.getByText("What I noted"));
    expect(log).toContainElement(screen.getByRole("button", { name: "Add photo" }));
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start over" })).toBeInTheDocument();
  });

  it("scrolls to bottom when appending a message while near the bottom", async () => {
    fetch.mockReturnValueOnce(
      mockJsonResponse({
        reply: "Got it, where is it located?",
        needs_more_info: true,
        symptom_summary: null,
      }),
    );

    render(<Chat />);
    const log = screen.getByRole("log", { name: "Conversation" });
    const scrollTo = vi.fn();
    log.scrollTo = scrollTo;
    Object.defineProperty(log, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(log, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(log, "scrollTop", { value: 590, configurable: true, writable: true });

    fireEvent.scroll(log);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "Red patch" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("Got it, where is it located?")).toBeInTheDocument();
    });

    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: "smooth" });
    expect(
      screen.queryByRole("button", { name: "Jump to latest" }),
    ).not.toBeInTheDocument();
  });

  it("does not scroll when scrolled up, shows Jump to latest, and scrolls on click", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );

    fetch.mockReturnValueOnce(
      mockJsonResponse({
        reply: "New assistant message",
        needs_more_info: true,
        symptom_summary: null,
      }),
    );

    render(<Chat />);
    const log = screen.getByRole("log", { name: "Conversation" });
    const scrollTo = vi.fn();
    log.scrollTo = scrollTo;
    Object.defineProperty(log, "scrollHeight", { value: 1200, configurable: true });
    Object.defineProperty(log, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(log, "scrollTop", { value: 100, configurable: true, writable: true });

    fireEvent.scroll(log);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "Sending while scrolled up" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("New assistant message")).toBeInTheDocument();
    });

    expect(scrollTo).not.toHaveBeenCalled();

    const jumpButton = screen.getByRole("button", { name: "Jump to latest" });
    expect(jumpButton).toBeInTheDocument();

    fireEvent.click(jumpButton);
    expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: "auto" });
    expect(
      screen.queryByRole("button", { name: "Jump to latest" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the disclaimer banner and composer rendered with 40 messages", async () => {
    for (let i = 1; i <= 20; i += 1) {
      fetch.mockReturnValueOnce(
        mockJsonResponse({
          reply: `Assistant reply ${i} ${"detail ".repeat(15)}`,
          needs_more_info: true,
          emergency: false,
          symptom_summary: null,
        }),
      );
    }

    render(<Chat />);
    const input = screen.getByLabelText("Describe your symptom");
    const sendButton = screen.getByRole("button", { name: "Send" });

    for (let i = 1; i <= 20; i += 1) {
      fireEvent.change(input, { target: { value: `User message ${i}` } });
      fireEvent.click(sendButton);
      await waitFor(() => {
        expect(screen.getByText(new RegExp(`Assistant reply ${i}`))).toBeInTheDocument();
      });
    }

    expect(
      screen.getByText("Screening aid only, not a medical diagnosis."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Describe your symptom")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();
  });

  it('shows "Not provided" in plain gray for every missing field', async () => {
    fetch.mockReturnValueOnce(
      mockJsonResponse({
        reply: "Thanks, I have recorded your symptom details.",
        needs_more_info: false,
        emergency: false,
        emergency_categories: [],
        symptom_summary: {
          primary_symptoms: [],
          body_location: null,
          duration: "2 weeks", // listed in missing_fields, so shown as Not provided
          onset: null,
          severity: null,
          recent_change: null,
          bleeding_or_ulceration: null,
          itching_or_pain: null,
          red_flags: [],
          concerns: [],
          missing_fields: [
            "body_location",
            "duration",
            "recent_change",
            "bleeding_or_ulceration / itching_or_pain",
          ],
        },
      }),
    );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "I noticed something on my skin." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByRole("region", { name: "What I noted" })).toBeInTheDocument();
    });

    const card = screen.getByRole("region", { name: "What I noted" });
    const rows = Array.from(card.querySelectorAll("dl > div"));
    expect(rows).toHaveLength(5);
    expect(
      rows.map((row) => [row.querySelector("dt").textContent, row.querySelector("dd").textContent]),
    ).toEqual([
      ["Symptoms:", "Not provided"],
      ["Location:", "Not provided"],
      ["Duration:", "Not provided"],
      ["Recent change:", "Not provided"],
      ["Bleeding / itching / pain:", "Not provided"],
    ]);
    for (const row of rows) {
      const dd = row.querySelector("dd");
      expect(dd).toHaveClass("text-ink-muted-80");
      expect(dd).not.toHaveClass("text-ink");
    }

    const note = screen.getByText(
      "Some details are missing, so the result may be less reliable.",
    );
    expect(note).toBeInTheDocument();
    expect(note.parentElement.querySelector("svg")).toBeInTheDocument();
    expect(note).toHaveClass("text-ink-muted-80");
    expect(note.parentElement).not.toHaveAttribute("role", "alert");
    expect(note.parentElement).not.toHaveClass(
      "bg-surface-tile-1",
      "border-primary-on-dark",
      "text-primary-on-dark",
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Describe your symptom")).not.toBeInTheDocument();
  });

  it("shows the neutral missing-details note only when missing_fields is non-empty", async () => {
    const baseSummary = {
      primary_symptoms: ["dark spot"],
      body_location: "arm",
      duration: null,
      onset: null,
      severity: null,
      recent_change: true,
      bleeding_or_ulceration: false,
      itching_or_pain: false,
      red_flags: [],
      concerns: [],
    };

    fetch
      .mockReturnValueOnce(
        mockJsonResponse({
          reply: "Thanks.",
          needs_more_info: false,
          emergency: false,
          emergency_categories: [],
          symptom_summary: { ...baseSummary, missing_fields: ["duration"] },
        }),
      )
      .mockReturnValueOnce(
        mockJsonResponse({
          reply: "Thanks.",
          needs_more_info: false,
          emergency: false,
          emergency_categories: [],
          symptom_summary: { ...baseSummary, missing_fields: [] },
        }),
      );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "A dark spot on my arm." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(
        screen.getByText("Some details are missing, so the result may be less reliable."),
      ).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Start over" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Start over" }));

    const freshInput = screen.getByLabelText("Describe your symptom");
    fireEvent.change(freshInput, { target: { value: "A dark spot on my arm." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("What I noted")).toBeInTheDocument();
    });

    expect(
      screen.queryByText("Some details are missing, so the result may be less reliable."),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Duration:").nextElementSibling).toHaveTextContent(
      "Not provided",
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("never renders the What I noted card empty", async () => {
    fetch.mockReturnValueOnce(
      mockJsonResponse({
        reply: "Thanks, I have recorded your symptom details.",
        needs_more_info: false,
        emergency: false,
        emergency_categories: [],
        symptom_summary: {
          primary_symptoms: [],
          body_location: null,
          duration: null,
          onset: null,
          severity: null,
          recent_change: null,
          bleeding_or_ulceration: null,
          itching_or_pain: null,
          red_flags: [],
          concerns: [],
          missing_fields: [],
        },
      }),
    );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "Hello, something is wrong." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByRole("region", { name: "What I noted" })).toBeInTheDocument();
    });

    const card = screen.getByRole("region", { name: "What I noted" });
    expect(card.querySelectorAll("dl > div")).toHaveLength(5);
    expect(card.querySelectorAll("dd")).toHaveLength(5);
    expect(screen.getAllByText("Not provided")).toHaveLength(5);
    expect(card.textContent.trim().length).toBeGreaterThan(0);
  });

  it("keeps emergency styling when missing_fields is non-empty", async () => {
    const serverReply =
      "Please contact emergency services or go to the nearest emergency department immediately.";
    fetch.mockReturnValueOnce(
      mockJsonResponse({
        reply: serverReply,
        needs_more_info: false,
        emergency: true,
        emergency_categories: ["chest pain"],
        symptom_summary: {
          primary_symptoms: [],
          body_location: null,
          duration: null,
          onset: null,
          severity: null,
          recent_change: null,
          bleeding_or_ulceration: null,
          itching_or_pain: null,
          red_flags: ["chest pain"],
          concerns: [],
          missing_fields: ["body_location"],
        },
      }),
    );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "I have chest pain" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("Please get medical help now")).toBeInTheDocument();
    });

    const alertBox = screen.getByRole("alert");
    expect(alertBox).toHaveTextContent(serverReply);
    expect(alertBox).toHaveClass("bg-surface-tile-1", "border-primary-on-dark");
    expect(screen.queryByRole("region", { name: "What I noted" })).not.toBeInTheDocument();
    expect(
      screen.queryByText("Some details are missing, so the result may be less reliable."),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Describe your symptom")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start over" })).toBeInTheDocument();
  });
});

describe("Chat photo upload", () => {
  const COMPLETE_RESPONSE = {
    reply: "Thanks, that is enough for me to summarize.",
    needs_more_info: false,
    emergency: false,
    symptom_summary: {
      primary_symptoms: ["dark spot"],
      body_location: "arm",
      duration: "2 weeks",
      onset: "gradual",
      severity: "mild",
      recent_change: true,
      bleeding_or_ulceration: false,
      itching_or_pain: false,
      red_flags: [],
      concerns: [],
    },
  };

  const IMAGE_SUCCESS = {
    probabilities: {
      akiec: 0.01,
      bcc: 0.02,
      bkl: 0.03,
      df: 0.01,
      mel: 0.55,
      nv: 0.34,
      vasc: 0.04,
    },
    top_class: "mel",
  };

  let createObjectURL;
  let revokeObjectURL;

  function makePhoto(type = "image/png", size = 2048, name = "spot.png") {
    const file = new File(["x".repeat(Math.min(size, 1024))], name, { type });
    if (size > 1024) {
      Object.defineProperty(file, "size", { value: size });
    }
    return file;
  }

  function mockCanvas({ width = 4000, height = 3000 } = {}) {
    const drawImage = vi.fn();
    const toBlob = vi.fn((callback, type, quality) => {
      expect(quality).toBe(0.92);
      expect(type).toBe("image/jpeg");
      callback(new Blob(["downscaled"], { type: "image/jpeg" }));
    });
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage })),
      toBlob,
    };
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag) =>
      tag === "canvas" ? canvas : originalCreateElement(tag),
    );
    vi.stubGlobal(
      "Image",
      class FakeImage {
        naturalWidth = width;
        naturalHeight = height;
        onload = null;
        onerror = null;
        set src(_value) {
          queueMicrotask(() => this.onload?.());
        }
      },
    );
    return { canvas, drawImage, toBlob };
  }

  async function completeIntake(response = COMPLETE_RESPONSE) {
    fetch.mockResolvedValueOnce(mockJsonResponse(response));
    fireEvent.change(screen.getByLabelText("Describe your symptom"), {
      target: { value: "A dark spot on my arm." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(screen.getByText("What I noted")).toBeInTheDocument();
    });
  }

  function chooseFile(file, input) {
    const fileInput = input || screen.getByLabelText("Choose a photo");
    fireEvent.change(fileInput, { target: { files: [file] } });
  }

  beforeEach(() => {
    let counter = 0;
    createObjectURL = vi.fn(() => `blob:photo-${++counter}`);
    revokeObjectURL = vi.fn();
    vi.stubGlobal("fetch", vi.fn());
    vi.stubGlobal(
      "URL",
      class FakeURL extends URL {
        static createObjectURL = createObjectURL;
        static revokeObjectURL = revokeObjectURL;
      },
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders a 44x44 plus button with aria-label 'Add a photo' that opens the file picker", () => {
    render(<Chat />);

    const plusButton = screen.getByRole("button", { name: "Add a photo" });
    expect(plusButton).toHaveClass("h-[44px]", "w-[44px]", "rounded-full");
    expect(plusButton).toHaveClass("focus-visible:outline-primary-focus");
    expect(plusButton.querySelector("svg")).toHaveAttribute("aria-hidden", "true");

    const input = screen.getByLabelText("Choose a photo");
    expect(input).toHaveAttribute("type", "file");
    expect(input).toHaveAttribute("accept", "image/jpeg,image/png");
    expect(input).not.toHaveAttribute("capture");
    const clickSpy = vi.spyOn(input, "click");
    fireEvent.click(plusButton);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it("uploads a PNG to /image-screen, shows thumbnail and neutral success without any result data", async () => {
    fetch.mockResolvedValue(mockJsonResponse(IMAGE_SUCCESS));
    render(<Chat />);

    const file = makePhoto("image/png", 2048, "private-lesion.png");
    chooseFile(file);

    await waitFor(() => {
      expect(
        screen.getByText(
          "Thanks, I received your photo. I will use it together with your symptoms in the next step.",
        ),
      ).toBeInTheDocument();
    });

    const thumbnail = screen.getByAltText("Photo you added");
    expect(thumbnail).toHaveAttribute("src", "blob:photo-1");
    expect(thumbnail).toHaveClass("w-[200px]", "object-contain", "aspect-[4/3]");
    expect(screen.getByText("Photo added")).toBeInTheDocument();

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("http://localhost:8000/image-screen");
    expect(options.method).toBe("POST");
    expect(options.body).toBeInstanceOf(FormData);
    expect(options.body.get("file")).toBe(file);

    expect(screen.queryByText(/top_class|probabilities|\b0\.55\b|\bmel\b/i)).not.toBeInTheDocument();
    expect(
      screen.getByText("Screening aid only, not a medical diagnosis."),
    ).toBeInTheDocument();
  });

  it("rejects GIF and PDF without a network call", async () => {
    render(<Chat />);

    for (const [type, name] of [
      ["image/gif", "animated.gif"],
      ["application/pdf", "notes.pdf"],
    ]) {
      chooseFile(makePhoto(type, 1024, name));
      await waitFor(() => {
        expect(
          screen.getByText("Please choose a JPEG or PNG photo."),
        ).toBeInTheDocument();
      });
    }

    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByAltText("Photo you added")).not.toBeInTheDocument();
  });

  it("rejects empty files without a network call", async () => {
    render(<Chat />);
    chooseFile(new File([], "empty.png", { type: "image/png" }));

    expect(
      await screen.findByText("That photo appears to be empty. Please choose another."),
    ).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("downscales an oversized file via canvas and sends the untouched original when under 5 MB", async () => {
    const { canvas, drawImage } = mockCanvas();
    fetch.mockResolvedValue(mockJsonResponse(IMAGE_SUCCESS));
    render(<Chat />);

    const smallFile = makePhoto("image/jpeg", 4096, "small.jpg");
    chooseFile(smallFile);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(fetch.mock.calls[0][1].body.get("file")).toBe(smallFile);

    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    const oversized = makePhoto("image/png", 5 * 1024 * 1024 + 1, "huge.png");
    chooseFile(oversized);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));

    expect(canvas.width).toBe(1600);
    expect(canvas.height).toBe(1200);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1600, 1200);
    const downscaled = fetch.mock.calls[1][1].body.get("file");
    expect(downscaled).not.toBe(oversized);
    expect(downscaled.type).toBe("image/jpeg");
    expect(screen.getAllByAltText("Photo you added")).toHaveLength(1);
  });

  it("shows a friendly upload error, Retry re-sends the same file without duplicating the thumbnail, and Remove revokes the URL", async () => {
    fetch
      .mockResolvedValueOnce(
        mockJsonResponse(
          {
            success: false,
            error: {
              code: "LLM_PROVIDER_ERROR",
              message: "The screening service is temporarily unavailable. Please try again shortly.",
            },
          },
          { ok: false, status: 502 },
        ),
      )
      .mockResolvedValueOnce(mockJsonResponse(IMAGE_SUCCESS));

    render(<Chat />);
    const file = makePhoto("image/jpeg", 2048, "spot.jpg");
    chooseFile(file);

    const errorText =
      "The screening service may be waking up or is temporarily unavailable. Please try again shortly.";
    expect(await screen.findByText(errorText)).toBeInTheDocument();
    expect(screen.getByAltText("Photo you added")).toHaveAttribute("src", "blob:photo-1");
    expect(screen.queryByText(/top_class|probabilities/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(
        screen.getByText(
          "Thanks, I received your photo. I will use it together with your symptoms in the next step.",
        ),
      ).toBeInTheDocument();
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][1].body.get("file")).toBe(file);
    expect(screen.getAllByAltText("Photo you added")).toHaveLength(1);
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.queryByAltText("Photo you added")).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        "Thanks, I received your photo. I will use it together with your symptoms in the next step.",
      ),
    ).not.toBeInTheDocument();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:photo-1");
  });

  it("shows the neutral photo banner last after intake completes, and skips correctly", async () => {
    render(<Chat />);
    await completeIntake();

    const banner = screen.getByRole("region", { name: "Add a photo of the spot" });
    const log = screen.getByRole("log", { name: "Conversation" });
    const logChildren = Array.from(log.firstElementChild.children);
    expect(logChildren[logChildren.length - 1]).toBe(banner);
    expect(logChildren[logChildren.length - 2]).toBe(
      screen.getByRole("region", { name: "What I noted" }),
    );
    expect(banner).toHaveClass("bg-canvas-parchment", "border-hairline");
    expect(banner).not.toHaveClass("bg-surface-tile-1", "border-primary-on-dark");
    expect(banner.querySelector("svg")).toBeInTheDocument();
    expect(banner).toHaveTextContent("A clear, well-lit, close-up photo helps this tool give a better result.");
    for (const tip of [
      "Good light",
      "In focus",
      "Spot fills most of the frame",
      "No filters",
    ]) {
      expect(banner).toHaveTextContent(tip);
    }
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add a photo" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(screen.queryByRole("region", { name: "Add a photo of the spot" })).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "No problem. The result will be based on your symptoms only and may be less reliable.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("Next step coming soon")).toBeInTheDocument();
  });

  it("opens the image picker from the banner's Add photo button after intake completes", async () => {
    fetch.mockResolvedValue(mockJsonResponse(IMAGE_SUCCESS));
    render(<Chat />);
    await completeIntake();

    const fileInput = screen.getByLabelText("Choose a photo");
    const clickSpy = vi.spyOn(fileInput, "click");
    fireEvent.click(screen.getByRole("button", { name: "Add photo" }));
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(fileInput).toHaveAttribute("accept", "image/jpeg,image/png");

    const file = makePhoto("image/jpeg", 2048, "banner-photo.jpg");
    chooseFile(file, fileInput);
    await waitFor(() => {
      expect(
        screen.getByText(
          "Thanks, I received your photo. I will use it together with your symptoms in the next step.",
        ),
      ).toBeInTheDocument();
    });

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][0]).toBe("http://localhost:8000/image-screen");
    expect(fetch.mock.calls[1][1].body.get("file")).toBe(file);
    expect(screen.getByAltText("Photo you added")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Add a photo of the spot" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();
    expect(screen.queryByText(/top_class|probabilities/i)).not.toBeInTheDocument();
  });

  it("never shows the banner if a photo was added earlier with the plus button", async () => {
    fetch.mockResolvedValue(mockJsonResponse(IMAGE_SUCCESS));
    render(<Chat />);

    chooseFile(makePhoto("image/jpeg", 2048, "early.jpg"));
    await waitFor(() => {
      expect(
        screen.getByText(
          "Thanks, I received your photo. I will use it together with your symptoms in the next step.",
        ),
      ).toBeInTheDocument();
    });
    await completeIntake();

    expect(screen.queryByRole("region", { name: "Add a photo of the spot" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add a photo" })).not.toBeInTheDocument();
  });

  it("hides the plus button after intake completes and during an emergency", async () => {
    render(<Chat />);
    expect(screen.getByRole("button", { name: "Add a photo" })).toBeInTheDocument();

    await completeIntake();
    expect(screen.queryByRole("button", { name: "Add a photo" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(screen.getByRole("button", { name: "Add a photo" })).toBeInTheDocument();

    fetch.mockResolvedValueOnce(
      mockJsonResponse({
        reply: "Please contact emergency services immediately.",
        needs_more_info: false,
        emergency: true,
        symptom_summary: null,
      }),
    );
    fireEvent.change(screen.getByLabelText("Describe your symptom"), {
      target: { value: "I have chest pain" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(screen.getByText("Please get medical help now")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Add a photo" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Add a photo of the spot" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start over" })).toBeInTheDocument();
  });

  it("disables the plus button while any request is pending", async () => {
    let resolveFetch;
    fetch.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    render(<Chat />);

    fireEvent.change(screen.getByLabelText("Describe your symptom"), {
      target: { value: "Dark spot" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByRole("button", { name: "Add a photo" })).toBeDisabled();

    await act(async () => {
      resolveFetch(mockJsonResponse({ reply: "How long?", needs_more_info: true, emergency: false }));
    });
    expect(screen.getByRole("button", { name: "Add a photo" })).toBeEnabled();

    let resolveImage;
    fetch.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveImage = resolve;
      }),
    );
    await act(async () => {
      chooseFile(makePhoto());
    });
    expect(screen.getByRole("button", { name: "Add a photo" })).toBeDisabled();
    expect(screen.getByText("Checking your photo...")).toBeInTheDocument();

    await act(async () => {
      resolveImage(mockJsonResponse(IMAGE_SUCCESS));
    });
    expect(
      screen.getByText(
        "Thanks, I received your photo. I will use it together with your symptoms in the next step.",
      ),
    ).toBeInTheDocument();
  });

  it("shows the slow-server note after 5 seconds while checking a photo", async () => {
    vi.useFakeTimers();
    let resolveImage;
    fetch.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveImage = resolve;
      }),
    );
    render(<Chat />);
    await act(async () => {
      chooseFile(makePhoto());
    });

    expect(
      screen.queryByText("The server may be waking up, this can take up to a minute."),
    ).not.toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(
      screen.getByText("The server may be waking up, this can take up to a minute."),
    ).toBeInTheDocument();

    await act(async () => {
      resolveImage(mockJsonResponse(IMAGE_SUCCESS));
    });
    expect(
      screen.queryByText("The server may be waking up, this can take up to a minute."),
    ).not.toBeInTheDocument();
  });

  it("Start over resets photoStatus and imageResult and revokes the object URL", async () => {
    fetch.mockResolvedValue(mockJsonResponse(IMAGE_SUCCESS));
    render(<Chat />);
    chooseFile(makePhoto());
    await waitFor(() => {
      expect(
        screen.getByText(
          "Thanks, I received your photo. I will use it together with your symptoms in the next step.",
        ),
      ).toBeInTheDocument();
    });
    await completeIntake();

    expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));

    expect(screen.queryByAltText("Photo you added")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Add a photo of the spot" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add a photo" })).toBeInTheDocument();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:photo-1");
    expect(
      screen.getByText("Screening aid only, not a medical diagnosis."),
    ).toBeInTheDocument();
  });

  it("revokes the object URL on unmount and auto-scrolls when the thumbnail loads", async () => {
    fetch.mockResolvedValue(mockJsonResponse(IMAGE_SUCCESS));
    const { unmount } = render(<Chat />);
    chooseFile(makePhoto());
    await waitFor(() => expect(screen.getByAltText("Photo you added")).toBeInTheDocument());

    const log = screen.getByRole("log", { name: "Conversation" });
    const scrollTo = vi.fn();
    log.scrollTo = scrollTo;
    Object.defineProperty(log, "scrollHeight", { value: 900, configurable: true });
    fireEvent.load(screen.getByAltText("Photo you added"));
    expect(scrollTo).toHaveBeenCalledWith({ top: 900, behavior: "smooth" });

    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:photo-1");
  });
});
