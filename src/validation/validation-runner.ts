import { chromium, type Page } from "playwright";
import { MemoryStore } from "../store/memory-store.js";
import type { LocatorPlan, ReproAssertion, ReproStep, ValidationAttempt, ValidationResult } from "../types.js";
import { nowIso } from "../utils/time.js";

export class ValidationRunner {
  constructor(private readonly store: MemoryStore) {}

  async runRepro(reproId: string, baseUrl?: string): Promise<ValidationResult> {
    const repro = this.store.requireRepro(reproId);
    const attempt = await runReproAttempt(repro.steps, repro.assertions, baseUrl);
    return {
      repro_id: repro.id,
      status: attempt.status,
      started_at: attempt.started_at,
      ended_at: attempt.ended_at,
      errors: attempt.errors
    };
  }

  async runReproAttempts(reproId: string, baseUrl: string | undefined, count: number): Promise<ValidationResult> {
    const repro = this.store.requireRepro(reproId);
    return this.runStepAttempts(repro.id, repro.steps, repro.assertions, baseUrl, count);
  }

  async runStepAttempts(
    reproId: string,
    steps: ReproStep[],
    assertions: ReproAssertion[],
    baseUrl: string | undefined,
    count: number
  ): Promise<ValidationResult> {
    const startedAt = nowIso();
    const attempts: ValidationAttempt[] = [];

    for (let index = 0; index < count; index += 1) {
      attempts.push(await runReproAttempt(steps, assertions, baseUrl));
    }

    const failedCount = attempts.filter((attempt) => attempt.status === "failed").length;
    const passedCount = attempts.length - failedCount;
    const majority = Math.max(failedCount, passedCount);
    const flakeScore = attempts.length > 0 ? 1 - majority / attempts.length : 1;
    const errors = attempts.flatMap((attempt, index) =>
      attempt.errors.map((error) => `attempt ${index + 1}: ${error}`)
    );

    return {
      repro_id: reproId,
      status: failedCount >= 2 ? "failed" : "passed",
      started_at: startedAt,
      ended_at: nowIso(),
      errors,
      attempts,
      flake_score: flakeScore
    };
  }
}

async function runReproAttempt(
  steps: ReproStep[],
  assertions: ReproAssertion[],
  baseUrl?: string
): Promise<ValidationAttempt> {
    const startedAt = nowIso();
    const errors: string[] = [];
    const pageErrors: string[] = [];
    const failedResponses: string[] = [];
    const successfulResponses: string[] = [];
    const runtimeMarkers: string[] = [];
    const browser = await chromium.launch({ headless: true });

    try {
      const page = await browser.newPage();
      page.on("pageerror", (error) => pageErrors.push(error.message));
      page.on("console", (message) => {
        const text = message.text();
        if (!text.startsWith("[clawflow:marker]")) {
          return;
        }
        try {
          const marker = JSON.parse(text.slice("[clawflow:marker]".length).trim()) as { name?: unknown };
          if (typeof marker.name === "string") {
            runtimeMarkers.push(marker.name);
          }
        } catch {
          return;
        }
      });
      page.on("response", (response) => {
        for (const assertion of assertions) {
          if (
            assertion.kind === "no_failed_response" &&
            response.url().includes(assertion.urlIncludes) &&
            response.status() >= assertion.statusAtLeast
          ) {
            failedResponses.push(`${response.status()} ${response.url()}`);
          }
          if (
            assertion.kind === "network_success" &&
            response.url().includes(assertion.urlIncludes) &&
            response.status() >= 200 &&
            response.status() < 400
          ) {
            successfulResponses.push(`${response.status()} ${response.url()}`);
          }
        }
      });

      for (const step of steps) {
        await executeStep(page, step, baseUrl);
      }

      await page.waitForTimeout(500);
      for (const assertion of assertions) {
        await evaluateAssertion(page, assertion, pageErrors, failedResponses, successfulResponses, runtimeMarkers);
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    } finally {
      await browser.close();
    }

    return {
      status: errors.length === 0 ? "passed" : "failed",
      started_at: startedAt,
      ended_at: nowIso(),
      errors
    };
}

async function executeStep(page: Page, step: ReproStep, baseUrl?: string): Promise<void> {
  if (step.action === "goto") {
    await page.goto(baseUrl ?? step.url, { waitUntil: "domcontentloaded" });
    return;
  }

  if (step.action === "click") {
    await resolveLocator(page, step.locator).click();
    return;
  }

  await resolveLocator(page, step.locator).fill(step.value);
}

async function evaluateAssertion(
  page: Page,
  assertion: ReproAssertion,
  pageErrors: string[],
  failedResponses: string[],
  successfulResponses: string[],
  runtimeMarkers: string[]
): Promise<void> {
  if (assertion.kind === "no_page_errors" && pageErrors.length > 0) {
    throw new Error(`Expected no page errors, found: ${pageErrors.join("; ")}`);
  }

  if (assertion.kind === "no_failed_response" && failedResponses.length > 0) {
    throw new Error(`Expected no failed responses, found: ${failedResponses.join("; ")}`);
  }

  if (
    assertion.kind === "network_success" &&
    !successfulResponses.some((response) => response.includes(assertion.urlIncludes))
  ) {
    throw new Error(`Expected successful response including ${assertion.urlIncludes}.`);
  }

  if (assertion.kind === "marker_seen" && !runtimeMarkers.includes(assertion.name)) {
    throw new Error(`Expected runtime marker ${assertion.name}. Observed: ${runtimeMarkers.join(", ") || "none"}`);
  }

  if (assertion.kind === "marker_sequence" && !containsMarkerSequence(runtimeMarkers, assertion.names)) {
    throw new Error(`Expected runtime marker sequence ${assertion.names.join(" -> ")}. Observed: ${runtimeMarkers.join(" -> ") || "none"}`);
  }

  if (assertion.kind === "visible_text") {
    await page.getByText(assertion.text).waitFor({ state: "visible", timeout: 3000 });
  }

  if (assertion.kind === "url_contains" && !page.url().includes(assertion.value)) {
    throw new Error(`Expected URL to contain ${assertion.value}, actual URL was ${page.url()}`);
  }
}

function containsMarkerSequence(actual: string[], expected: string[]): boolean {
  let cursor = 0;
  for (const marker of actual) {
    if (marker === expected[cursor]) {
      cursor += 1;
    }
    if (cursor === expected.length) {
      return true;
    }
  }
  return expected.length === 0;
}

function resolveLocator(page: Page, locator: LocatorPlan) {
  if (locator.kind === "role") {
    return page.getByRole(locator.role as never, locator.name ? { name: locator.name } : undefined);
  }
  if (locator.kind === "label") {
    return page.getByLabel(locator.text);
  }
  if (locator.kind === "text") {
    return page.getByText(locator.text);
  }
  if (locator.kind === "testId") {
    return page.getByTestId(locator.testId);
  }
  return page.locator(locator.selector);
}
