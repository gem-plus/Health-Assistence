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
          symptom_summary: null,
        }),
      )
      .mockReturnValueOnce(
        mockJsonResponse({
          reply: "Thank you for sharing those details.",
          needs_more_info: false,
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

  it("renders an emergency reply with non-empty red_flags as an alert box", async () => {
    fetch.mockReturnValueOnce(
      mockJsonResponse({
        reply:
          "Please contact emergency services or a doctor immediately. This basic safety check is not a complete triage system.",
        needs_more_info: false,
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
        },
      }),
    );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "I have chest pain" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("Urgent Safety Alert")).toBeInTheDocument();
    });

    const alertBox = screen.getByRole("alert");
    expect(alertBox).toHaveTextContent("Urgent Safety Alert");
    expect(alertBox).toHaveTextContent("chest pain");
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
        },
      }),
    );

    render(<Chat />);

    const input = screen.getByLabelText("Describe your symptom");
    fireEvent.change(input, { target: { value: "Itchy spot on back for 1 month" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("Thanks, I have what I need")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("Next step coming soon")).toBeInTheDocument();
  });
});
