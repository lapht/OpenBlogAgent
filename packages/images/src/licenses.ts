import type { LicenseCode } from "./types";

/** Which licenses a cover may have (ADR-066). */
export const LICENSE_POLICIES = ["commercial-modification", "commercial", "any"] as const;
export type LicensePolicy = (typeof LICENSE_POLICIES)[number];

/** Licenses that allow commercial use and modification (a crop is a modification). */
const COMMERCIAL_MODIFICATION = ["cc0", "pdm", "by", "by-sa", "pexels", "unsplash"];
const COMMERCIAL = [...COMMERCIAL_MODIFICATION, "by-nd"];
const ANY = [...COMMERCIAL, "by-nc", "by-nc-sa", "by-nc-nd"];

const ALLOWED: Record<LicensePolicy, ReadonlySet<string>> = {
  "commercial-modification": new Set(COMMERCIAL_MODIFICATION),
  commercial: new Set(COMMERCIAL),
  any: new Set(ANY)
};

/** Whether a license is allowed by the policy; an unknown license never is. */
export function licenseAllowed(license: LicenseCode, policy: LicensePolicy): boolean {
  return ALLOWED[policy].has(license.trim().toLowerCase());
}

/** How the license is named in a credit line: `CC BY 2.0`, `CC0 1.0`, `Public Domain Mark 1.0`. */
export function licenseLabel(license: LicenseCode, version?: string | null): string {
  const code = license.trim().toLowerCase();
  const suffix = version ? ` ${version}` : "";
  if (code === "cc0") return `CC0${suffix}`;
  if (code === "pdm") return `Public Domain Mark${suffix}`;
  if (code === "pexels") return "Pexels License";
  if (code === "unsplash") return "Unsplash License";
  return `CC ${code.toUpperCase()}${suffix}`;
}
