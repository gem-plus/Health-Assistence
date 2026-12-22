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
    expect(screen.getByRole("button", { name: "Continue" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("Next step coming soon")).toBeInTheDocument();
  });

  it("uses a viewport-locked outer wrapper and scrollable conversation log", () => {
    const { container } = render(<Chat />);
    const wrapper = container.firstChild;
    const log = screen.getByRole("log", { name: "Conversation" });

    expect(wrapper).toHaveClass("h-dvh", "overflow-hidden");
    expect(log).toHaveClass("flex-1", "min-h-0", "overflow-y-auto", "overscroll-contain");
    expect(log).toHaveAttribute("aria-live", "polite");
    expect(log).toHaveAttribute("tabindex", "0");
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
    expect(log).not.toContainElement(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();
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
