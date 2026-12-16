export type HeaderToolId = "account" | "aiAssistant" | "translation" | "mindMap" | "audioTranscription" | "search" | "otp";

const STORAGE_KEY = "semester-schedule-header-tools-v2";
const LEGACY_STORAGE_KEY = "semester-schedule-header-tools";

export const DEFAULT_HEADER_TOOLS: HeaderToolId[] = ["account", "aiAssistant", "search"];
export const AVAILABLE_HEADER_TOOLS: HeaderToolId[] = ["account", "aiAssistant", "translation", "mindMap", "audioTranscription", "search", "otp"];
export const DESKTOP_HEADER_TOOLS: readonly HeaderToolId[] = AVAILABLE_HEADER_TOOLS;

function normalizeToolId(item: unknown, allowed: readonly HeaderToolId[]): HeaderToolId | null {
  if (typeof item !== "string") return null;
  const mapped = item === "scheduleAssistant" || item === "quickEntry" ? "aiAssistant" : item;
  return allowed.includes(mapped as HeaderToolId) ? mapped as HeaderToolId : null;
}

export function loadHeaderToolSettings(): HeaderToolId[] {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === null) return migrateLegacyHeaderToolSettings();
    const parsed = JSON.parse(saved) as unknown;
    if (!Array.isArray(parsed)) return [...DEFAULT_HEADER_TOOLS];
    const valid = parsed.flatMap((item) => {
      const normalized = normalizeToolId(item, AVAILABLE_HEADER_TOOLS);
      return normalized ? [normalized] : [];
    });
    return Array.from(new Set(valid));
  } catch {
    return [...DEFAULT_HEADER_TOOLS];
  }
}

export function saveHeaderToolSettings(items: HeaderToolId[]): HeaderToolId[] {
  const next = Array.from(new Set(items.filter((item) => AVAILABLE_HEADER_TOOLS.includes(item))));
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}

function migrateLegacyHeaderToolSettings(): HeaderToolId[] {
  const parsed = JSON.parse(localStorage.getItem(LEGACY_STORAGE_KEY) ?? "null") as unknown;
  const next = Array.isArray(parsed)
    ? Array.from(new Set(parsed.flatMap((item) => {
      const normalized = normalizeToolId(item, DEFAULT_HEADER_TOOLS);
      return normalized ? [normalized] : [];
    })))
    : [...DEFAULT_HEADER_TOOLS];
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}
