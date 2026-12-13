import { ImageSourceError, type HttpFetch } from "./types";

export const DEFAULT_IMAGE_TIMEOUT_MS = 20_000;

/** A JSON request to an image API; non-2xx answers and invalid JSON become `ImageSourceError`. */
export async function requestJson(
  source: string,
  http: HttpFetch,
  url: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_IMAGE_TIMEOUT_MS
): Promise<unknown> {
  let response: Response;
  try {
    response = await http(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new ImageSourceError(
      source,
      `request failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new ImageSourceError(
      source,
      `answered ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`,
      response.status
    );
  }
  try {
    return await response.json();
  } catch {
    throw new ImageSourceError(source, "returned invalid JSON", response.status);
  }
}

/** The media type of image bytes from their first bytes (JPEG, PNG, WebP); null otherwise. */
export function sniffImageType(
  bytes: Uint8Array
): "image/jpeg" | "image/png" | "image/webp" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}

export const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp"
};
