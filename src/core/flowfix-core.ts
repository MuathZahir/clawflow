import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { BrowserRuntimeService } from "../browser/browser-runtime.js";
import { IssueDetectionService } from "../detection/issue-detector.js";
import { ExpectationEvaluator } from "../expectation/expectation-evaluator.js";
import { sanitizeRuntimeMarker } from "../markers/runtime-marker.js";
import { ReproGenerator } from "../repro/repro-generator.js";
import { FileBackedStore } from "../store/file-backed-store.js";
import { MemoryStore } from "../store/memory-store.js";
import { ValidationRunner } from "../validation/validation-runner.js";
import type {
  AppUrlCheckResult,
  Artifact,
  ArtifactContent,
  CheckAppUrlInput,
  CreateExpectationInput,
  ExpectationEvaluation,
  ExpectationScope,
  ExpectationTrigger,
  FeatureExpectation,
  FixAttempt,
  ExpectedSignal,
  FailureSignal,
  FlowAction,
  FlowRunResult,
  Issue,
  IssueBundle,
  IssueBundleSummary,
  RuntimeMarker,
  Repro,
  ReproStep,
  Session,
  SessionEvent,
  StartSessionInput,
  ValidationResult
} from "../types.js";
import { makeId } from "../utils/ids.js";
import { nowIso } from "../utils/time.js";

export class FlowFixCore {
  readonly store: MemoryStore;
  readonly detector: IssueDetectionService;
  readonly expectationEvaluator: ExpectationEvaluator;
  readonly browserRuntime: BrowserRuntimeService;
  readonly reproGenerator: ReproGenerator;
  readonly validationRunner: ValidationRunner;

  constructor(
    store: MemoryStore = new FileBackedStore(),
    private readonly artifactRoot = path.resolve(process.cwd(), "artifacts")
  ) {
    this.store = store;
    this.detector = new IssueDetectionService(this.store);
    this.expectationEvaluator = new ExpectationEvaluator(this.store);
    this.browserRuntime = new BrowserRuntimeService(this.store, this.detector);
    this.reproGenerator = new ReproGenerator(this.store);
    this.validationRunner = new ValidationRunner(this.store);
  }

  async startSession(input: StartSessionInput): Promise<Session> {
    return this.browserRuntime.startSession(input);
  }

  async checkAppUrl(input: CheckAppUrlInput): Promise<AppUrlCheckResult> {
    const timeoutMs = normalizeTimeoutMs(input.timeout_ms);

    try {
      const response = await fetch(input.base_url, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs)
      });
      return {
        reachable: true,
        status: response.status,
        final_url: response.url
      };
    } catch (error) {
      return {
        reachable: false,
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  async stopSession(sessionId: string): Promise<Session> {
    const session = await this.browserRuntime.stopSession(sessionId);
    this.expectationEvaluator.evaluateSession(sessionId);
    return session;
  }

  async runFlowActions(sessionId: string, actions: FlowAction[]): Promise<FlowRunResult> {
    return this.browserRuntime.runFlowActions(sessionId, actions);
  }

  getSession(sessionId: string): Session {
    return this.store.requireSession(sessionId);
  }

  listSessions(): Session[] {
    return this.store.listSessions();
  }

  listIssues(sessionId: string) {
    return this.detector.evaluateSession(sessionId);
  }

  addUserNote(sessionId: string, note: string) {
    const event = this.store.addEvent({
      session_id: sessionId,
      type: "user_note",
      page_id: "page_main",
      frame_id: "frame_root",
      severity: "warning",
      payload: { note }
    });
    return this.detector.evaluateEvent(event, this.store.getEvents(sessionId));
  }

  createExpectation(input: CreateExpectationInput): FeatureExpectation {
    const timings = { validationMs: 0, sessionLookupMs: 0, persistMs: 0 };

    const validationStarted = performance.now();
    const validated = validateCreateExpectationInput(input);
    timings.validationMs = performance.now() - validationStarted;

    const sessionLookupStarted = performance.now();
    const session = validated.session_id ? this.store.requireSession(validated.session_id) : undefined;
    timings.sessionLookupMs = performance.now() - sessionLookupStarted;
    if (session && validated.project_id && validated.project_id !== session.project_id) {
      throw new Error(
        `Invalid expectation ownership: session_id ${validated.session_id} belongs to project ${session.project_id}. Omit project_id or use the session's project_id.`
      );
    }

    const persistStarted = performance.now();
    const expectation = this.store.addExpectation({
      project_id: validated.project_id ?? session?.project_id,
      session_id: validated.session_id,
      feature_name: validated.feature_name,
      intent_summary: validated.intent_summary,
      source: validated.source ?? "agent_declared",
      status: validated.status ?? "active",
      scope: validated.scope,
      triggers: validated.triggers,
      expected_signals: validated.expected_signals,
      failure_signals: validated.failure_signals ?? []
    });
    timings.persistMs = performance.now() - persistStarted;
    emitExpectationTiming(validated, timings);
    return expectation;
  }

  ingestRuntimeMarker(sessionId: string, input: unknown): SessionEvent<RuntimeMarker> {
    this.store.requireSession(sessionId);
    const marker = sanitizeRuntimeMarker(input, "backend");
    if (!marker) {
      throw new Error("Invalid runtime marker input.");
    }

    const event = this.store.addEvent({
      session_id: sessionId,
      type: "runtime_marker",
      page_id: "page_main",
      frame_id: "frame_root",
      severity: marker.phase === "failure" ? "error" : "info",
      payload: marker
    }) as SessionEvent<RuntimeMarker>;
    this.detector.evaluateEvent(event, this.store.getEvents(sessionId));
    return event;
  }

  updateExpectation(expectationId: string, patch: Partial<FeatureExpectation>): FeatureExpectation {
    return this.store.updateExpectation(expectationId, patch);
  }

  getExpectation(expectationId: string): FeatureExpectation {
    return this.store.requireExpectation(expectationId);
  }

  listExpectations(filter: { projectId?: string; sessionId?: string; status?: FeatureExpectation["status"] } = {}) {
    return this.store.listExpectations(filter);
  }

  attachExpectationToSession(expectationId: string, sessionId: string): FeatureExpectation {
    return this.store.attachExpectationToSession(expectationId, sessionId);
  }

  addExpectationEvaluation(input: Omit<ExpectationEvaluation, "id" | "created_at">): ExpectationEvaluation {
    return this.store.addExpectationEvaluation(input);
  }

  listExpectationEvaluations(filter: { expectationId?: string; sessionId?: string } = {}): ExpectationEvaluation[] {
    return this.store.listExpectationEvaluations(filter);
  }

  evaluateSessionExpectations(sessionId: string): ExpectationEvaluation[] {
    return this.expectationEvaluator.evaluateSession(sessionId);
  }

  listMarkers(sessionId: string): Array<SessionEvent<RuntimeMarker>> {
    return this.store
      .getEvents(sessionId)
      .filter((event): event is SessionEvent<RuntimeMarker> => event.type === "runtime_marker");
  }

  getIssueBundle(issueId: string): IssueBundle {
    const issue = this.store.requireIssue(issueId);
    const evaluation = this.store.listExpectationEvaluations({ sessionId: issue.session_id }).find((candidate) => candidate.issue_id === issue.id);
    const expectation = evaluation ? this.store.getExpectation(evaluation.expectation_id) : undefined;
    const repro = this.store.getReproForIssue(issue.id);
    const artifacts = [
      ...this.store.listArtifacts("session", issue.session_id),
      ...(repro ? this.store.listArtifacts("repro", repro.id) : [])
    ];
    const events = this.store
      .getEvents(issue.session_id)
      .filter((event) => event.seq >= issue.first_event_seq && event.seq <= issue.last_event_seq);

    return {
      issue,
      summary: summarizeIssueBundle(issue, events, artifacts, expectation, evaluation, repro),
      events,
      artifacts,
      repro,
      expectation,
      evaluation
    };
  }

  listArtifacts(ownerType: Artifact["owner_type"], ownerId: string): Artifact[] {
    return this.store.listArtifacts(ownerType, ownerId);
  }

  getArtifact(artifactId: string): Artifact {
    return this.store.requireArtifact(artifactId);
  }

  async readArtifactContent(artifactId: string): Promise<ArtifactContent> {
    const artifact = this.store.requireArtifact(artifactId);
    if (!isSafeTextArtifact(artifact)) {
      throw new Error(`Artifact ${artifact.id} content is not exposed by the Control API.`);
    }

    return {
      artifact,
      encoding: "utf8",
      content: await readFile(artifact.storage_url, "utf8")
    };
  }

  getTraceArtifact(sessionId: string): Artifact | undefined {
    return this.store
      .listArtifacts("session", sessionId)
      .filter((artifact) => artifact.artifact_type === "trace")
      .sort((left, right) => right.created_at.localeCompare(left.created_at))[0];
  }

  getConsoleExcerpt(input: { issueId?: string; sessionId?: string; limit?: number }): SessionEvent[] {
    return this.eventsForArtifactScope(input)
      .filter((event) => event.type === "console_error" || event.type === "console_warning" || event.type === "uncaught_exception")
      .slice(-(input.limit ?? 50));
  }

  getNetworkExcerpt(input: { issueId?: string; sessionId?: string; limit?: number }): SessionEvent[] {
    return this.eventsForArtifactScope(input)
      .filter(
        (event) =>
          event.type === "network_request" || event.type === "network_response" || event.type === "network_failure"
      )
      .slice(-(input.limit ?? 50));
  }

  async generateRepro(issueId: string, maxSteps?: number) {
    const repro = this.reproGenerator.generate(issueId, maxSteps);
    const issue = this.store.requireIssue(issueId);
    const session = this.store.requireSession(issue.session_id);
    const environment = this.store.getEnvironment(session.environment_id);
    const minimized = await this.minimizeRepro(repro.id, environment?.base_url);
    const quality = await this.validationRunner.runReproAttempts(minimized.id, environment?.base_url, 3);
    const flakeScore = quality.flake_score ?? 1;
    const updated = this.store.updateRepro(minimized.id, { flake_score: flakeScore });

    if (quality.status !== "failed" || flakeScore > 0.35) {
      throw new Error(
        `Generated repro is unstable or did not reproduce the issue. Status: ${quality.status}, flake_score: ${flakeScore.toFixed(2)}.`
      );
    }

    return updated;
  }

  async runRepro(reproId: string, baseUrl?: string): Promise<ValidationResult> {
    return this.validationRunner.runRepro(reproId, baseUrl);
  }

  startFixAttempt(issueId: string, summary?: string): FixAttempt {
    this.store.requireIssue(issueId);
    return this.store.addFixAttempt({
      issue_id: issueId,
      status: "started",
      summary
    });
  }

  getFixAttempt(attemptId: string): FixAttempt {
    return this.store.requireFixAttempt(attemptId);
  }

  listFixAttempts(issueId: string): FixAttempt[] {
    this.store.requireIssue(issueId);
    return this.store.listFixAttempts(issueId);
  }

  async recordFixPatch(attemptId: string, patchText: string, summary?: string): Promise<FixAttempt> {
    const attempt = this.store.requireFixAttempt(attemptId);
    if (patchText.trim() === "") {
      throw new Error("Patch text must not be empty.");
    }

    const patchDir = path.join(this.artifactRoot, "fixes", attempt.id);
    await mkdir(patchDir, { recursive: true });
    const patchPath = path.join(patchDir, "patch.diff");
    await writeFile(patchPath, patchText, "utf8");
    const fileStats = await stat(patchPath);
    const sha256 = createHash("sha256").update(await readFile(patchPath)).digest("hex");
    const artifact = this.store.addArtifact({
      id: makeId("art"),
      owner_type: "fix_attempt",
      owner_id: attempt.id,
      artifact_type: "patch",
      storage_url: patchPath,
      sha256,
      size_bytes: fileStats.size,
      created_at: nowIso()
    });

    return this.store.updateFixAttempt(attempt.id, {
      status: "patch_recorded",
      patch_artifact_id: artifact.id,
      summary: summary ?? attempt.summary
    });
  }

  rollbackFixAttempt(attemptId: string): FixAttempt {
    const attempt = this.store.requireFixAttempt(attemptId);
    return this.store.updateFixAttempt(attempt.id, { status: "rolled_back" });
  }

  async validateFixAttempt(attemptId: string, baseUrl?: string): Promise<FixAttempt> {
    const attempt = this.store.requireFixAttempt(attemptId);
    const issue = this.store.requireIssue(attempt.issue_id);
    const repro = this.store.getReproForIssue(issue.id);
    if (!repro) {
      throw new Error(`Issue ${issue.id} needs a generated repro before validating a fix attempt.`);
    }

    const validation = await this.validationRunner.runReproAttempts(repro.id, baseUrl, 2);
    const passed = validation.attempts?.every((candidate) => candidate.status === "passed") ?? validation.status === "passed";
    const normalized: ValidationResult = {
      ...validation,
      status: passed ? "passed" : "failed",
      errors: passed ? [] : validation.errors
    };

    if (passed) {
      this.store.updateIssue(issue.id, { status: "validated" });
    }

    return this.store.updateFixAttempt(attempt.id, {
      status: passed ? "validated" : "validation_failed",
      validation: normalized
    });
  }

  private eventsForArtifactScope(input: { issueId?: string; sessionId?: string }): SessionEvent[] {
    if (input.issueId) {
      const issue = this.store.requireIssue(input.issueId);
      return this.store
        .getEvents(issue.session_id)
        .filter((event) => event.seq >= issue.first_event_seq && event.seq <= issue.last_event_seq);
    }

    if (input.sessionId) {
      return this.store.getEvents(input.sessionId);
    }

    throw new Error("Provide issue_id or session_id.");
  }

  private async minimizeRepro(reproId: string, baseUrl?: string): Promise<Repro> {
    let repro = this.store.requireRepro(reproId);
    const issue = this.store.requireIssue(repro.issue_id);
    const evaluation = issue.type === "feature_expectation_failed"
      ? this.store.listExpectationEvaluations({ sessionId: issue.session_id }).find((candidate) => candidate.issue_id === issue.id)
      : undefined;
    const minimizationContext = buildMinimizationContext(issue, evaluation, this.store.getEvents(issue.session_id));
    const originalStepCount = repro.steps.length;
    let steps = [...repro.steps];
    let attemptedRemovals = 0;
    let acceptedRemovals = 0;
    let index = 1;

    while (index < steps.length) {
      const step = steps[index]!;
      if (!canTryRemoveStep(step, minimizationContext)) {
        index += 1;
        continue;
      }

      const candidateSteps = [...steps.slice(0, index), ...steps.slice(index + 1)];
      attemptedRemovals += 1;
      const quality = await this.validationRunner.runStepAttempts(
        repro.id,
        candidateSteps,
        repro.assertions,
        baseUrl,
        3
      );

      if (quality.status === "failed" && (quality.flake_score ?? 1) <= 0.35) {
        steps = candidateSteps;
        acceptedRemovals += 1;
        continue;
      }

      index += 1;
    }

    if (acceptedRemovals === 0) {
      return this.reproGenerator.rewriteRepro(repro.id, repro.steps, {
        original_step_count: originalStepCount,
        minimized_step_count: repro.steps.length,
        removed_step_count: 0,
        attempted_removals: attemptedRemovals,
        accepted_removals: acceptedRemovals
      });
    }

    repro = this.reproGenerator.rewriteRepro(repro.id, steps, {
      original_step_count: originalStepCount,
      minimized_step_count: steps.length,
      removed_step_count: originalStepCount - steps.length,
      attempted_removals: attemptedRemovals,
      accepted_removals: acceptedRemovals
    });
    return repro;
  }
}

export const core = new FlowFixCore();

type ClickTriggerTarget = NonNullable<Extract<ExpectationTrigger, { kind: "click" }>["target"]>;
type ReproMinimizationContext = {
  issueFirstSeq: number;
  issueLastSeq: number;
  mode: "strict" | "expectation";
  protectedSeqs: Set<number>;
};

function isSafeTextArtifact(artifact: Artifact): boolean {
  return ["dom_snapshot", "aria_snapshot", "console_excerpt", "network_excerpt", "repro_script", "patch"].includes(
    artifact.artifact_type
  );
}

function canTryRemoveStep(step: ReproStep, context: ReproMinimizationContext): boolean {
  if (step.action === "goto") {
    return false;
  }

  if (step.action === "fill") {
    return false;
  }

  const sourceSeq = step.source_event_seq;
  if (!sourceSeq) {
    return false;
  }

  if (context.protectedSeqs.has(sourceSeq)) {
    return false;
  }

  if (context.mode === "strict") {
    return sourceSeq < context.issueFirstSeq || sourceSeq > context.issueLastSeq;
  }

  return true;
}

function buildMinimizationContext(
  issue: Issue,
  evaluation: ExpectationEvaluation | undefined,
  events: SessionEvent[]
): ReproMinimizationContext {
  const protectedSeqs = new Set<number>();

  if (!evaluation || issue.type !== "feature_expectation_failed") {
    return {
      issueFirstSeq: issue.first_event_seq,
      issueLastSeq: issue.last_event_seq,
      mode: "strict",
      protectedSeqs
    };
  }

  const matchedTriggerSeq = evaluation.matched_trigger_seq;
  if (matchedTriggerSeq) {
    protectedSeqs.add(matchedTriggerSeq);
    const triggerEvent = events.find((event) => event.seq === matchedTriggerSeq);
    if (triggerEvent?.type === "runtime_marker") {
      const precedingAction = [...events]
        .filter((event) => event.seq < matchedTriggerSeq && (event.type === "click" || event.type === "input"))
        .sort((left, right) => right.seq - left.seq)[0];
      if (precedingAction) {
        protectedSeqs.add(precedingAction.seq);
      }
    }
  }

  for (const signal of [...evaluation.satisfied_signals, ...evaluation.failure_signals]) {
    if (signal.event_seq) {
      protectedSeqs.add(signal.event_seq);
    }
  }

  return {
    issueFirstSeq: issue.first_event_seq,
    issueLastSeq: issue.last_event_seq,
    mode: "expectation",
    protectedSeqs
  };
}

function summarizeIssueBundle(
  issue: Issue,
  events: SessionEvent[],
  artifacts: Artifact[],
  expectation: FeatureExpectation | undefined,
  evaluation: ExpectationEvaluation | undefined,
  repro: Repro | undefined
): IssueBundleSummary {
  const observedMarkers = events
    .filter((event): event is SessionEvent<RuntimeMarker> => event.type === "runtime_marker")
    .map((event) => event.payload.name);
  const missingSignals = evaluation?.missing_signals.map(signalSummary) ?? [];
  const failureSignals = evaluation?.failure_signals.map(signalSummary) ?? [];
  const likelyFixArea = likelyFixAreaForIssue(issue, evaluation, events);
  const artifactCounts = artifacts.reduce<IssueBundleSummary["artifact_counts"]>((counts, artifact) => {
    counts[artifact.artifact_type] = (counts[artifact.artifact_type] ?? 0) + 1;
    return counts;
  }, {});

  return {
    diagnosis: diagnosisForIssue(issue, expectation, missingSignals, failureSignals, observedMarkers),
    expected: expectation?.intent_summary || issue.expected_outcome,
    actual: issue.actual_outcome,
    observed_markers: observedMarkers,
    missing_signals: missingSignals,
    failure_signals: failureSignals,
    ...(likelyFixArea ? { likely_fix_area: likelyFixArea } : {}),
    ...(repro ? { repro_id: repro.id } : {}),
    next_actions: [
      repro
        ? "Inspect the generated repro and fix the code path that prevents the expected signals."
        : "Generate a repro before patching so the fix can be validated.",
      "After applying the fix locally, call fix.validate_attempt with the app base URL."
    ],
    artifact_counts: artifactCounts
  };
}

function diagnosisForIssue(
  issue: Issue,
  expectation: FeatureExpectation | undefined,
  missingSignals: string[],
  failureSignals: string[],
  observedMarkers: string[]
): string {
  if (issue.type === "feature_expectation_failed") {
    const feature = expectation?.feature_name ?? "Feature";
    const observed = observedMarkers.length > 0 ? `Observed markers: ${observedMarkers.join(" -> ")}.` : "No runtime markers were observed.";
    const missing = missingSignals.length > 0 ? `Missing: ${missingSignals.join("; ")}.` : "";
    const failures = failureSignals.length > 0 ? `Failure signals: ${failureSignals.join("; ")}.` : "";
    return `${feature} did not satisfy its declared expectation. ${observed} ${missing} ${failures}`.trim();
  }

  return `${issue.title}. ${issue.actual_outcome}`;
}

function signalSummary(signal: { kind: string; name?: string }): string {
  return signal.name ? `${signal.kind} ${signal.name}` : signal.kind;
}

function likelyFixAreaForIssue(
  issue: Issue,
  evaluation: ExpectationEvaluation | undefined,
  events: SessionEvent[]
): string | undefined {
  if (issue.type === "failed_api_request") {
    return "backend/API request path";
  }

  if (issue.type === "uncaught_frontend_error") {
    return "frontend runtime error path";
  }

  if (issue.type !== "feature_expectation_failed" || !evaluation) {
    return undefined;
  }

  if (evaluation.failure_signals.some((signal) => signal.kind === "failed_api_request")) {
    return "backend/API request path";
  }

  if (evaluation.failure_signals.some((signal) => signal.kind === "frontend_error")) {
    return "frontend runtime error path";
  }

  const observedMarkers = events
    .filter((event): event is SessionEvent<RuntimeMarker> => event.type === "runtime_marker")
    .map((event) => event.payload);
  const observedNames = new Set(observedMarkers.map((marker) => marker.name));
  const hasBackendMarker = observedMarkers.some((marker) => marker.source === "backend");
  const hasFrontendApiSuccess =
    observedNames.has("invite.submit.api_succeeded") ||
    observedMarkers.some((marker) => marker.name.includes("api_succeeded"));
  const missingVisibleSuccess = evaluation.missing_signals.some(
    (signal) =>
      (signal.kind === "marker_seen" && /success_visible/i.test(signal.name ?? "")) ||
      (signal.kind === "visible_text" && Boolean(signal.name))
  );

  if ((hasBackendMarker || hasFrontendApiSuccess) && missingVisibleSuccess) {
    return "frontend post-success state/rendering";
  }

  if (evaluation.missing_signals.some((signal) => signal.kind === "visible_text" || signal.kind === "element_present")) {
    return "frontend post-success state/rendering";
  }

  if (evaluation.missing_signals.some((signal) => signal.kind === "marker_seen" || signal.kind === "marker_sequence")) {
    return "event handler or marker instrumentation path";
  }

  return undefined;
}

function validateCreateExpectationInput(input: CreateExpectationInput): CreateExpectationInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Invalid expectation input: expected a JSON object.");
  }

  const raw = input as unknown as Record<string, unknown>;
  return {
    project_id: optionalStringField(raw, "project_id"),
    session_id: optionalStringField(raw, "session_id"),
    feature_name: requiredStringField(raw, "feature_name"),
    intent_summary: requiredStringField(raw, "intent_summary"),
    source: validateExpectationSource(raw.source),
    status: validateExpectationStatus(raw.status),
    scope: validateExpectationScope(raw.scope),
    triggers: validateExpectationTriggers(raw.triggers),
    expected_signals: validateExpectedSignals(raw.expected_signals),
    failure_signals: raw.failure_signals === undefined ? [] : validateFailureSignals(raw.failure_signals)
  };
}

function validateExpectationTriggers(value: unknown): ExpectationTrigger[] {
  const items = requiredArrayField(value, "triggers");
  return items.map((item, index) => validateExpectationTrigger(item, `triggers[${index}]`));
}

function validateExpectedSignals(value: unknown): ExpectedSignal[] {
  const items = requiredArrayField(value, "expected_signals");
  return items.map((item, index) => validateExpectedSignal(item, `expected_signals[${index}]`));
}

function validateFailureSignals(value: unknown): FailureSignal[] {
  const items = requiredArrayField(value, "failure_signals");
  return items.map((item, index) => validateFailureSignal(item, `failure_signals[${index}]`));
}

function validateExpectationTrigger(value: unknown, path: string): ExpectationTrigger {
  const item = objectItem(value, path);
  const kind = requiredKind(item, path, ["click", "navigation", "marker_seen", "manual_session_start"]);

  if (kind === "click") {
    assertAllowedKeys(item, path, ["kind", "target"]);
    const target = validateClickTarget(item.target, `${path}.target`);
    return { kind, ...(target ? { target } : {}) };
  }

  if (kind === "navigation") {
    assertAllowedKeys(item, path, ["kind", "url_contains"]);
    return { kind, url_contains: optionalStringField(item, "url_contains") };
  }

  if (kind === "marker_seen") {
    assertAllowedKeys(item, path, ["kind", "name", "feature"]);
    return {
      kind,
      name: requiredStringField(item, "name", path),
      feature: optionalStringField(item, "feature")
    };
  }

  assertAllowedKeys(item, path, ["kind"]);
  return { kind: "manual_session_start" };
}

function validateExpectedSignal(value: unknown, path: string): ExpectedSignal {
  const item = objectItem(value, path);
  const kind = requiredKind(item, path, [
    "marker_seen",
    "marker_sequence",
    "visible_text",
    "url_contains",
    "network_success",
    "element_present",
    "no_frontend_error",
    "no_failed_api_request"
  ]);

  if (kind === "marker_seen") {
    assertAllowedKeys(item, path, ["kind", "name", "feature", "within_ms", "required"]);
    return {
      kind,
      name: requiredStringField(item, "name", path),
      feature: optionalStringField(item, "feature"),
      ...optionalSignalTiming(item, path)
    };
  }

  if (kind === "marker_sequence") {
    assertAllowedKeys(item, path, ["kind", "names", "feature", "within_ms", "required"]);
    return {
      kind,
      names: requiredStringArrayField(item.names, `${path}.names`),
      feature: optionalStringField(item, "feature"),
      ...optionalSignalTiming(item, path)
    };
  }

  if (kind === "visible_text") {
    assertAllowedKeys(item, path, ["kind", "text", "within_ms", "required"]);
    return {
      kind,
      text: requiredStringField(item, "text", path),
      ...optionalSignalTiming(item, path)
    };
  }

  if (kind === "url_contains") {
    assertAllowedKeys(item, path, ["kind", "value", "within_ms", "required"]);
    return {
      kind,
      value: requiredStringField(item, "value", path),
      ...optionalSignalTiming(item, path)
    };
  }

  if (kind === "network_success") {
    assertAllowedKeys(item, path, ["kind", "url_includes", "method", "within_ms", "required"]);
    return {
      kind,
      url_includes: optionalStringField(item, "url_includes"),
      method: optionalStringField(item, "method"),
      ...optionalSignalTiming(item, path)
    };
  }

  if (kind === "element_present") {
    assertAllowedKeys(item, path, ["kind", "selector", "test_id", "text", "within_ms", "required"]);
    const selector = optionalStringField(item, "selector");
    const testId = optionalStringField(item, "test_id");
    const text = optionalStringField(item, "text");
    if (!selector && !testId && !text) {
      throw new Error(
        `Invalid expectation ${path}: element_present requires selector, test_id, or text. Example: { "kind": "element_present", "test_id": "invite-success" }.`
      );
    }
    return {
      kind,
      selector,
      test_id: testId,
      text,
      ...optionalSignalTiming(item, path)
    };
  }

  if (kind === "no_frontend_error") {
    assertAllowedKeys(item, path, ["kind", "within_ms", "required"]);
    return { kind, ...optionalSignalTiming(item, path) };
  }

  assertAllowedKeys(item, path, ["kind", "url_includes", "within_ms", "required"]);
  return {
    kind: "no_failed_api_request",
    url_includes: optionalStringField(item, "url_includes"),
    ...optionalSignalTiming(item, path)
  };
}

function validateFailureSignal(value: unknown, path: string): FailureSignal {
  const item = objectItem(value, path);
  const kind = requiredKind(item, path, ["marker_seen", "failed_api_request", "frontend_error", "unexpected_navigation"]);

  if (kind === "marker_seen") {
    assertAllowedKeys(item, path, ["kind", "name", "feature"]);
    return {
      kind,
      name: requiredStringField(item, "name", path),
      feature: optionalStringField(item, "feature")
    };
  }

  if (kind === "failed_api_request") {
    assertAllowedKeys(item, path, ["kind", "url_includes", "status_at_least"]);
    return {
      kind,
      url_includes: optionalStringField(item, "url_includes"),
      status_at_least: optionalNonNegativeNumberField(item, "status_at_least", path)
    };
  }

  if (kind === "frontend_error") {
    assertAllowedKeys(item, path, ["kind"]);
    return { kind };
  }

  assertAllowedKeys(item, path, ["kind", "url_contains"]);
  return {
    kind: "unexpected_navigation",
    url_contains: optionalStringField(item, "url_contains")
  };
}

function validateExpectationScope(value: unknown): ExpectationScope | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid expectation scope: expected an object.");
  }
  const scope = value as Record<string, unknown>;
  assertAllowedKeys(scope, "scope", ["route_contains", "url_contains", "test_id"]);
  return {
    route_contains: optionalStringField(scope, "route_contains"),
    url_contains: optionalStringField(scope, "url_contains"),
    test_id: optionalStringField(scope, "test_id")
  };
}

function validateClickTarget(value: unknown, path: string): ClickTriggerTarget | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid expectation ${path}: expected an object with optional test_id, text, or selector.`);
  }
  const target = value as Record<string, unknown>;
  assertAllowedKeys(target, path, ["test_id", "text", "selector"]);
  const testId = optionalStringField(target, "test_id");
  const text = optionalStringField(target, "text");
  const selector = optionalStringField(target, "selector");
  return {
    ...(testId ? { test_id: testId } : {}),
    ...(text ? { text } : {}),
    ...(selector ? { selector } : {})
  };
}

function objectItem(value: unknown, path: string): Record<string, unknown> {
  if (typeof value === "string") {
    throw new Error(
      `Invalid expectation ${path}: expected a structured object with a kind field, got string. Do not pass bare marker names; use objects like { "kind": "marker_seen", "name": "invite.submit.started" }.`
    );
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(
      `Invalid expectation ${path}: expected a structured object with a kind field. Example: { "kind": "marker_seen", "name": "invite.submit.started" }.`
    );
  }
  return value as Record<string, unknown>;
}

function requiredKind<TKind extends string>(item: Record<string, unknown>, path: string, allowed: TKind[]): TKind {
  const kind = item.kind;
  if (typeof kind !== "string" || kind.trim() === "") {
    throw new Error(`Invalid expectation ${path}: missing required string field "kind".`);
  }
  if (!allowed.includes(kind as TKind)) {
    throw new Error(`Invalid expectation ${path}.kind: unknown kind "${kind}". Allowed kinds: ${allowed.join(", ")}.`);
  }
  return kind as TKind;
}

function requiredStringField(item: Record<string, unknown>, key: string, path = "input"): string {
  const value = item[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Invalid expectation ${path}: missing required string field "${key}".`);
  }
  return value.trim();
}

function optionalStringField(item: Record<string, unknown>, key: string): string | undefined {
  const value = item[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Invalid expectation input: field "${key}" must be a non-empty string when provided.`);
  }
  return value.trim();
}

function optionalNonNegativeNumberField(item: Record<string, unknown>, key: string, path: string): number | undefined {
  const value = item[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid expectation ${path}: field "${key}" must be a non-negative number when provided.`);
  }
  return value;
}

function optionalBooleanField(item: Record<string, unknown>, key: string, path: string): boolean | undefined {
  const value = item[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new Error(`Invalid expectation ${path}: field "${key}" must be a boolean when provided.`);
  }
  return value;
}

function requiredArrayField(value: unknown, key: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`Invalid expectation input: "${key}" must be an array of structured objects.`);
  }
  return value;
}

function requiredStringArrayField(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`Invalid expectation ${path}: expected a non-empty array of marker names.`);
  }
  return value.map((item, index) => {
    if (typeof item !== "string" || item.trim() === "") {
      throw new Error(`Invalid expectation ${path}[${index}]: expected a non-empty marker name string.`);
    }
    return item.trim();
  });
}

function optionalSignalTiming(item: Record<string, unknown>, path: string): { within_ms?: number; required?: boolean } {
  return {
    within_ms: optionalNonNegativeNumberField(item, "within_ms", path),
    required: optionalBooleanField(item, "required", path)
  };
}

function validateExpectationSource(value: unknown): FeatureExpectation["source"] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === "agent_declared" || value === "user_declared" || value === "inferred") {
    return value;
  }
  throw new Error("Invalid expectation input: source must be agent_declared, user_declared, or inferred.");
}

function validateExpectationStatus(value: unknown): FeatureExpectation["status"] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === "active" || value === "satisfied" || value === "violated" || value === "dismissed") {
    return value;
  }
  throw new Error("Invalid expectation input: status must be active, satisfied, violated, or dismissed.");
}

function assertAllowedKeys(item: Record<string, unknown>, path: string, allowed: string[]): void {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(item).filter((key) => !allowedSet.has(key));
  if (unknown.length > 0) {
    throw new Error(`Invalid expectation ${path}: unknown field "${unknown[0]}". Allowed fields: ${allowed.join(", ")}.`);
  }
}

function normalizeTimeoutMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 3000;
  }
  return Math.max(250, Math.min(Math.trunc(value), 15000));
}

function emitExpectationTiming(
  input: Pick<CreateExpectationInput, "feature_name" | "session_id" | "project_id">,
  timings: { validationMs: number; sessionLookupMs: number; persistMs: number }
): void {
  if (!isExpectationTimingEnabled()) {
    return;
  }

  const totalMs = timings.validationMs + timings.sessionLookupMs + timings.persistMs;
  console.error(
    `[clawflow:timing] createExpectation feature=${JSON.stringify(input.feature_name)} session_id=${JSON.stringify(
      input.session_id ?? null
    )} project_id=${JSON.stringify(input.project_id ?? null)} validation_ms=${timings.validationMs.toFixed(
      2
    )} session_lookup_ms=${timings.sessionLookupMs.toFixed(2)} persist_ms=${timings.persistMs.toFixed(
      2
    )} total_ms=${totalMs.toFixed(2)}`
  );
}

function isExpectationTimingEnabled(): boolean {
  return process.env.CLAWFLOW_DEBUG_EXPECTATION_TIMING === "1";
}
