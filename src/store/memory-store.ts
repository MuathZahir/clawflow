import { makeId } from "../utils/ids.js";
import { nowIso } from "../utils/time.js";
import type {
  Artifact,
  Environment,
  ExpectationEvaluation,
  FeatureExpectation,
  FixAttempt,
  Issue,
  Project,
  Repro,
  Session,
  SessionEvent,
  StartSessionInput
} from "../types.js";

export interface StoreSnapshot {
  projects: Project[];
  environments: Environment[];
  sessions: Session[];
  events: SessionEvent[];
  issues: Issue[];
  expectations: FeatureExpectation[];
  expectationEvaluations: ExpectationEvaluation[];
  repros: Repro[];
  fixAttempts: FixAttempt[];
  artifacts: Artifact[];
  nextSeqBySession: Array<[string, number]>;
}

export class MemoryStore {
  protected readonly projects = new Map<string, Project>();
  protected readonly environments = new Map<string, Environment>();
  protected readonly sessions = new Map<string, Session>();
  protected readonly eventsBySession = new Map<string, SessionEvent[]>();
  protected readonly issuesBySession = new Map<string, Issue[]>();
  protected readonly expectations = new Map<string, FeatureExpectation>();
  protected readonly expectationEvaluationsBySession = new Map<string, ExpectationEvaluation[]>();
  protected readonly repros = new Map<string, Repro>();
  protected readonly fixAttemptsByIssue = new Map<string, FixAttempt[]>();
  protected readonly artifactsByOwner = new Map<string, Artifact[]>();
  protected readonly nextSeqBySession = new Map<string, number>();

  constructor(snapshot?: StoreSnapshot) {
    if (snapshot) {
      this.hydrate(snapshot);
    }
  }

  createProject(input: StartSessionInput): Project {
    const project: Project = {
      id: makeId("prj"),
      name: input.project_name ?? "Local app",
      repo_url: input.repo_url,
      framework_hint: "unknown",
      created_at: nowIso()
    };
    this.projects.set(project.id, project);
    return project;
  }

  createEnvironment(projectId: string, baseUrl: string): Environment {
    const environment: Environment = {
      id: makeId("env"),
      project_id: projectId,
      kind: baseUrl.includes("localhost") || baseUrl.includes("127.0.0.1") ? "local_tunnel" : "preview_url",
      base_url: baseUrl,
      auth_strategy: "none",
      created_at: nowIso()
    };
    this.environments.set(environment.id, environment);
    return environment;
  }

  createSession(projectId: string, environmentId: string, startedBy: Session["started_by"]): Session {
    const session: Session = {
      id: makeId("ses"),
      project_id: projectId,
      environment_id: environmentId,
      started_by: startedBy,
      status: "starting",
      started_at: nowIso()
    };
    this.sessions.set(session.id, session);
    this.eventsBySession.set(session.id, []);
    this.issuesBySession.set(session.id, []);
    this.nextSeqBySession.set(session.id, 1);
    return session;
  }

  updateSession(sessionId: string, patch: Partial<Session>): Session {
    const current = this.requireSession(sessionId);
    const updated = { ...current, ...patch };
    this.sessions.set(sessionId, updated);
    return updated;
  }

  addEvent(input: Omit<SessionEvent, "id" | "seq" | "ts"> & { ts?: string }): SessionEvent {
    this.requireSession(input.session_id);
    const seq = this.nextSeqBySession.get(input.session_id) ?? 1;
    this.nextSeqBySession.set(input.session_id, seq + 1);

    const event: SessionEvent = {
      ...input,
      id: makeId("evt"),
      seq,
      ts: input.ts ?? nowIso()
    };

    this.eventsBySession.get(input.session_id)?.push(event);
    return event;
  }

  addIssue(input: Omit<Issue, "id" | "created_at">): Issue {
    const issues = this.issuesBySession.get(input.session_id);
    if (!issues) {
      throw new Error(`Unknown session ${input.session_id}`);
    }

    const existing = issues.find((issue) => issue.fingerprint === input.fingerprint);
    if (existing) {
      const updated: Issue = {
        ...existing,
        first_event_seq: Math.min(existing.first_event_seq, input.first_event_seq),
        last_event_seq: Math.max(existing.last_event_seq, input.last_event_seq),
        confidence: Math.max(existing.confidence, input.confidence),
        severity: severityRank(input.severity) > severityRank(existing.severity) ? input.severity : existing.severity
      };
      const index = issues.findIndex((issue) => issue.id === existing.id);
      issues[index] = updated;
      return updated;
    }

    const issue: Issue = {
      ...input,
      id: makeId("iss"),
      created_at: nowIso()
    };
    issues.push(issue);
    return issue;
  }

  updateIssue(issueId: string, patch: Partial<Issue>): Issue {
    const issue = this.requireIssue(issueId);
    const updated = { ...issue, ...patch };
    const issues = this.issuesBySession.get(issue.session_id) ?? [];
    const index = issues.findIndex((candidate) => candidate.id === issueId);
    issues[index] = updated;
    return updated;
  }

  addExpectation(input: Omit<FeatureExpectation, "id" | "created_at">): FeatureExpectation {
    const expectation: FeatureExpectation = {
      ...input,
      id: makeId("exp"),
      created_at: nowIso()
    };
    this.expectations.set(expectation.id, expectation);
    return expectation;
  }

  updateExpectation(expectationId: string, patch: Partial<FeatureExpectation>): FeatureExpectation {
    const current = this.requireExpectation(expectationId);
    const updated = { ...current, ...patch };
    this.expectations.set(expectationId, updated);
    return updated;
  }

  getExpectation(expectationId: string): FeatureExpectation | undefined {
    return this.expectations.get(expectationId);
  }

  requireExpectation(expectationId: string): FeatureExpectation {
    const expectation = this.getExpectation(expectationId);
    if (!expectation) {
      throw new Error(`Unknown expectation ${expectationId}`);
    }
    return expectation;
  }

  listExpectations(filter: { projectId?: string; sessionId?: string; status?: FeatureExpectation["status"] } = {}): FeatureExpectation[] {
    return [...this.expectations.values()]
      .filter((expectation) => !filter.projectId || expectation.project_id === filter.projectId)
      .filter((expectation) => !filter.sessionId || expectation.session_id === filter.sessionId)
      .filter((expectation) => !filter.status || expectation.status === filter.status)
      .sort((left, right) => right.created_at.localeCompare(left.created_at));
  }

  attachExpectationToSession(expectationId: string, sessionId: string): FeatureExpectation {
    this.requireSession(sessionId);
    return this.updateExpectation(expectationId, { session_id: sessionId });
  }

  addExpectationEvaluation(input: Omit<ExpectationEvaluation, "id" | "created_at">): ExpectationEvaluation {
    this.requireExpectation(input.expectation_id);
    this.requireSession(input.session_id);

    const evaluation: ExpectationEvaluation = {
      ...input,
      id: makeId("eval"),
      created_at: nowIso()
    };
    const existing = this.expectationEvaluationsBySession.get(evaluation.session_id) ?? [];
    existing.push(evaluation);
    this.expectationEvaluationsBySession.set(evaluation.session_id, existing);
    return evaluation;
  }

  listExpectationEvaluations(filter: { expectationId?: string; sessionId?: string } = {}): ExpectationEvaluation[] {
    return [...this.expectationEvaluationsBySession.values()]
      .flat()
      .filter((evaluation) => !filter.expectationId || evaluation.expectation_id === filter.expectationId)
      .filter((evaluation) => !filter.sessionId || evaluation.session_id === filter.sessionId)
      .sort((left, right) => right.created_at.localeCompare(left.created_at));
  }

  addRepro(repro: Repro): Repro {
    this.repros.set(repro.id, repro);
    this.updateIssue(repro.issue_id, { status: "repro_generated" });
    return repro;
  }

  updateRepro(reproId: string, patch: Partial<Repro>): Repro {
    const current = this.requireRepro(reproId);
    const updated = { ...current, ...patch };
    this.repros.set(reproId, updated);
    return updated;
  }

  addFixAttempt(input: Omit<FixAttempt, "id" | "attempt_no" | "created_at" | "updated_at">): FixAttempt {
    this.requireIssue(input.issue_id);
    const attempts = this.fixAttemptsByIssue.get(input.issue_id) ?? [];
    const now = nowIso();
    const attempt: FixAttempt = {
      ...input,
      id: makeId("fix"),
      attempt_no: attempts.length + 1,
      created_at: now,
      updated_at: now
    };
    attempts.push(attempt);
    this.fixAttemptsByIssue.set(input.issue_id, attempts);
    return attempt;
  }

  updateFixAttempt(attemptId: string, patch: Partial<FixAttempt>): FixAttempt {
    const current = this.requireFixAttempt(attemptId);
    const updated: FixAttempt = { ...current, ...patch, updated_at: nowIso() };
    const attempts = this.fixAttemptsByIssue.get(current.issue_id) ?? [];
    const index = attempts.findIndex((attempt) => attempt.id === attemptId);
    attempts[index] = updated;
    return updated;
  }

  getFixAttempt(attemptId: string): FixAttempt | undefined {
    for (const attempts of this.fixAttemptsByIssue.values()) {
      const attempt = attempts.find((candidate) => candidate.id === attemptId);
      if (attempt) {
        return attempt;
      }
    }
    return undefined;
  }

  requireFixAttempt(attemptId: string): FixAttempt {
    const attempt = this.getFixAttempt(attemptId);
    if (!attempt) {
      throw new Error(`Unknown fix attempt ${attemptId}`);
    }
    return attempt;
  }

  listFixAttempts(issueId: string): FixAttempt[] {
    return [...(this.fixAttemptsByIssue.get(issueId) ?? [])].sort((left, right) => left.attempt_no - right.attempt_no);
  }

  addArtifact(artifact: Artifact): Artifact {
    const key = this.ownerKey(artifact.owner_type, artifact.owner_id);
    const existing = this.artifactsByOwner.get(key) ?? [];
    existing.push(artifact);
    this.artifactsByOwner.set(key, existing);
    return artifact;
  }

  getProject(projectId: string): Project | undefined {
    return this.projects.get(projectId);
  }

  getEnvironment(environmentId: string): Environment | undefined {
    return this.environments.get(environmentId);
  }

  getSession(sessionId: string): Session | undefined {
    return this.sessions.get(sessionId);
  }

  listSessions(): Session[] {
    return [...this.sessions.values()].sort((left, right) => right.started_at.localeCompare(left.started_at));
  }

  requireSession(sessionId: string): Session {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Unknown session ${sessionId}`);
    }
    return session;
  }

  getEvents(sessionId: string): SessionEvent[] {
    return [...(this.eventsBySession.get(sessionId) ?? [])];
  }

  listIssues(sessionId: string): Issue[] {
    return [...(this.issuesBySession.get(sessionId) ?? [])];
  }

  getIssue(issueId: string): Issue | undefined {
    for (const issues of this.issuesBySession.values()) {
      const issue = issues.find((candidate) => candidate.id === issueId);
      if (issue) {
        return issue;
      }
    }
    return undefined;
  }

  requireIssue(issueId: string): Issue {
    const issue = this.getIssue(issueId);
    if (!issue) {
      throw new Error(`Unknown issue ${issueId}`);
    }
    return issue;
  }

  getRepro(reproId: string): Repro | undefined {
    return this.repros.get(reproId);
  }

  getReproForIssue(issueId: string): Repro | undefined {
    return [...this.repros.values()].find((repro) => repro.issue_id === issueId);
  }

  requireRepro(reproId: string): Repro {
    const repro = this.getRepro(reproId);
    if (!repro) {
      throw new Error(`Unknown repro ${reproId}`);
    }
    return repro;
  }

  listArtifacts(ownerType: Artifact["owner_type"], ownerId: string): Artifact[] {
    return [...(this.artifactsByOwner.get(this.ownerKey(ownerType, ownerId)) ?? [])];
  }

  getArtifact(artifactId: string): Artifact | undefined {
    for (const artifacts of this.artifactsByOwner.values()) {
      const artifact = artifacts.find((candidate) => candidate.id === artifactId);
      if (artifact) {
        return artifact;
      }
    }
    return undefined;
  }

  requireArtifact(artifactId: string): Artifact {
    const artifact = this.getArtifact(artifactId);
    if (!artifact) {
      throw new Error(`Unknown artifact ${artifactId}`);
    }
    return artifact;
  }

  snapshot(): StoreSnapshot {
    return {
      projects: [...this.projects.values()],
      environments: [...this.environments.values()],
      sessions: [...this.sessions.values()],
      events: [...this.eventsBySession.values()].flat(),
      issues: [...this.issuesBySession.values()].flat(),
      expectations: [...this.expectations.values()],
      expectationEvaluations: [...this.expectationEvaluationsBySession.values()].flat(),
      repros: [...this.repros.values()],
      fixAttempts: [...this.fixAttemptsByIssue.values()].flat(),
      artifacts: [...this.artifactsByOwner.values()].flat(),
      nextSeqBySession: [...this.nextSeqBySession.entries()]
    };
  }

  protected hydrate(snapshot: StoreSnapshot): void {
    for (const project of snapshot.projects) {
      this.projects.set(project.id, project);
    }

    for (const environment of snapshot.environments) {
      this.environments.set(environment.id, environment);
    }

    for (const session of snapshot.sessions) {
      this.sessions.set(session.id, session);
      this.eventsBySession.set(session.id, []);
      this.issuesBySession.set(session.id, []);
    }

    for (const event of snapshot.events) {
      const events = this.eventsBySession.get(event.session_id) ?? [];
      events.push(event);
      this.eventsBySession.set(event.session_id, events);
    }

    for (const issue of snapshot.issues) {
      const issues = this.issuesBySession.get(issue.session_id) ?? [];
      issues.push(issue);
      this.issuesBySession.set(issue.session_id, issues);
    }

    for (const expectation of snapshot.expectations ?? []) {
      this.expectations.set(expectation.id, expectation);
    }

    for (const evaluation of snapshot.expectationEvaluations ?? []) {
      const evaluations = this.expectationEvaluationsBySession.get(evaluation.session_id) ?? [];
      evaluations.push(evaluation);
      this.expectationEvaluationsBySession.set(evaluation.session_id, evaluations);
    }

    for (const repro of snapshot.repros) {
      this.repros.set(repro.id, repro);
    }

    for (const attempt of snapshot.fixAttempts ?? []) {
      const attempts = this.fixAttemptsByIssue.get(attempt.issue_id) ?? [];
      attempts.push(attempt);
      this.fixAttemptsByIssue.set(attempt.issue_id, attempts);
    }

    for (const artifact of snapshot.artifacts) {
      const key = this.ownerKey(artifact.owner_type, artifact.owner_id);
      const artifacts = this.artifactsByOwner.get(key) ?? [];
      artifacts.push(artifact);
      this.artifactsByOwner.set(key, artifacts);
    }

    for (const [sessionId, nextSeq] of snapshot.nextSeqBySession) {
      this.nextSeqBySession.set(sessionId, nextSeq);
    }

    for (const session of this.sessions.values()) {
      const maxSeq = Math.max(0, ...(this.eventsBySession.get(session.id) ?? []).map((event) => event.seq));
      const currentNext = this.nextSeqBySession.get(session.id);
      if (!currentNext || currentNext <= maxSeq) {
        this.nextSeqBySession.set(session.id, maxSeq + 1);
      }
    }
  }

  private ownerKey(ownerType: Artifact["owner_type"], ownerId: string): string {
    return `${ownerType}:${ownerId}`;
  }
}

function severityRank(severity: Issue["severity"]): number {
  return {
    info: 0,
    warning: 1,
    error: 2,
    critical: 3
  }[severity];
}
