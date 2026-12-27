const DEFAULT_API_BASE_URL = "http://localhost:8000";
const CHAT_TIMEOUT_MS = 90_000;
const IMAGE_TIMEOUT_MS = 90_000;
const ASSESS_TIMEOUT_MS = 90_000;
const READY_TIMEOUT_MS = 70_000;

export class ApiError extends Error {
  constructor(message, { status = null, code = "UNKNOWN_ERROR", details = null } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function getApiBaseUrl() {
  const configured = import.meta.env.VITE_API_BASE_URL || DEFAULT_API_BASE_URL;
  return configured.replace(/\/+$/, "");
}

// Fallback mapping for non-standard or legacy error bodies.
function mapStatusToError(status) {
  if (status === 422) {
    return new ApiError(
      "Your message could not be processed. Please make sure it is between 1 and 2000 characters.",
      { status, code: "VALIDATION_ERROR" },
    );
  }
  if (status === 502 || status === 503) {
    return new ApiError(
      "The screening service is temporarily unavailable. Please try again shortly.",
      { status, code: status === 502 ? "LLM_PROVIDER_ERROR" : "SERVICE_UNAVAILABLE" },
    );
  }
  if (status === 504) {
    return new ApiError(
      "The request timed out while waiting for the server. Please try again.",
      { status, code: "SERVICE_TIMEOUT" },
    );
  }
  return new ApiError(
    "Something went wrong while contacting the screening service. Please try again.",
    { status, code: "HTTP_ERROR" },
  );
}

async function apiErrorFromResponse(response) {
  try {
    const data = await response.json();
    if (data?.success === false && data?.error?.code && data?.error?.message) {
      return new ApiError(data.error.message, {
        status: response.status,
        code: data.error.code,
        details: data.error.details ?? null,
      });
    }
  } catch {
    // Non-JSON or unexpected body: fall back to a safe status-based message.
  }
  return mapStatusToError(response.status);
}

/**
 * Send the user/assistant conversation turns to POST /chat.
 * Never logs message content.
 */
export async function sendChat(messages) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CHAT_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(`${getApiBaseUrl()}/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ messages }),
      signal: controller.signal,
    });
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new ApiError(
        "The request timed out while waiting for the server. Please try again.",
        { code: "TIMEOUT" },
      );
    }
    throw new ApiError(
      "Unable to reach the screening service. Please check your connection and try again.",
      { code: "NETWORK_ERROR" },
    );
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    throw await apiErrorFromResponse(response);
  }

  try {
    return await response.json();
  } catch {
    throw new ApiError(
      "Received an unexpected response from the screening service. Please try again.",
      { status: response.status, code: "INVALID_RESPONSE" },
    );
  }
}

// Friendly, non-technical messages for image-screening failures.
// Matches the centralized backend envelope in backend/core/exceptions.py.
function mapImageError(error) {
  const status = error?.status ?? null;
  const code = error?.code ?? "UNKNOWN_ERROR";
  const details = error?.details ?? null;

  if (code === "TIMEOUT" || status === 504) {
    return new ApiError(
      "The photo check timed out while waiting for the server. Please try again.",
      { status, code, details },
    );
  }
  if (code === "NETWORK_ERROR") {
    return new ApiError(
      "Unable to reach the screening service. Please check your connection and try again.",
      { status, code, details },
    );
  }
  if (status === 413) {
    return new ApiError("That photo is too large. Please use a smaller one.", {
      status,
      code,
      details,
    });
  }
  if (status === 415 || code === "UNSUPPORTED_MEDIA_TYPE") {
    return new ApiError("Please choose a JPEG or PNG photo.", {
      status,
      code,
      details,
    });
  }
  if (status === 422 || code === "VALIDATION_ERROR") {
    return new ApiError(
      "That photo could not be read. Please choose a different JPEG or PNG photo.",
      { status, code, details },
    );
  }
  if (status >= 400 && status < 500) {
    return new ApiError("That photo could not be uploaded. Please try again.", {
      status,
      code,
      details,
    });
  }
  if (status === 502 || status === 503 || (status >= 500 && status < 600)) {
    return new ApiError(
      "The screening service may be waking up or is temporarily unavailable. Please try again shortly.",
      { status, code, details },
    );
  }
  return new ApiError("We couldn't check your photo. Please try again.", {
    status,
    code,
    details,
  });
}

/**
 * Send a single JPEG/PNG photo to POST /image-screen as multipart field "file".
 * Never logs image bytes, filenames, or symptom data.
 */
export async function analyzeImage(file) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS);
  const formData = new FormData();
  formData.append("file", file);

  let response;
  try {
    response = await fetch(`${getApiBaseUrl()}/image-screen`, {
      method: "POST",
      body: formData,
      signal: controller.signal,
    });
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw mapImageError(new ApiError("", { code: "TIMEOUT" }));
    }
    throw mapImageError(new ApiError("", { code: "NETWORK_ERROR" }));
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    throw mapImageError(await apiErrorFromResponse(response));
  }

  try {
    return await response.json();
  } catch {
    throw mapImageError(
      new ApiError("", { status: response.status, code: "INVALID_RESPONSE" }),
    );
  }
}

// Friendly, non-technical messages for assessment failures.
// Matches the centralized backend envelope in backend/core/exceptions.py.
function mapAssessError(error) {
  const status = error?.status ?? null;
  const code = error?.code ?? "UNKNOWN_ERROR";
  const details = error?.details ?? null;

  if (code === "TIMEOUT" || status === 504) {
    return new ApiError(
      "Preparing your result timed out while waiting for the server. Please try again.",
      { status, code, details },
    );
  }
  if (code === "NETWORK_ERROR") {
    return new ApiError(
      "Unable to reach the screening service. Please check your connection and try again.",
      { status, code, details },
    );
  }
  if (status === 422 || code === "VALIDATION_ERROR") {
    return new ApiError(
      "Your result could not be prepared from the current information. Please try again.",
      { status, code, details },
    );
  }
  if (status >= 400 && status < 500) {
    return new ApiError("Your result could not be prepared. Please try again.", {
      status,
      code,
      details,
    });
  }
  if (status === 502 || status === 503 || (status >= 500 && status < 600)) {
    return new ApiError(
      "The screening service may be waking up or is temporarily unavailable. Please try again shortly.",
      { status, code, details },
    );
  }
  return new ApiError("We couldn't prepare your result. Please try again.", {
    status,
    code,
    details,
  });
}

/**
 * Check whether the orchestrator and its downstream dependencies are ready.
 * Never logs response bodies.
 */
export async function getReady() {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), READY_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(`${getApiBaseUrl()}/ready`, {
      method: "GET",
      signal: controller.signal,
    });
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new ApiError(
        "The service is taking longer than expected to wake up. Please try again.",
        { code: "TIMEOUT" },
      );
    }
    throw new ApiError(
      "Unable to reach the screening service. Please check your connection and try again.",
      { code: "NETWORK_ERROR" },
    );
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    throw await apiErrorFromResponse(response);
  }

  try {
    return await response.json();
  } catch {
    throw new ApiError(
      "Received an unexpected response from the screening service. Please try again.",
      { status: response.status, code: "INVALID_RESPONSE" },
    );
  }
}

/**
 * Request a screening risk assessment from POST /assess.
 * Sends only image probabilities and the symptom summary as received from /chat.
 * Never logs request or response bodies.
 */
export async function assess({ imageProbabilities = null, symptomSummary = null } = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ASSESS_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(`${getApiBaseUrl()}/assess`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        image_probabilities: imageProbabilities ?? null,
        symptom_summary: symptomSummary ?? null,
      }),
      signal: controller.signal,
    });
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw mapAssessError(new ApiError("", { code: "TIMEOUT" }));
    }
    throw mapAssessError(new ApiError("", { code: "NETWORK_ERROR" }));
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    throw mapAssessError(await apiErrorFromResponse(response));
  }

  try {
    return await response.json();
  } catch {
    throw mapAssessError(
      new ApiError("", { status: response.status, code: "INVALID_RESPONSE" }),
    );
  }
}
