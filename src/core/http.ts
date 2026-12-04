import { asPositiveNumber } from "./utils.js";

export const DEFAULT_TIMEOUT_MS = 3500;
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024; // 10 MiB

export interface RequestJsonOptions {
  apiKey?: string | null;
  headers?: Record<string, string>;
  authHeader?: string;
  authScheme?: string;
  timeoutMs?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
}

export function buildModelsUrl(baseURL: string, endpoint?: string): string {
  const cleanBaseURL = String(baseURL).replace(/\/+$/, "");

  if (typeof endpoint === "string" && endpoint.trim()) {
    const trimmed = endpoint.trim();

    if (/^https?:\/\//i.test(trimmed)) {
      return trimmed;
    }

    if (trimmed.startsWith("/")) {
      const base = new URL(cleanBaseURL);
      return `${base.origin}${trimmed}`;
    }

    return `${cleanBaseURL}/${trimmed.replace(/^\/+/, "")}`;
  }

  if (/\/models$/i.test(cleanBaseURL)) {
    return cleanBaseURL;
  }

  return `${cleanBaseURL}/models`;
}

export async function requestJson<T = unknown>(
  requestUrl: string,
  options: RequestJsonOptions = {}
): Promise<T> {
  const timeoutMs = asPositiveNumber(options.timeoutMs) ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? 3;
  const authHeader = options.authHeader ?? "Authorization";
  const authScheme = options.authScheme ?? "Bearer";

  let currentUrl = new URL(requestUrl);
  let currentApiKey = options.apiKey;
  let currentHeaders: Record<string, string> = { ...(options.headers ?? {}) };

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  for (let redirects = 0; redirects <= maxRedirects; redirects++) {
    const headers: Record<string, string> = {
      "User-Agent": "opencode-model-discovery/2.0",
      Accept: "application/json",
      ...currentHeaders,
    };

    if (currentApiKey && authHeader) {
      headers[authHeader] = authScheme
        ? `${authScheme} ${currentApiKey}`
        : currentApiKey;
    }

    const response = await fetch(currentUrl, {
      method: "GET",
      headers,
      redirect: "manual",
      signal,
    });

    if (
      [301, 302, 303, 307, 308].includes(response.status) &&
      response.headers.get("location") &&
      redirects < maxRedirects
    ) {
      const nextUrl = new URL(response.headers.get("location")!, currentUrl);
      const sameOrigin = nextUrl.origin === currentUrl.origin;

      // No reenviar credenciales a un origin distinto.
      if (!sameOrigin) {
        currentApiKey = undefined;
        currentHeaders = {};
      }
      currentUrl = nextUrl;
      continue;
    }

    if (!response.ok) {
      const snippet = (await response.text()).slice(0, 300).replace(/\s+/g, " ");
      throw new Error(`HTTP ${response.status}: ${snippet}`);
    }

    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
      throw new Error("Models response exceeded 10 MiB");
    }

    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
      throw new Error("Models response exceeded 10 MiB");
    }

    return JSON.parse(text) as T;
  }

  throw new Error(`Too many redirects while fetching ${requestUrl}`);
}
