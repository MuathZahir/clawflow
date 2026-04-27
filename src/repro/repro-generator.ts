import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { makeId } from "../utils/ids.js";
import { nowIso } from "../utils/time.js";
import { MemoryStore } from "../store/memory-store.js";
import type { ExpectedSignal, Issue, LocatorPlan, Repro, ReproAssertion, ReproStep, SessionEvent } from "../types.js";

export class ReproGenerator {
  constructor(
    private readonly store: MemoryStore,
    private readonly artifactRoot = path.resolve(process.cwd(), "artifacts")
  ) {}

  generate(issueId: string, maxSteps = 20): Repro {
    const issue = this.store.requireIssue(issueId);
    const existing = this.store.getReproForIssue(issueId);
    if (existing) {
      return existing;
    }

    const session = this.store.requireSession(issue.session_id);
    const environment = this.store.getEnvironment(session.environment_id);
    if (!environment) {
      throw new Error(`Unknown environment ${session.environment_id}`);
    }

    const events = this.store
      .getEvents(issue.session_id)
      .filter((event) => event.seq <= issue.last_event_seq)
      .slice(-maxSteps);

    const steps = this.stepsFromEvents(environment.base_url, events);
    const assertions = this.assertionsForIssue(issue);
    const repro: Repro = {
      id: makeId("rep"),
      issue_id: issue.id,
      language: "ts",
      playwright_version: "project",
      script_text: renderPlaywrightTest(issue, steps, assertions),
      assertion_strategy: assertions.map((assertion) => assertion.kind).join(","),
      flake_score: 0,
      steps,
      assertions,
      created_at: nowIso()
    };

    const saved = this.store.addRepro(repro);
    this.writeReproArtifact(saved);
    return saved;
  }

  rewriteRepro(
    reproId: string,
    steps: ReproStep[],
    minimization?: Repro["minimization"]
  ): Repro {
    const current = this.store.requireRepro(reproId);
    const issue = this.store.requireIssue(current.issue_id);
    const updated = this.store.updateRepro(reproId, {
      steps,
      minimization,
      script_text: renderPlaywrightTest(issue, steps, current.assertions)
    });
    this.writeReproArtifact(updated);
    return updated;
  }

  private stepsFromEvents(baseUrl: string, events: SessionEvent[]): ReproStep[] {
    const steps: ReproStep[] = [{ action: "goto", url: baseUrl }];

    for (const event of events) {
      if (event.type === "click") {
        steps.push({ action: "click", locator: locatorFromEvent(event), source_event_seq: event.seq });
      }
      if (event.type === "input") {
        const value = String(event.payload.value ?? "");
        if (value) {
          steps.push({ action: "fill", locator: locatorFromEvent(event), value, source_event_seq: event.seq });
        }
      }
    }

    return dedupeConsecutiveSteps(steps).slice(0, 1 + Math.max(events.length, 1));
  }

  private writeReproArtifact(repro: Repro): void {
    const reproDir = path.join(this.artifactRoot, "repros");
    mkdirSync(reproDir, { recursive: true });
    const filePath = path.join(reproDir, `${repro.id}.spec.ts`);
    writeFileSync(filePath, repro.script_text, "utf8");
    if (this.store.listArtifacts("repro", repro.id).some((artifact) => artifact.artifact_type === "repro_script")) {
      return;
    }
    this.store.addArtifact({
      id: makeId("art"),
      owner_type: "repro",
      owner_id: repro.id,
      artifact_type: "repro_script",
      storage_url: filePath,
      created_at: nowIso()
    });
  }

  private assertionsForIssue(issue: Issue): ReproAssertion[] {
    if (issue.type === "feature_expectation_failed") {
      const evaluation = this.store
        .listExpectationEvaluations({ sessionId: issue.session_id })
        .find((candidate) => candidate.issue_id === issue.id);
      const expectation = evaluation ? this.store.getExpectation(evaluation.expectation_id) : undefined;
      const assertions = expectation?.expected_signals.flatMap(assertionsForExpectedSignal) ?? [];
      return assertions.length > 0 ? dedupeAssertions(assertions) : [{ kind: "no_page_errors" }];
    }

    return assertionsForIssue(issue);
  }
}

function locatorFromEvent(event: SessionEvent): LocatorPlan {
  const testId = stringPayload(event, "test_id");
  if (testId) {
    return { kind: "testId", testId };
  }

  const ariaLabel = stringPayload(event, "aria_label");
  const role = stringPayload(event, "role");
  if (role || ariaLabel) {
    return {
      kind: "role",
      role: role || likelyRole(event),
      name: ariaLabel || stringPayload(event, "text") || undefined
    };
  }

  const text = stringPayload(event, "text");
  if (text) {
    return { kind: "text", text };
  }

  const selector = stringPayload(event, "selector");
  return { kind: "css", selector: selector || stringPayload(event, "tag_name") || "body" };
}

function assertionsForIssue(issue: Issue): ReproAssertion[] {
  if (issue.type === "failed_api_request") {
    const match = issue.actual_outcome.match(/\s(https?:\/\/\S+)\sreturned HTTP\s(\d+)/);
    const url = match?.[1] ?? "";
    const status = Number(match?.[2] ?? 400);
    return [{ kind: "no_failed_response", urlIncludes: pathLike(url), statusAtLeast: status >= 500 ? 500 : 400 }];
  }

  if (issue.type === "uncaught_frontend_error") {
    return [{ kind: "no_page_errors" }];
  }

  return [{ kind: "no_page_errors" }];
}

function assertionsForExpectedSignal(signal: ExpectedSignal): ReproAssertion[] {
  if (signal.kind === "marker_seen") {
    return [{ kind: "marker_seen", name: signal.name }];
  }
  if (signal.kind === "marker_sequence") {
    return [{ kind: "marker_sequence", names: signal.names }];
  }
  if (signal.kind === "visible_text") {
    return [{ kind: "visible_text", text: signal.text }];
  }
  if (signal.kind === "url_contains") {
    return [{ kind: "url_contains", value: signal.value }];
  }
  if (signal.kind === "network_success") {
    return signal.url_includes ? [{ kind: "network_success", urlIncludes: signal.url_includes }] : [];
  }
  if (signal.kind === "no_frontend_error") {
    return [{ kind: "no_page_errors" }];
  }
  if (signal.kind === "no_failed_api_request") {
    return signal.url_includes ? [{ kind: "no_failed_response", urlIncludes: signal.url_includes, statusAtLeast: 400 }] : [];
  }
  return [];
}

function renderPlaywrightTest(issue: Issue, steps: ReproStep[], assertions: ReproAssertion[]): string {
  const lines = [
    `import { test, expect } from "@playwright/test";`,
    "",
    `test(${JSON.stringify(`repro: ${issue.title}`)}, async ({ page }) => {`,
    "  const pageErrors: string[] = [];",
    "  const failedResponses: string[] = [];",
    "  const successfulResponses: string[] = [];",
    "  const runtimeMarkers: string[] = [];",
    "  page.on('pageerror', error => pageErrors.push(error.message));"
  ];

  if (assertions.some((assertion) => assertion.kind === "marker_seen" || assertion.kind === "marker_sequence")) {
    lines.push(
      "  page.on('console', message => {",
      "    const text = message.text();",
      "    if (!text.startsWith('[clawflow:marker]')) return;",
      "    try {",
      "      const marker = JSON.parse(text.slice('[clawflow:marker]'.length).trim());",
      "      if (typeof marker.name === 'string') runtimeMarkers.push(marker.name);",
      "    } catch {}",
      "  });"
    );
  }

  for (const assertion of assertions) {
    if (assertion.kind === "no_failed_response") {
      lines.push(
        `  page.on('response', response => {`,
        `    if (response.url().includes(${JSON.stringify(assertion.urlIncludes)}) && response.status() >= ${assertion.statusAtLeast}) {`,
        "      failedResponses.push(`${response.status()} ${response.url()}`);",
        "    }",
        "  });"
      );
    }
    if (assertion.kind === "network_success") {
      lines.push(
        "  page.on('response', response => {",
        `    if (response.url().includes(${JSON.stringify(assertion.urlIncludes)}) && response.status() >= 200 && response.status() < 400) {`,
        "      successfulResponses.push(`${response.status()} ${response.url()}`);",
        "    }",
        "  });"
      );
    }
  }

  for (const step of steps) {
    lines.push(`  ${renderStep(step)}`);
  }

  lines.push("  await page.waitForTimeout(500);");
  for (const assertion of assertions) {
    lines.push(`  ${renderAssertion(assertion)}`);
  }
  lines.push("});", "");
  return lines.join("\n");
}

function renderStep(step: ReproStep): string {
  if (step.action === "goto") {
    return `await page.goto(process.env.BASE_URL ?? ${JSON.stringify(step.url)});`;
  }
  if (step.action === "click") {
    return `await ${renderLocator(step.locator)}.click();`;
  }
  return `await ${renderLocator(step.locator)}.fill(${JSON.stringify(step.value)});`;
}

function renderAssertion(assertion: ReproAssertion): string {
  if (assertion.kind === "no_page_errors") {
    return "expect(pageErrors).toEqual([]);";
  }
  if (assertion.kind === "no_failed_response") {
    return "expect(failedResponses).toEqual([]);";
  }
  if (assertion.kind === "network_success") {
    return `expect(successfulResponses.some(response => response.includes(${JSON.stringify(assertion.urlIncludes)}))).toBeTruthy();`;
  }
  if (assertion.kind === "marker_seen") {
    return `expect(runtimeMarkers).toContain(${JSON.stringify(assertion.name)});`;
  }
  if (assertion.kind === "marker_sequence") {
    return `expect((() => { const expected = ${JSON.stringify(assertion.names)}; let cursor = 0; for (const marker of runtimeMarkers) { if (marker === expected[cursor]) cursor += 1; } return cursor === expected.length; })()).toBeTruthy();`;
  }
  if (assertion.kind === "visible_text") {
    return `await expect(page.getByText(${JSON.stringify(assertion.text)})).toBeVisible();`;
  }
  return `await expect(page).toHaveURL(new RegExp(${JSON.stringify(assertion.value)}));`;
}

function renderLocator(locator: LocatorPlan): string {
  if (locator.kind === "role") {
    const options = locator.name ? `, { name: ${JSON.stringify(locator.name)} }` : "";
    return `page.getByRole(${JSON.stringify(locator.role)}${options})`;
  }
  if (locator.kind === "label") {
    return `page.getByLabel(${JSON.stringify(locator.text)})`;
  }
  if (locator.kind === "text") {
    return `page.getByText(${JSON.stringify(locator.text)})`;
  }
  if (locator.kind === "testId") {
    return `page.getByTestId(${JSON.stringify(locator.testId)})`;
  }
  return `page.locator(${JSON.stringify(locator.selector)})`;
}

function stringPayload(event: SessionEvent, key: string): string {
  const value = event.payload[key];
  return typeof value === "string" ? value.trim() : "";
}

function likelyRole(event: SessionEvent): string {
  const tagName = stringPayload(event, "tag_name");
  if (tagName === "button") {
    return "button";
  }
  if (tagName === "a") {
    return "link";
  }
  return "button";
}

function pathLike(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function dedupeConsecutiveSteps(steps: ReproStep[]): ReproStep[] {
  const result: ReproStep[] = [];
  for (const step of steps) {
    const previous = result[result.length - 1];
    if (previous && reproStepKey(previous) === reproStepKey(step)) {
      continue;
    }
    result.push(step);
  }
  return result;
}

function reproStepKey(step: ReproStep): string {
  if (step.action === "goto") {
    return JSON.stringify({ action: step.action, url: step.url });
  }
  if (step.action === "fill") {
    return JSON.stringify({ action: step.action, locator: step.locator, value: step.value });
  }
  return JSON.stringify({ action: step.action, locator: step.locator });
}

function dedupeAssertions(assertions: ReproAssertion[]): ReproAssertion[] {
  const seen = new Set<string>();
  return assertions.filter((assertion) => {
    const key = JSON.stringify(assertion);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
