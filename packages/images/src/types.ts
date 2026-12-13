/** Where a stock image comes from. */
export type StockSourceId = "openverse" | "pexels" | "unsplash";
/** Who generated an image. */
export type GeneratorId = "cloudflare" | "openai-compatible";

/**
 * A license code: Creative Commons (`cc0`, `pdm`, `by`, `by-sa`, `by-nd`, `by-nc`, `by-nc-sa`,
 * `by-nc-nd`) as Openverse names them, or the site's own license (`pexels`, `unsplash`).
 */
export type LicenseCode = string;

/** A photo found by a stock source, with what its license asks to show. */
export interface StockImage {
  source: StockSourceId;
  id: string;
  title: string | null;
  description: string | null;
  tags: string[];
  /** The file to download (or, when `hotlinkOnly`, to show). */
  url: string;
  /** The page of the image on its site. */
  pageUrl: string;
  creator: string | null;
  creatorUrl: string | null;
  license: LicenseCode;
  licenseVersion: string | null;
  licenseUrl: string | null;
  /** Where Openverse found it (Flickr, Wikimedia Commons); null for the other sources. */
  provider: string | null;
  width: number | null;
  height: number | null;
  /** The source's terms ask to show the image from its own address, never a copy (Unsplash). */
  hotlinkOnly: boolean;
}

export interface StockImageSource {
  readonly id: StockSourceId;
  /** Landscape photos for the query whose license the policy allows, best first by the source. */
  search(query: string): Promise<StockImage[]>;
  /** Tells the source the image is used, when its terms ask for it (Unsplash). */
  markUsed?(image: StockImage): Promise<void>;
}

export interface GeneratedImage {
  bytes: Uint8Array;
  contentType: string;
  /** The model that made it, e.g. `@cf/black-forest-labs/flux-1-schnell`. */
  model: string;
  /** Cost in USD: reported, or estimated at the list price; 0 when unknown. */
  costUsd: number;
}

export interface ImageGenerator {
  readonly id: GeneratorId;
  readonly model: string;
  generate(prompt: string): Promise<GeneratedImage>;
}

/** `fetch` as the image sources use it: injected in tests. */
export type HttpFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Downloads an image through the safe fetcher (SSRF rules, size limit, image types only). */
export type ImageDownloader = (url: string) => Promise<{ bytes: Uint8Array; contentType: string }>;

export class ImageSourceError extends Error {
  constructor(
    readonly source: string,
    message: string,
    readonly status?: number
  ) {
    super(`${source}: ${message}`);
    this.name = "ImageSourceError";
  }
}
