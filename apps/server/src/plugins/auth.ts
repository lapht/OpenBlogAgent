/** The API key: a fixed value, or a function returning the current one (a rotated key file). */
export type ApiKeyOption = string | (() => string | undefined) | undefined;
