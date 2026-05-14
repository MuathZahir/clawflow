import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { nowIso } from "../utils/time.js";
import type {
  Artifact,
  ExpectationEvaluation,
  FeatureExpectation,
  FixAttempt,
  Issue,
  Repro,
  Session,
  SessionEvent,
  StartSessionInput
} from "../types.js";
import { MemoryStore, type StoreSnapshot } from "./memory-store.js";

export class FileBackedStore extends MemoryStore {
  constructor(private readonly statePath = path.resolve(process.cwd(), "artifacts", "state.json")) {
    super(readSnapshot(statePath));
    this.markInterruptedSessionsFailed();
    this.persist();
  }

  override createProject(input: StartSessionInput) {
    const project = super.createProject(input);
    this.persist();
    return project;
  }

  override createEnvironment(projectId: string, baseUrl: string) {
    const environment = super.createEnvironment(projectId, baseUrl);
    this.persist();
    return environment;
  }

  override createSession(projectId: string, environmentId: string, startedBy: Session["started_by"]) {
    const session = super.createSession(projectId, environmentId, startedBy);
    this.persist();
    return session;
  }

  override updateSession(sessionId: string, patch: Partial<Session>) {
    const session = super.updateSession(sessionId, patch);
    this.persist();
    return session;
  }

  override addEvent(input: Omit<SessionEvent, "id" | "seq" | "ts"> & { ts?: string }) {
    const event = super.addEvent(input);
    this.persist();
    return event;
  }

  override addIssue(input: Omit<Issue, "id" | "created_at">) {
    const issue = super.addIssue(input);
    this.persist();
    return issue;
  }

  override updateIssue(issueId: string, patch: Partial<Issue>) {
    const issue = super.updateIssue(issueId, patch);
    this.persist();
    return issue;
  }

  override addExpectation(input: Omit<FeatureExpectation, "id" | "created_at">) {
    const expectation = super.addExpectation(input);
    this.persist();
    return expectation;
  }

  override updateExpectation(expectationId: string, patch: Partial<FeatureExpectation>) {
    const expectation = super.updateExpectation(expectationId, patch);
    this.persist();
    return expectation;
  }

  override attachExpectationToSession(expectationId: string, sessionId: string) {
    const expectation = super.attachExpectationToSession(expectationId, sessionId);
    this.persist();
    return expectation;
  }

  override addExpectationEvaluation(input: Omit<ExpectationEvaluation, "id" | "created_at">) {
    const evaluation = super.addExpectationEvaluation(input);
    this.persist();
    return evaluation;
  }

  override addRepro(repro: Repro) {
    const saved = super.addRepro(repro);
    this.persist();
    return saved;
  }

  override updateRepro(reproId: string, patch: Partial<Repro>) {
    const saved = super.updateRepro(reproId, patch);
    this.persist();
    return saved;
  }

  override addFixAttempt(input: Omit<FixAttempt, "id" | "attempt_no" | "created_at" | "updated_at">) {
    const attempt = super.addFixAttempt(input);
    this.persist();
    return attempt;
  }

  override updateFixAttempt(attemptId: string, patch: Partial<FixAttempt>) {
    const attempt = super.updateFixAttempt(attemptId, patch);
    this.persist();
    return attempt;
  }

  override addArtifact(artifact: Artifact) {
    const saved = super.addArtifact(artifact);
    this.persist();
    return saved;
  }

  private markInterruptedSessionsFailed(): void {
    for (const session of this.sessions.values()) {
      if (session.status === "starting" || session.status === "running") {
        this.sessions.set(session.id, {
          ...session,
          status: "failed",
          ended_at: session.ended_at ?? nowIso()
        });
      }
    }
  }

  private persist(): void {
    mkdirSync(path.dirname(this.statePath), { recursive: true });
    const tmpPath = `${this.statePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(this.snapshot(), null, 2), "utf8");
    renameWithRetry(tmpPath, this.statePath);
  }
}

function renameWithRetry(source: string, destination: string): void {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      renameSync(source, destination);
      return;
    } catch (error) {
      lastError = error;
      sleepSync(25 * (attempt + 1));
    }
  }

  try {
    rmSync(source, { force: true });
  } catch {
    // Best effort cleanup; preserve the original rename error.
  }
  throw lastError;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function readSnapshot(statePath: string): StoreSnapshot | undefined {
  if (!existsSync(statePath)) {
    return undefined;
  }

  const parsed = JSON.parse(readFileSync(statePath, "utf8")) as StoreSnapshot;
  return {
    projects: parsed.projects ?? [],
    environments: parsed.environments ?? [],
    sessions: parsed.sessions ?? [],
    events: parsed.events ?? [],
    issues: parsed.issues ?? [],
    expectations: parsed.expectations ?? [],
    expectationEvaluations: parsed.expectationEvaluations ?? [],
    repros: parsed.repros ?? [],
    fixAttempts: parsed.fixAttempts ?? [],
    artifacts: parsed.artifacts ?? [],
    nextSeqBySession: parsed.nextSeqBySession ?? []
  };
}
