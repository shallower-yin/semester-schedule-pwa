const STABLE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const LEGACY_DATE_VERSION = /^20\d{2}\.(?:0?[1-9]|1[0-2])\.(?:0?[1-9]|[12]\d|3[01])\.[1-9]\d*$/;

export function isStableAppVersion(value: unknown): value is string {
  return typeof value === "string" && STABLE_VERSION.test(value)
    && value.split(".").every((part) => Number.isSafeInteger(Number(part)));
}

export function isLegacyDateAppVersion(value: string): boolean {
  return LEGACY_DATE_VERSION.test(value);
}
