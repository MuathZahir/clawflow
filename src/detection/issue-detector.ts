import type { Issue, SessionEvent } from "../types.js";
import { MemoryStore } from "../store/memory-store.js";

export class IssueDetectionService {
  constructor(private readonly store: MemoryStore) {}

  evaluateSession(sessionId: string): Issue[] {
    const events = this.store.getEvents(sessionId);
    for (const event of events) {
      this.evaluateEvent(event, events);
    }
    this.detectDeadClicks(sessionId, events);
    return this.store.listIssues(sessionId);
  }

  evaluateEvent(event: SessionEvent, allEvents: SessionEvent[]): Issue | undefined {
    if (event.type === "uncaught_exception") {
      return this.createFrontendError(event);
    }

    if (event.type === "console_error") {
      const message = String(event.payload.message ?? "");
      if (message.toLowerCase().includes("uncaught") || message.toLowerCase().includes("unhandled")) {
        return this.createFrontendError(event);
      }
    }

    if (event.type === "network_response") {
      return this.createFailedApiIssue(event, allEvents);
    }

    if (event.type === "user_note") {
      return this.createUserReportedIssue(event, allEvents);
    }

    return undefined;
  }

  private createFrontendError(event: SessionEvent): Issue {
    const message = String(event.payload.message ?? event.payload.error ?? "Unhandled frontend exception");
    const stack = String(event.payload.stack ?? "");
    const fingerprint = `frontend:${message}:${stack.split("\n").slice(0, 2).join("|")}`;

    return this.store.addIssue({
      session_id: event.session_id,
      type: "uncaught_frontend_error",
      severity: "critical",
      confidence: 0.96,
      title: `Unhandled frontend error: ${truncate(message, 96)}`,
      actual_outcome: message,
      expected_outcome: "The page should complete the interaction without throwing a runtime error.",
      first_event_seq: event.seq,
      last_event_seq: event.seq,
      status: "open",
      fingerprint
    });
  }

  private createFailedApiIssue(event: SessionEvent, allEvents: SessionEvent[]): Issue | undefined {
    const status = Number(event.payload.status);
    const resourceType = String(event.payload.resource_type ?? "");
    const isApiLike = resourceType === "xhr" || resourceType === "fetch" || String(event.payload.url ?? "").includes("/api/");
    const failedServerRequest = status >= 500;
    const failedClientApiRequest = isApiLike && status >= 400;

    if (!failedServerRequest && !failedClientApiRequest) {
      return undefined;
    }

    if (isLowValueStaticNoise(event)) {
      return undefined;
    }

    const url = String(event.payload.url ?? "unknown endpoint");
    const method = String(event.payload.method ?? "GET");
    const confidence = failedServerRequest ? 0.92 : 0.82;
    const severity = failedServerRequest ? "error" : "warning";
    const relatedAction = nearestAction(event, allEvents);
    const firstSeq = Math.min(event.seq, relatedAction?.seq ?? event.seq);
    const lastSeq = Math.max(event.seq, relatedAction?.seq ?? event.seq);

    return this.store.addIssue({
      session_id: event.session_id,
      type: "failed_api_request",
      severity,
      confidence,
      title: `${method} ${new URLSafe(url).pathname()} returned ${status}`,
      actual_outcome: `${method} ${url} returned HTTP ${status}.`,
      expected_outcome: "The request should complete successfully for this user flow.",
      first_event_seq: firstSeq,
      last_event_seq: lastSeq,
      status: "open",
      fingerprint: `api:${method}:${stripQuery(url)}:${status}`
    });
  }

  private createUserReportedIssue(event: SessionEvent, events: SessionEvent[]): Issue {
    const note = String(event.payload.note ?? "User reported an issue.");
    const previous = events.filter((candidate) => candidate.seq <= event.seq).slice(-8);
    const firstSeq = previous[0]?.seq ?? event.seq;

    return this.store.addIssue({
      session_id: event.session_id,
      type: "user_reported_subjective_issue",
      severity: "warning",
      confidence: 0.7,
      title: `User note: ${truncate(note, 96)}`,
      actual_outcome: note,
      expected_outcome: "The flow should match the user-provided expectation.",
      first_event_seq: firstSeq,
      last_event_seq: event.seq,
      status: "open",
      fingerprint: `note:${event.seq}:${truncate(note, 48)}`
    });
  }

  private detectDeadClicks(sessionId: string, events: SessionEvent[]): void {
    const clicks = events.filter((event) => event.type === "click");

    for (let index = 0; index < clicks.length; index += 1) {
      const current = clicks[index];
      const target = clickTargetKey(current);
      const repeated = clicks
        .slice(index + 1)
        .filter((candidate) => clickTargetKey(candidate) === target)
        .filter((candidate) => Date.parse(candidate.ts) - Date.parse(current.ts) <= 4000);

      if (repeated.length < 2) {
        continue;
      }

      const last = repeated[repeated.length - 1] ?? current;
      const signals = events.filter((event) => event.seq > current.seq && event.seq <= last.seq);
      const hasProgressSignal = signals.some((event) =>
        ["nav", "network_request", "network_response", "uncaught_exception"].includes(event.type)
      );

      if (hasProgressSignal) {
        continue;
      }

      this.store.addIssue({
        session_id: sessionId,
        type: "dead_click",
        severity: "warning",
        confidence: 0.72,
        title: `Repeated click did not produce a visible signal: ${target}`,
        actual_outcome: "The same target was clicked repeatedly without navigation, network activity, or a runtime signal.",
        expected_outcome: "The click should produce feedback, navigation, network activity, or a state change.",
        first_event_seq: current.seq,
        last_event_seq: last.seq,
        status: "open",
        fingerprint: `dead-click:${target}:${current.seq}`
      });
    }
  }
}

function isLowValueStaticNoise(event: SessionEvent): boolean {
  if (event.type !== "network_response") {
    return false;
  }

  const url = String(event.payload.url ?? "");
  const resourceType = String(event.payload.resource_type ?? "");
  const status = Number(event.payload.status ?? 0);
  const isApiLike = resourceType === "xhr" || resourceType === "fetch" || url.includes("/api/");
  if (isApiLike || status < 400) {
    return false;
  }

  const pathname = new URLSafe(url).pathname().toLowerCase();
  if (pathname.endsWith("/favicon.ico") || pathname.endsWith("/robots.txt") || pathname.endsWith(".map")) {
    return true;
  }

  if (resourceType === "image" || resourceType === "stylesheet" || resourceType === "font" || resourceType === "media") {
    return true;
  }

  return [".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".ico", ".css", ".woff", ".woff2", ".ttf", ".eot"].some(
    (extension) => pathname.endsWith(extension)
  );
}

function nearestAction(event: SessionEvent, allEvents: SessionEvent[]): SessionEvent | undefined {
  const eventTime = Date.parse(event.ts);
  const candidates = allEvents
    .filter((candidate) => candidate.type === "click" || candidate.type === "input" || candidate.type === "nav")
    .map((candidate) => ({ event: candidate, distance: Math.abs(Date.parse(candidate.ts) - eventTime) }))
    .filter((candidate) => candidate.distance <= 3000)
    .sort((left, right) => left.distance - right.distance);

  return candidates[0]?.event;
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value;
}

function stripQuery(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.split("?")[0] ?? url;
  }
}

function clickTargetKey(event: SessionEvent): string {
  const testId = String(event.payload.test_id ?? "");
  const role = String(event.payload.role ?? "");
  const text = String(event.payload.text ?? "");
  const tag = String(event.payload.tag_name ?? "element");
  return testId || `${role}:${text}` || tag;
}

class URLSafe {
  constructor(private readonly rawUrl: string) {}

  pathname(): string {
    try {
      return new URL(this.rawUrl).pathname;
    } catch {
      return this.rawUrl;
    }
  }
}
