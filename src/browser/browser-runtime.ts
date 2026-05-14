import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type ConsoleMessage, type Page } from "playwright";
import { makeId } from "../utils/ids.js";
import { nowIso } from "../utils/time.js";
import { IssueDetectionService } from "../detection/issue-detector.js";
import { parseRuntimeMarker } from "../markers/runtime-marker.js";
import { MemoryStore } from "../store/memory-store.js";
import type { Artifact, FlowAction, FlowRunResult, LocatorPlan, RuntimeMarker, Session, StartSessionInput } from "../types.js";

const markerPrefix = "[clawflow:marker]";
const markerConsoleTypes = new Set(["info", "log", "debug"]);

interface ActiveBrowserSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  artifactDir: string;
  markerEvidenceCount: number;
  lastMarkerEvidenceAt: number;
}

export class BrowserRuntimeService {
  private readonly activeSessions = new Map<string, ActiveBrowserSession>();
  private readonly instrumentedPages = new WeakSet<Page>();

  constructor(
    private readonly store: MemoryStore,
    private readonly detector: IssueDetectionService,
    private readonly artifactRoot = path.resolve(process.cwd(), "artifacts")
  ) {}

  async startSession(input: StartSessionInput): Promise<Session> {
    const project = this.store.createProject(input);
    const environment = this.store.createEnvironment(project.id, input.base_url);
    let session = this.store.createSession(project.id, environment.id, input.started_by ?? "agent");
    const artifactDir = path.join(this.artifactRoot, "sessions", session.id);
    await mkdir(artifactDir, { recursive: true });

    try {
      const cdpPort = await findFreePort();
      const browser = await chromium.launch({
        headless: input.headless ?? true,
        args: [
          `--remote-debugging-port=${cdpPort}`,
          "--remote-debugging-address=127.0.0.1"
        ]
      });
      const context = await browser.newContext({
        recordVideo: input.record_video ? { dir: artifactDir } : undefined
      });
      await context.tracing.start({ screenshots: true, snapshots: true, sources: true });

      const page = await context.newPage();
      this.activeSessions.set(session.id, {
        browser,
        context,
        page,
        artifactDir,
        markerEvidenceCount: 0,
        lastMarkerEvidenceAt: 0
      });
      context.on("page", (newPage) => {
        const active = this.activeSessions.get(session.id);
        if (active) {
          active.page = newPage;
        }
        void this.instrumentPage(session.id, newPage);
      });
      await this.instrumentPage(session.id, page);
      await page.goto(input.base_url, { waitUntil: "domcontentloaded" });
      await this.closeUnobservedPages(context, page);
      await this.captureEvidenceCheckpoint(session.id, page, artifactDir, "initial_load");

      session = this.store.updateSession(session.id, {
        status: "running",
        browser_endpoint: `cdp://127.0.0.1:${cdpPort}`,
        browser_cdp_url: `http://127.0.0.1:${cdpPort}`,
        browser_cdp_port: cdpPort
      });
      return session;
    } catch (error) {
      this.activeSessions.delete(session.id);
      this.store.updateSession(session.id, {
        status: "failed",
        ended_at: nowIso()
      });
      throw error;
    }
  }

  async stopSession(sessionId: string): Promise<Session> {
    const active = this.activeSessions.get(sessionId);
    if (!active) {
      return this.store.updateSession(sessionId, { status: "stopped", ended_at: nowIso() });
    }

    const tracePath = path.join(active.artifactDir, "trace.zip");
    await this.captureEvidenceCheckpoint(sessionId, active.page, active.artifactDir, "session_stop");
    await active.context.tracing.stop({ path: tracePath });
    await this.addFileArtifact({
      owner_type: "session",
      owner_id: sessionId,
      artifact_type: "trace",
      storage_url: tracePath
    });

    await active.context.close();
    await active.browser.close();
    this.activeSessions.delete(sessionId);
    this.detector.evaluateSession(sessionId);

    return this.store.updateSession(sessionId, { status: "stopped", ended_at: nowIso() });
  }

  getActivePage(sessionId: string): Page | undefined {
    return this.activeSessions.get(sessionId)?.page;
  }

  private async closeUnobservedPages(context: BrowserContext, observedPage: Page): Promise<void> {
    const pages = context.pages().filter((page) => page !== observedPage);
    await Promise.all(pages.map(async (page) => {
      if (!page.isClosed()) {
        await page.close();
      }
    }));
  }

  async runFlowActions(sessionId: string, actions: FlowAction[]): Promise<FlowRunResult> {
    const active = this.activeSessions.get(sessionId);
    if (!active) {
      throw new Error(`Session ${sessionId} is not running.`);
    }

    for (const action of actions) {
      if (action.action === "navigate") {
        await active.page.goto(action.url, { waitUntil: "domcontentloaded" });
        continue;
      }

      if (action.action === "click") {
        await locatorFor(active.page, action.locator).click();
        continue;
      }

      if (action.action === "fill") {
        await locatorFor(active.page, action.locator).fill(action.value);
        const event = this.store.addEvent({
          session_id: sessionId,
          type: "input",
          page_id: "page_main",
          frame_id: "frame_root",
          severity: "info",
          payload: {
            ...payloadFromLocator(action.locator),
            value: action.value,
            value_length: action.value.length,
            replay_value_source: "flow_file",
            url: active.page.url()
          }
        });
        this.detector.evaluateSession(sessionId);
        this.scheduleEvidenceCheckpoint(sessionId, active.page, "after_scripted_fill", event.seq);
        continue;
      }

      if (action.load_state) {
        await active.page.waitForLoadState(action.load_state);
      }
      if (action.ms !== undefined) {
        await active.page.waitForTimeout(action.ms);
      }
    }

    return { session_id: sessionId, actions_run: actions.length };
  }

  private async instrumentPage(sessionId: string, page: Page): Promise<void> {
    if (this.instrumentedPages.has(page)) {
      return;
    }
    this.instrumentedPages.add(page);

    page.on("console", (message) => this.captureConsole(sessionId, message));
    page.on("pageerror", (error) => {
      this.store.addEvent({
        session_id: sessionId,
        type: "uncaught_exception",
        page_id: "page_main",
        frame_id: "frame_root",
        severity: "critical",
        payload: {
          message: error.message,
          stack: error.stack
        }
      });
      this.detector.evaluateSession(sessionId);
    });

    page.on("request", (request) => {
      this.store.addEvent({
        session_id: sessionId,
        type: "network_request",
        page_id: "page_main",
        frame_id: "frame_root",
        severity: "info",
        payload: {
          url: request.url(),
          method: request.method(),
          resource_type: request.resourceType()
        }
      });
    });

    page.on("response", (response) => {
      const event = this.store.addEvent({
        session_id: sessionId,
        type: "network_response",
        page_id: "page_main",
        frame_id: "frame_root",
        severity: response.status() >= 400 ? "error" : "info",
        payload: {
          url: response.url(),
          method: response.request().method(),
          status: response.status(),
          resource_type: response.request().resourceType()
        }
      });
      this.detector.evaluateEvent(event, this.store.getEvents(sessionId));
    });

    page.on("requestfailed", (request) => {
      const failure = request.failure();
      const event = this.store.addEvent({
        session_id: sessionId,
        type: "network_failure",
        page_id: "page_main",
        frame_id: "frame_root",
        severity: "error",
        payload: {
          url: request.url(),
          method: request.method(),
          resource_type: request.resourceType(),
          error_text: failure?.errorText
        }
      });
      this.detector.evaluateEvent(event, this.store.getEvents(sessionId));
    });

    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) {
        this.store.addEvent({
          session_id: sessionId,
          type: "nav",
          page_id: "page_main",
          frame_id: "frame_root",
          severity: "info",
          payload: {
            url: frame.url()
          }
        });
      }
    });

    await page.exposeBinding("__clawflowRecordEvent", (_source, event: unknown) => {
      if (!isBrowserAction(event)) {
        return;
      }

      const stored = this.store.addEvent({
        session_id: sessionId,
        type: event.type,
        page_id: "page_main",
        frame_id: "frame_root",
        severity: "info",
        payload: event.payload
      });
      this.detector.evaluateSession(sessionId);
      this.scheduleEvidenceCheckpoint(sessionId, page, `after_${event.type}`, stored.seq);
    });

    await page.addInitScript({
      content: `
(() => {
  function textFor(element) {
    return (element.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 120);
  }

  function selectorFor(element) {
    const testId = element.getAttribute("data-testid");
    if (testId) {
      return '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
    }
    const id = element.getAttribute("id");
    if (id) {
      return "#" + CSS.escape(id);
    }
    return element.tagName.toLowerCase();
  }

  function payloadFor(element) {
    return {
      tag_name: element.tagName.toLowerCase(),
      role: element.getAttribute("role") || undefined,
      aria_label: element.getAttribute("aria-label") || undefined,
      label: element.getAttribute("aria-labelledby") || undefined,
      test_id: element.getAttribute("data-testid") || undefined,
      text: textFor(element),
      selector: selectorFor(element),
      url: window.location.href
    };
  }

  document.addEventListener("click", (browserEvent) => {
    const target = browserEvent.target instanceof Element ? browserEvent.target : undefined;
    if (!target) {
      return;
    }
    window.__clawflowRecordEvent && window.__clawflowRecordEvent({
      type: "click",
      payload: payloadFor(target)
    });
  }, true);

  document.addEventListener("input", (browserEvent) => {
    const target = browserEvent.target instanceof HTMLInputElement || browserEvent.target instanceof HTMLTextAreaElement
      ? browserEvent.target
      : undefined;
    if (!target) {
      return;
    }
    const inputType = target instanceof HTMLInputElement ? target.type : "textarea";
    window.__clawflowRecordEvent && window.__clawflowRecordEvent({
      type: "input",
      payload: {
        ...payloadFor(target),
        value_length: target.value.length,
        input_type: inputType
      }
    });
  }, true);
})();`
    });
  }

  private captureConsole(sessionId: string, message: ConsoleMessage): void {
    if (markerConsoleTypes.has(message.type()) && message.text().startsWith(markerPrefix)) {
      const marker = parseRuntimeMarker(message.text());
      if (!marker) {
        return;
      }

      const event = this.store.addEvent({
        session_id: sessionId,
        type: "runtime_marker",
        page_id: "page_main",
        frame_id: "frame_root",
        severity: marker.phase === "failure" ? "error" : "info",
        payload: marker
      });
      this.detector.evaluateEvent(event, this.store.getEvents(sessionId));
      this.scheduleMarkerEvidenceCheckpoint(sessionId, marker, event.seq);
      return;
    }

    if (message.type() !== "error" && message.type() !== "warning") {
      return;
    }

    const event = this.store.addEvent({
      session_id: sessionId,
      type: message.type() === "error" ? "console_error" : "console_warning",
      page_id: "page_main",
      frame_id: "frame_root",
      severity: message.type() === "error" ? "error" : "warning",
      payload: {
        message: message.text(),
        location: message.location()
      }
    });
    this.detector.evaluateEvent(event, this.store.getEvents(sessionId));
  }

  private scheduleEvidenceCheckpoint(sessionId: string, page: Page, label: string, relatedEventSeq?: number): void {
    const active = this.activeSessions.get(sessionId);
    if (!active) {
      return;
    }

    setTimeout(() => {
      void this.captureEvidenceCheckpoint(sessionId, page, active.artifactDir, label, relatedEventSeq);
    }, 350);
  }

  private scheduleMarkerEvidenceCheckpoint(sessionId: string, marker: RuntimeMarker, relatedEventSeq: number): void {
    const active = this.activeSessions.get(sessionId);
    if (!active || marker.data?.capture_evidence !== true) {
      return;
    }

    const now = Date.now();
    if (active.markerEvidenceCount >= 20 || now - active.lastMarkerEvidenceAt < 500) {
      return;
    }

    active.markerEvidenceCount += 1;
    active.lastMarkerEvidenceAt = now;
    this.scheduleEvidenceCheckpoint(
      sessionId,
      active.page,
      `marker_${sanitizeFilePart(marker.name)}`,
      relatedEventSeq
    );
  }

  private async captureEvidenceCheckpoint(
    sessionId: string,
    page: Page,
    artifactDir: string,
    label: string,
    relatedEventSeq?: number
  ): Promise<void> {
    if (page.isClosed()) {
      return;
    }

    const checkpointId = `${String(Date.now())}-${sanitizeFilePart(label)}`;
    const checkpointDir = path.join(artifactDir, "checkpoints");
    await mkdir(checkpointDir, { recursive: true });

    await Promise.allSettled([
      this.captureScreenshotCheckpoint(sessionId, page, checkpointDir, checkpointId, label, relatedEventSeq),
      this.captureDomCheckpoint(sessionId, page, checkpointDir, checkpointId, label, relatedEventSeq),
      this.captureAriaCheckpoint(sessionId, page, checkpointDir, checkpointId, label, relatedEventSeq)
    ]);
  }

  private async captureScreenshotCheckpoint(
    sessionId: string,
    page: Page,
    checkpointDir: string,
    checkpointId: string,
    label: string,
    relatedEventSeq?: number
  ): Promise<void> {
    const filePath = path.join(checkpointDir, `${checkpointId}.png`);
    await page.screenshot({ path: filePath, fullPage: true });
    await this.addCheckpointArtifact({
      sessionId,
      artifactType: "screenshot",
      eventType: "screenshot_ref",
      storageUrl: filePath,
      label,
      relatedEventSeq,
      url: page.url()
    });
  }

  private async captureDomCheckpoint(
    sessionId: string,
    page: Page,
    checkpointDir: string,
    checkpointId: string,
    label: string,
    relatedEventSeq?: number
  ): Promise<void> {
    const filePath = path.join(checkpointDir, `${checkpointId}.html`);
    await writeFile(filePath, await page.content(), "utf8");
    await this.addCheckpointArtifact({
      sessionId,
      artifactType: "dom_snapshot",
      eventType: "dom_snapshot_ref",
      storageUrl: filePath,
      label,
      relatedEventSeq,
      url: page.url()
    });
  }

  private async captureAriaCheckpoint(
    sessionId: string,
    page: Page,
    checkpointDir: string,
    checkpointId: string,
    label: string,
    relatedEventSeq?: number
  ): Promise<void> {
    const filePath = path.join(checkpointDir, `${checkpointId}.aria.yml`);
    const snapshot = await page.locator("body").ariaSnapshot({ mode: "ai", depth: 8, timeout: 1000 });
    await writeFile(filePath, snapshot, "utf8");
    await this.addCheckpointArtifact({
      sessionId,
      artifactType: "aria_snapshot",
      eventType: "aria_snapshot_ref",
      storageUrl: filePath,
      label,
      relatedEventSeq,
      url: page.url()
    });
  }

  private async addCheckpointArtifact(input: {
    sessionId: string;
    artifactType: Artifact["artifact_type"];
    eventType: "screenshot_ref" | "dom_snapshot_ref" | "aria_snapshot_ref";
    storageUrl: string;
    label: string;
    relatedEventSeq?: number;
    url: string;
  }): Promise<Artifact> {
    const artifact = await this.addFileArtifact({
      owner_type: "session",
      owner_id: input.sessionId,
      artifact_type: input.artifactType,
      storage_url: input.storageUrl
    });

    this.store.addEvent({
      session_id: input.sessionId,
      type: input.eventType,
      page_id: "page_main",
      frame_id: "frame_root",
      severity: "info",
      payload: {
        artifact_id: artifact.id,
        artifact_type: artifact.artifact_type,
        checkpoint_label: input.label,
        related_event_seq: input.relatedEventSeq,
        storage_url: artifact.storage_url,
        sha256: artifact.sha256,
        size_bytes: artifact.size_bytes,
        url: input.url
      }
    });

    return artifact;
  }

  private async addFileArtifact(input: Omit<Artifact, "id" | "created_at" | "sha256" | "size_bytes">): Promise<Artifact> {
    const fileStats = await stat(input.storage_url);
    const hash = createHash("sha256").update(await readFile(input.storage_url)).digest("hex");
    return this.store.addArtifact({
      ...input,
      id: makeId("art"),
      sha256: hash,
      size_bytes: fileStats.size,
      created_at: nowIso()
    });
  }
}

function locatorFor(page: Page, locator: LocatorPlan) {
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

function payloadFromLocator(locator: LocatorPlan): Record<string, unknown> {
  if (locator.kind === "testId") {
    return { test_id: locator.testId, selector: `[data-testid="${locator.testId.replace(/"/g, '\\"')}"]` };
  }
  if (locator.kind === "role") {
    return { role: locator.role, aria_label: locator.name };
  }
  if (locator.kind === "label") {
    return { label: locator.text };
  }
  if (locator.kind === "text") {
    return { text: locator.text };
  }
  return { selector: locator.selector };
}

function isBrowserAction(value: unknown): value is { type: "click" | "input"; payload: Record<string, unknown> } {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as { type?: unknown; payload?: unknown };
  return (candidate.type === "click" || candidate.type === "input") && typeof candidate.payload === "object";
}

function sanitizeFilePart(value: string): string {
  return value.replace(/[^a-z0-9_-]+/gi, "_").slice(0, 48) || "checkpoint";
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : undefined;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        if (!port) {
          reject(new Error("Could not allocate a local CDP port."));
          return;
        }
        resolve(port);
      });
    });
  });
}

declare global {
  interface Window {
    __clawflowRecordEvent?: (event: { type: "click" | "input"; payload: Record<string, unknown> }) => void;
  }
}
