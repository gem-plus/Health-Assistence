import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, sendChat } from "./client";

function mockResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: vi.fn().mockResolvedValue(body),
  };
}

describe("sendChat standardized error contract", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("uses error.code, error.message, and error.details from a standardized error body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockResponse(
        {
          success: false,
          error: {
            code: "VALIDATION_ERROR",
            message: "Please check the submitted information.",
            details: { fields: [{ field: "messages", issue: "Field is required." }] },
          },
        },
        { ok: false, status: 422 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(sendChat([{ role: "user", content: "A changing spot" }])).rejects.toMatchObject({
      name: "ApiError",
      status: 422,
      code: "VALIDATION_ERROR",
      message: "Please check the submitted information.",
      details: { fields: [{ field: "messages", issue: "Field is required." }] },
    });
  });

  it("falls back to a safe status-based message for non-standard error bodies", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockResponse({ detail: "raw upstream exception" }, { ok: false, status: 502 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    try {
      await sendChat([{ role: "user", content: "A changing spot" }]);
      throw new Error("Expected sendChat to reject");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect(error.code).toBe("LLM_PROVIDER_ERROR");
      expect(error.message).toBe(
        "The screening service is temporarily unavailable. Please try again shortly.",
      );
      expect(error.message).not.toContain("raw upstream exception");
      expect(error.details).toBeNull();
    }
  });

  it("preserves the existing successful response contract", async () => {
    const success = {
      reply: "Could you describe how long it has been there?",
      needs_more_info: true,
      emergency: false,
      emergency_categories: [],
      symptom_summary: null,
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(mockResponse(success)));

    await expect(sendChat([{ role: "user", content: "A changing spot" }])).resolves.toEqual(success);
  });
});
