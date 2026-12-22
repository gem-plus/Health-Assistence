const DEFAULT_API_BASE_URL = "http://localhost:8000";
const CHAT_TIMEOUT_MS = 90_000;

export class ApiError extends Error {
  constructor(message, { status = null, code = "unknown_error" } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

function getApiBaseUrl() {
  const configured = import.meta.env.VITE_API_BASE_URL || DEFAULT_API_BASE_URL;
  return configured.replace(/\/+$/, "");
}

function mapStatusToError(status) {
  if (status === 422) {
    return new ApiError(
      "Your message could not be processed. Please make sure it is between 1 and 2000 characters.",
      { status, code: "invalid_input" },
    );
  }
  if (status === 502) {
    return new ApiError(
      "The screening service is temporarily unavailable. Please try again shortly.",
      { status, code: "service_unavailable" },
    );
  }
  return new ApiError(
    "Something went wrong while contacting the screening service. Please try again.",
    { status, code: "http_error" },
  );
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
        { code: "timeout" },
      );
    }
    throw new ApiError(
      "Unable to reach the screening service. Please check your connection and try again.",
      { code: "network_error" },
    );
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    throw mapStatusToError(response.status);
  }

  try {
    return await response.json();
  } catch {
    throw new ApiError(
      "Received an unexpected response from the screening service. Please try again.",
      { status: response.status, code: "invalid_response" },
    );
  }
}
