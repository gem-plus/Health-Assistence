import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, analyzeImage, assess, getReady, sendChat } from "./client";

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

describe("analyzeImage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function makePhoto() {
    return new File(["photo-bytes"], "my-private-photo.png", { type: "image/png" });
  }

  it("posts the file as multipart field 'file' to /image-screen and returns the parsed JSON", async () => {
    const success = {
      probabilities: {
        akiec: 0.01,
        bcc: 0.02,
        bkl: 0.03,
        df: 0.01,
        mel: 0.1,
        nv: 0.8,
        vasc: 0.03,
      },
      top_class: "nv",
    };
    const fetchMock = vi.fn().mockResolvedValue(mockResponse(success));
    vi.stubGlobal("fetch", fetchMock);

    const file = makePhoto();
    await expect(analyzeImage(file)).resolves.toEqual(success);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:8000/image-screen");
    expect(options.method).toBe("POST");
    expect(options.body).toBeInstanceOf(FormData);
    expect(options.body.get("file")).toBe(file);
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it("maps 4xx validation errors (wrong type / too large) to friendly messages", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockResponse(
          {
            success: false,
            error: {
              code: "UNSUPPORTED_MEDIA_TYPE",
              message: "Only JPEG and PNG image uploads are supported.",
            },
          },
          { ok: false, status: 415 },
        ),
      )
      .mockResolvedValueOnce(
        mockResponse(
          {
            success: false,
            error: { code: "BAD_REQUEST", message: "The uploaded file is too large." },
          },
          { ok: false, status: 413 },
        ),
      )
      .mockResolvedValueOnce(
        mockResponse(
          {
            success: false,
            error: {
              code: "VALIDATION_ERROR",
              message: "Please check the submitted information.",
              details: { fields: [{ field: "file", issue: "Field is required." }] },
            },
          },
          { ok: false, status: 422 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(analyzeImage(makePhoto())).rejects.toMatchObject({
      name: "ApiError",
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Please choose a JPEG or PNG photo.",
    });
    await expect(analyzeImage(makePhoto())).rejects.toMatchObject({
      status: 413,
      message: "That photo is too large. Please use a smaller one.",
    });
    await expect(analyzeImage(makePhoto())).rejects.toMatchObject({
      status: 422,
      code: "VALIDATION_ERROR",
      message: "That photo could not be read. Please choose a different JPEG or PNG photo.",
    });
  });

  it("maps 502/503 to a friendly waking-up message without leaking raw upstream errors", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockResponse(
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
      .mockResolvedValueOnce(
        mockResponse(
          {
            success: false,
            error: {
              code: "SERVICE_UNAVAILABLE",
              message: "The service is temporarily unavailable.",
            },
          },
          { ok: false, status: 503 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    for (const status of [502, 503]) {
      await expect(analyzeImage(makePhoto())).rejects.toMatchObject({
        name: "ApiError",
        status,
        message:
          "The screening service may be waking up or is temporarily unavailable. Please try again shortly.",
      });
    }
  });

  it("maps timeouts and network errors to friendly messages and never includes filenames", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementationOnce((_url, options) => {
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const promise = analyzeImage(makePhoto()).catch((error) => error);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await promise).toMatchObject({
      name: "ApiError",
      code: "TIMEOUT",
      message: "The photo check timed out while waiting for the server. Please try again.",
    });

    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const networkError = await analyzeImage(makePhoto()).catch((error) => error);
    expect(networkError).toMatchObject({
      name: "ApiError",
      code: "NETWORK_ERROR",
      message: "Unable to reach the screening service. Please check your connection and try again.",
    });
    expect(networkError.message).not.toContain("my-private-photo.png");
  });
});

describe("assess", () => {
  const PROBABILITIES = {
    akiec: 0.01,
    bcc: 0.02,
    bkl: 0.03,
    df: 0.01,
    mel: 0.1,
    nv: 0.8,
    vasc: 0.03,
  };
  const SYMPTOM_SUMMARY = {
    primary_symptoms: ["dark spot"],
    body_location: "arm",
    duration: "2 weeks",
    onset: "gradual",
    severity: "mild",
    recent_change: true,
    bleeding_or_ulceration: false,
    itching_or_pain: false,
    red_flags: [],
    concerns: ["appearance"],
    missing_fields: ["duration"],
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("posts image_probabilities and the exact symptom_summary (including concerns and missing_fields) to /assess", async () => {
    const success = {
      risk_level: "moderate",
      recommendation: "Book an appointment with a doctor or dermatologist soon.",
      reasons: ["Reported symptoms include recent changes to the spot or lesion."],
      image_findings: {
        probabilities: PROBABILITIES,
        top_class: "nv",
        flagged_classes: [],
        uncertain: false,
      },
      inputs_used: { image: true, symptoms: true },
      disclaimer: "This tool is a screening aid, not a medical diagnosis.",
      thresholds_version: "v1-tuned-val",
    };
    const fetchMock = vi.fn().mockResolvedValue(mockResponse(success));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      assess({ imageProbabilities: PROBABILITIES, symptomSummary: SYMPTOM_SUMMARY }),
    ).resolves.toEqual(success);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:8000/assess");
    expect(options.method).toBe("POST");
    expect(options.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(options.body)).toEqual({
      image_probabilities: PROBABILITIES,
      symptom_summary: SYMPTOM_SUMMARY,
    });
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends null image_probabilities when the photo was skipped", async () => {
    const fetchMock = vi.fn().mockResolvedValue(mockResponse({ risk_level: "low" }));
    vi.stubGlobal("fetch", fetchMock);

    await assess({ imageProbabilities: null, symptomSummary: SYMPTOM_SUMMARY });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      image_probabilities: null,
      symptom_summary: SYMPTOM_SUMMARY,
    });
  });

  it("uses the centralized error envelope without echoing raw upstream text", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockResponse(
          {
            success: false,
            error: {
              code: "VALIDATION_ERROR",
              message: "Please check the submitted information.",
              details: { fields: [{ field: "symptom_summary", issue: "Must be an object." }] },
            },
          },
          { ok: false, status: 422 },
        ),
      )
      .mockResolvedValueOnce(
        mockResponse(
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
      .mockResolvedValueOnce(
        mockResponse({ detail: "raw upstream stack trace" }, { ok: false, status: 503 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(assess({ symptomSummary: SYMPTOM_SUMMARY })).rejects.toMatchObject({
      name: "ApiError",
      status: 422,
      code: "VALIDATION_ERROR",
      message: "Your result could not be prepared from the current information. Please try again.",
    });
    await expect(assess({ symptomSummary: SYMPTOM_SUMMARY })).rejects.toMatchObject({
      status: 502,
      message:
        "The screening service may be waking up or is temporarily unavailable. Please try again shortly.",
    });
    const unavailable = await assess({ symptomSummary: SYMPTOM_SUMMARY }).catch((error) => error);
    expect(unavailable).toBeInstanceOf(ApiError);
    expect(unavailable.status).toBe(503);
    expect(unavailable.message).not.toContain("raw upstream stack trace");
  });

  it("maps the 90-second abort, network failure, and invalid JSON to friendly errors", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementationOnce((_url, options) => {
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const timeoutPromise = assess({ symptomSummary: SYMPTOM_SUMMARY }).catch((error) => error);
    await vi.advanceTimersByTimeAsync(89_999);
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await timeoutPromise).toMatchObject({
      name: "ApiError",
      code: "TIMEOUT",
      message: "Preparing your result timed out while waiting for the server. Please try again.",
    });

    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(assess({ symptomSummary: SYMPTOM_SUMMARY })).rejects.toMatchObject({
      code: "NETWORK_ERROR",
      message: "Unable to reach the screening service. Please check your connection and try again.",
    });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.reject(new SyntaxError("Unexpected token")),
    });
    await expect(assess({ symptomSummary: SYMPTOM_SUMMARY })).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      message: "We couldn't prepare your result. Please try again.",
    });
  });
});


describe("getReady", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("returns ready payload on 200", async () => {
    const success = { status: "ok", dependencies: [{ name: "model_service", ok: true }] };
    const fetchMock = vi.fn().mockResolvedValue(mockResponse(success));
    vi.stubGlobal("fetch", fetchMock);

    await expect(getReady()).resolves.toEqual(success);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8000/ready",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("throws ApiError on 503 not ready", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockResponse(
        { success: false, error: { code: "SERVICE_UNAVAILABLE", message: "The service is not ready yet." } },
        { ok: false, status: 503 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getReady()).rejects.toMatchObject({
      name: "ApiError",
      status: 503,
      code: "SERVICE_UNAVAILABLE",
    });
  });

  it("maps timeout to friendly ApiError", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementationOnce((_url, options) => {
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const pending = getReady();
    const assertion = expect(pending).rejects.toMatchObject({
      name: "ApiError",
      code: "TIMEOUT",
    });
    await vi.advanceTimersByTimeAsync(70_000);
    await assertion;
  });
});
