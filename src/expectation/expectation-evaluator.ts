import { readFileSync } from "node:fs";
import { MemoryStore } from "../store/memory-store.js";
import type {
  EvaluatedSignal,
  ExpectationEvaluation,
  ExpectationTrigger,
  ExpectedSignal,
  FailureSignal,
  FeatureExpectation,
  Issue,
  RuntimeMarker,
  SessionEvent
} from "../types.js";

export class ExpectationEvaluator {
  constructor(private readonly store: MemoryStore) {}

  evaluateSession(sessionId: string): ExpectationEvaluation[] {
    const session = this.store.requireSession(sessionId);
    const expectations = this.store
      .listExpectations()
      .filter(
        (expectation) =>
          expectation.status !== "dismissed" &&
          (expectation.session_id === sessionId ||
            (!expectation.session_id && expectation.project_id === session.project_id))
      );

    return expectations.map((expectation) => this.evaluateExpectation(expectation, sessionId));
  }

  evaluateExpectation(expectation: FeatureExpectation, sessionId: string): ExpectationEvaluation {
    const session = this.store.requireSession(sessionId);
    const events = this.store.getEvents(sessionId).sort((left, right) => left.seq - right.seq);
    const trigger = firstMatchedTrigger(expectation.triggers, events);

    if (!trigger) {
      const sessionFinished = session.status === "stopped" || session.status === "failed";
      const missingSignals = sessionFinished
        ? expectation.expected_signals
          .filter((signal) => signal.required !== false)
          .map((signal) => evaluated(signal.kind, false, expectedSignalName(signal), undefined, "No trigger event was observed before the session completed."))
        : [];
      return this.store.addExpectationEvaluation({
        expectation_id: expectation.id,
        session_id: sessionId,
        status: sessionFinished ? "inconclusive" : events.length > 0 ? "pending" : "inconclusive",
        satisfied_signals: [],
        missing_signals: missingSignals,
        failure_signals: []
      });
    }

    const evaluationWindow = events.filter((event) => event.seq >= trigger.seq);
    const satisfiedSignals: EvaluatedSignal[] = [];
    const missingSignals: EvaluatedSignal[] = [];
    const observedFailureSignals: EvaluatedSignal[] = [];

    for (const failureSignal of expectation.failure_signals) {
      const evaluated = evaluateFailureSignal(failureSignal, evaluationWindow);
      if (evaluated.matched) {
        observedFailureSignals.push(evaluated);
      }
    }

    for (const expectedSignal of expectation.expected_signals) {
      const evaluated = evaluateExpectedSignal(expectedSignal, evaluationWindow);
      if (evaluated.matched) {
        satisfiedSignals.push(evaluated);
      } else if (expectedSignal.required !== false) {
        missingSignals.push(evaluated);
      }
    }

    const status =
      observedFailureSignals.length > 0 || missingSignals.length > 0
        ? "violated"
        : expectation.expected_signals.length > 0
          ? "satisfied"
          : "inconclusive";

    let issue: Issue | undefined;
    if (status === "violated") {
      issue = this.createExpectationIssue(expectation, sessionId, trigger.seq, events, missingSignals, observedFailureSignals);
    }

    const evaluation = this.store.addExpectationEvaluation({
      expectation_id: expectation.id,
      session_id: sessionId,
      status,
      matched_trigger_seq: trigger.seq,
      satisfied_signals: satisfiedSignals,
      missing_signals: missingSignals,
      failure_signals: observedFailureSignals,
      issue_id: issue?.id
    });

    this.store.updateExpectation(expectation.id, {
      status: status === "satisfied" ? "satisfied" : status === "violated" ? "violated" : expectation.status
    });

    return evaluation;
  }

  private createExpectationIssue(
    expectation: FeatureExpectation,
    sessionId: string,
    triggerSeq: number,
    events: SessionEvent[],
    missingSignals: EvaluatedSignal[],
    failureSignals: EvaluatedSignal[]
  ): Issue {
    const primaryFailure = failureSignals[0] ?? missingSignals[0];
    const signalName = primaryFailure?.name ?? primaryFailure?.kind ?? "expected signal";
    const latestSeq = Math.max(triggerSeq, events[events.length - 1]?.seq ?? triggerSeq);
    const markerSequence = events
      .filter(isRuntimeMarkerEvent)
      .map((event) => event.payload.name)
      .join(" -> ");

    return this.store.addIssue({
      session_id: sessionId,
      type: "feature_expectation_failed",
      severity: failureSignals.length > 0 ? "error" : "warning",
      confidence: confidenceForFailure(missingSignals, failureSignals),
      title: `${expectation.feature_name} expectation failed: ${signalName}`,
      actual_outcome: [
        markerSequence ? `Observed markers: ${markerSequence}.` : "No runtime markers were observed in the evaluation window.",
        failureSignals.length > 0 ? `Failure signals: ${failureSignals.map(signalSummary).join("; ")}.` : "",
        missingSignals.length > 0 ? `Missing expected signals: ${missingSignals.map(signalSummary).join("; ")}.` : ""
      ]
        .filter(Boolean)
        .join(" "),
      expected_outcome: expectation.expected_signals.map(expectedSignalSummary).join("; "),
      first_event_seq: triggerSeq,
      last_event_seq: latestSeq,
      status: "open",
      fingerprint: `expectation:${expectation.id}:${signalName}`
    });
  }
}

function firstMatchedTrigger(
  triggers: ExpectationTrigger[],
  events: SessionEvent[]
): { trigger: ExpectationTrigger; seq: number } | undefined {
  const effectiveTriggers = triggers.length > 0 ? triggers : [{ kind: "manual_session_start" } satisfies ExpectationTrigger];

  for (const event of events) {
    for (const trigger of effectiveTriggers) {
      if (triggerMatchesEvent(trigger, event)) {
        return { trigger, seq: event.seq };
      }
    }
  }

  const manual = effectiveTriggers.find((trigger) => trigger.kind === "manual_session_start");
  if (manual && events[0]) {
    return { trigger: manual, seq: events[0].seq };
  }

  return undefined;
}

function triggerMatchesEvent(trigger: ExpectationTrigger, event: SessionEvent): boolean {
  if (trigger.kind === "manual_session_start") {
    return event.seq === 1;
  }

  if (trigger.kind === "click" && event.type === "click") {
    const target = trigger.target;
    if (!target) {
      return true;
    }
    return (
      matchesOptional(target.test_id, event.payload.test_id) &&
      matchesOptional(target.text, event.payload.text) &&
      matchesOptional(target.selector, event.payload.selector)
    );
  }

  if (trigger.kind === "navigation" && event.type === "nav") {
    return matchesOptional(trigger.url_contains, event.payload.url);
  }

  if (trigger.kind === "marker_seen" && isRuntimeMarkerEvent(event)) {
    return markerMatches(event.payload, trigger.name, trigger.feature);
  }

  return false;
}

function evaluateExpectedSignal(signal: ExpectedSignal, events: SessionEvent[]): EvaluatedSignal {
  if (signal.kind === "marker_seen") {
    const event = events.find((candidate) => isRuntimeMarkerEvent(candidate) && markerMatches(candidate.payload, signal.name, signal.feature));
    return evaluated(signal.kind, Boolean(event), signal.name, event?.seq);
  }

  if (signal.kind === "marker_sequence") {
    let cursor = 0;
    let lastSeq: number | undefined;
    for (const event of events) {
      if (!isRuntimeMarkerEvent(event)) {
        continue;
      }
      if (event.payload.name === signal.names[cursor] && (!signal.feature || event.payload.feature === signal.feature)) {
        cursor += 1;
        lastSeq = event.seq;
      }
      if (cursor === signal.names.length) {
        return evaluated(signal.kind, true, signal.names.join(" -> "), lastSeq);
      }
    }
    return evaluated(signal.kind, false, signal.names.join(" -> "), lastSeq, "Marker sequence was not observed in order.");
  }

  if (signal.kind === "visible_text") {
    const event = latestSnapshotContaining(events, signal.text);
    return evaluated(signal.kind, Boolean(event), signal.text, event?.seq);
  }

  if (signal.kind === "element_present") {
    const needle = signal.test_id ? `data-testid="${signal.test_id}"` : signal.selector ?? signal.text ?? "";
    const event = needle ? latestSnapshotContaining(events, needle) : undefined;
    return evaluated(signal.kind, Boolean(event), needle || "element", event?.seq);
  }

  if (signal.kind === "url_contains") {
    const event = events.find((candidate) => candidate.type === "nav" && String(candidate.payload.url ?? "").includes(signal.value));
    return evaluated(signal.kind, Boolean(event), signal.value, event?.seq);
  }

  if (signal.kind === "network_success") {
    const event = events.find((candidate) => {
      if (candidate.type !== "network_response") {
        return false;
      }
      const status = Number(candidate.payload.status);
      return (
        status >= 200 &&
        status < 400 &&
        matchesOptional(signal.url_includes, candidate.payload.url) &&
        matchesOptional(signal.method, candidate.payload.method)
      );
    });
    return evaluated(signal.kind, Boolean(event), signal.url_includes ?? "successful network response", event?.seq);
  }

  if (signal.kind === "no_frontend_error") {
    const event = events.find((candidate) => candidate.type === "console_error" || candidate.type === "uncaught_exception");
    return evaluated(signal.kind, !event, signal.kind, event?.seq, event ? "Frontend error was observed." : undefined);
  }

  const event = events.find((candidate) => {
    if (candidate.type !== "network_response") {
      return false;
    }
    const status = Number(candidate.payload.status);
    const resourceType = String(candidate.payload.resource_type ?? "");
    const isApiLike = resourceType === "xhr" || resourceType === "fetch" || String(candidate.payload.url ?? "").includes("/api/");
    return isApiLike && status >= 400 && matchesOptional(signal.url_includes, candidate.payload.url);
  });
  return evaluated(signal.kind, !event, signal.url_includes ?? signal.kind, event?.seq, event ? "Failed API request was observed." : undefined);
}

function expectedSignalName(signal: ExpectedSignal): string {
  if (signal.kind === "marker_seen") {
    return signal.name;
  }
  if (signal.kind === "marker_sequence") {
    return signal.names.join(" -> ");
  }
  if (signal.kind === "visible_text") {
    return signal.text;
  }
  if (signal.kind === "url_contains") {
    return signal.value;
  }
  if (signal.kind === "network_success") {
    return signal.url_includes ?? "successful network response";
  }
  if (signal.kind === "element_present") {
    return signal.test_id ?? signal.selector ?? signal.text ?? "element";
  }
  if (signal.kind === "no_failed_api_request") {
    return signal.url_includes ?? signal.kind;
  }
  return signal.kind;
}

function evaluateFailureSignal(signal: FailureSignal, events: SessionEvent[]): EvaluatedSignal {
  if (signal.kind === "marker_seen") {
    const event = events.find((candidate) => isRuntimeMarkerEvent(candidate) && markerMatches(candidate.payload, signal.name, signal.feature));
    return evaluated(signal.kind, Boolean(event), signal.name, event?.seq);
  }

  if (signal.kind === "failed_api_request") {
    const threshold = signal.status_at_least ?? 400;
    const event = events.find(
      (candidate) =>
        candidate.type === "network_response" &&
        Number(candidate.payload.status) >= threshold &&
        matchesOptional(signal.url_includes, candidate.payload.url)
    );
    return evaluated(signal.kind, Boolean(event), signal.url_includes ?? `HTTP >= ${threshold}`, event?.seq);
  }

  if (signal.kind === "frontend_error") {
    const event = events.find((candidate) => candidate.type === "console_error" || candidate.type === "uncaught_exception");
    return evaluated(signal.kind, Boolean(event), signal.kind, event?.seq);
  }

  const event = events.find((candidate) => candidate.type === "nav" && matchesOptional(signal.url_contains, candidate.payload.url));
  return evaluated(signal.kind, Boolean(event), signal.url_contains ?? signal.kind, event?.seq);
}

function latestSnapshotContaining(events: SessionEvent[], text: string): SessionEvent | undefined {
  return [...events]
    .reverse()
    .find((event) =>
      (event.type === "dom_snapshot_ref" || event.type === "aria_snapshot_ref") &&
      snapshotContent(event).includes(text)
    );
}

function snapshotContent(event: SessionEvent): string {
  const storageUrl = String(event.payload.storage_url ?? "");
  if (!storageUrl) {
    return "";
  }

  try {
    return readFileSync(storageUrl, "utf8");
  } catch {
    return "";
  }
}

function markerMatches(marker: RuntimeMarker, name: string, feature?: string): boolean {
  return marker.name === name && (!feature || marker.feature === feature);
}

function isRuntimeMarkerEvent(event: SessionEvent): event is SessionEvent<RuntimeMarker> {
  return event.type === "runtime_marker";
}

function matchesOptional(expected: string | undefined, actual: unknown): boolean {
  return !expected || String(actual ?? "").includes(expected);
}

function evaluated(
  kind: EvaluatedSignal["kind"],
  matched: boolean,
  name?: string,
  eventSeq?: number,
  detail?: string
): EvaluatedSignal {
  return {
    kind,
    matched,
    ...(name ? { name } : {}),
    ...(eventSeq ? { event_seq: eventSeq } : {}),
    ...(detail ? { detail } : {})
  };
}

function signalSummary(signal: EvaluatedSignal): string {
  return signal.name ? `${signal.kind} ${signal.name}` : signal.kind;
}

function expectedSignalSummary(signal: ExpectedSignal): string {
  if (signal.kind === "marker_seen") {
    return `marker ${signal.name}`;
  }
  if (signal.kind === "marker_sequence") {
    return `marker sequence ${signal.names.join(" -> ")}`;
  }
  if (signal.kind === "visible_text") {
    return `visible text ${JSON.stringify(signal.text)}`;
  }
  if (signal.kind === "url_contains") {
    return `URL containing ${signal.value}`;
  }
  if (signal.kind === "network_success") {
    return `successful network response${signal.url_includes ? ` for ${signal.url_includes}` : ""}`;
  }
  if (signal.kind === "element_present") {
    return `element present ${signal.test_id ?? signal.selector ?? signal.text ?? ""}`.trim();
  }
  return signal.kind;
}

function confidenceForFailure(missingSignals: EvaluatedSignal[], failureSignals: EvaluatedSignal[]): number {
  if (failureSignals.some((signal) => signal.kind === "marker_seen")) {
    return 0.92;
  }
  if (missingSignals.some((signal) => signal.kind === "marker_seen" || signal.kind === "marker_sequence")) {
    return 0.88;
  }
  if (failureSignals.length > 0) {
    return 0.84;
  }
  return 0.72;
}
