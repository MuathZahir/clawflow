import type { RuntimeMarker, RuntimeMarkerPhase } from "../types.js";

const markerPrefix = "[clawflow:marker]";
const dangerousMarkerKeyPattern =
  /password|token|secret|cookie|authorization|email|body|payload|raw|credit_card|ssn/i;

export function parseRuntimeMarker(text: string): RuntimeMarker | undefined {
  const rawJson = text.slice(markerPrefix.length).trim();
  if (!rawJson || rawJson.length > 5000) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(rawJson) as unknown;
    return sanitizeRuntimeMarker(parsed, "frontend");
  } catch {
    return undefined;
  }
}

export function sanitizeRuntimeMarker(
  value: unknown,
  defaultSource: RuntimeMarker["source"] = "frontend"
): RuntimeMarker | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const candidate = value as Record<string, unknown>;
  const feature = safeMarkerString(candidate.feature, 120);
  const name = safeMarkerString(candidate.name, 160);
  if (!feature || !name) {
    return undefined;
  }

  const phase = runtimeMarkerPhase(candidate.phase);
  if (!phase) {
    return undefined;
  }

  const source = runtimeMarkerSource(candidate.source) ?? defaultSource;
  const traceId = safeMarkerString(candidate.trace_id, 120);
  const expectationId = safeMarkerString(candidate.expectation_id, 120);
  const data = sanitizeMarkerData(candidate.data);

  return {
    feature,
    name,
    phase,
    ...(source ? { source } : {}),
    ...(traceId ? { trace_id: traceId } : {}),
    ...(expectationId ? { expectation_id: expectationId } : {}),
    ...(data && Object.keys(data).length > 0 ? { data } : {})
  };
}

export function markerConsolePrefix(): string {
  return markerPrefix;
}

function runtimeMarkerSource(value: unknown): RuntimeMarker["source"] | undefined {
  if (value === "frontend" || value === "backend") {
    return value;
  }
  return undefined;
}

function runtimeMarkerPhase(value: unknown): RuntimeMarkerPhase | undefined {
  if (value === "start" || value === "checkpoint" || value === "success" || value === "failure") {
    return value;
  }
  return undefined;
}

function sanitizeMarkerData(value: unknown): RuntimeMarker["data"] | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const result: NonNullable<RuntimeMarker["data"]> = {};
  for (const [key, rawValue] of Object.entries(value as Record<string, unknown>).slice(0, 50)) {
    const safeKey = safeMarkerDataKey(key);
    if (!safeKey) {
      continue;
    }

    if (dangerousMarkerKeyPattern.test(key)) {
      result[safeKey] = "[redacted]";
      continue;
    }

    const safeValue = safeMarkerPrimitive(rawValue);
    if (safeValue !== undefined) {
      result[safeKey] = safeValue;
    }
  }

  return result;
}

function safeMarkerDataKey(key: string): string | undefined {
  const normalized = key.replace(/[^a-zA-Z0-9_.-]+/g, "_").slice(0, 64);
  return normalized || undefined;
}

function safeMarkerPrimitive(value: unknown): string | number | boolean | null | undefined {
  if (value === null || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string") {
    return value.slice(0, 200);
  }
  return undefined;
}

function safeMarkerString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}
