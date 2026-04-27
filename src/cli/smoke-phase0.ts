import { createServer } from "node:http";
import { once } from "node:events";
import { core } from "../core/flowfix-core.js";
import type { Artifact } from "../types.js";

const server = createServer((request, response) => {
  if (request.url === "/api/fail") {
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "intentional smoke failure" }));
    return;
  }

  if (request.url === "/favicon.ico" || request.url === "/static-miss.png") {
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("missing static asset");
    return;
  }

  response.writeHead(200, { "content-type": "text/html" });
  response.end(`<!doctype html>
    <html>
      <head>
        <link rel="icon" href="/favicon.ico" />
      </head>
      <body>
        <img src="/static-miss.png" alt="" />
        <button data-testid="load-broken">Load broken API</button>
        <script>
          document.querySelector('[data-testid="load-broken"]').addEventListener('click', async () => {
            await fetch('/api/fail');
          });
        </script>
      </body>
    </html>`);
});

server.listen(0, "127.0.0.1");
await once(server, "listening");

const address = server.address();
if (!address || typeof address === "string") {
  throw new Error("Could not bind smoke server.");
}

const baseUrl = `http://127.0.0.1:${address.port}`;
const closedPortServer = createServer((_request, response) => {
  response.writeHead(200);
  response.end("unused");
});
closedPortServer.listen(0, "127.0.0.1");
await once(closedPortServer, "listening");
const closedPortAddress = closedPortServer.address();
if (!closedPortAddress || typeof closedPortAddress === "string") {
  throw new Error("Could not bind closed-port smoke server.");
}
closedPortServer.close();
await once(closedPortServer, "close");
const closedBaseUrl = `http://127.0.0.1:${closedPortAddress.port}`;
let sessionId: string | undefined;

try {
  const reachable = await core.checkAppUrl({ base_url: baseUrl, timeout_ms: 1500 });
  if (!reachable.reachable || reachable.status !== 200) {
    throw new Error(`Expected reachable app URL check. Found: ${JSON.stringify(reachable, null, 2)}`);
  }

  const unreachable = await core.checkAppUrl({ base_url: closedBaseUrl, timeout_ms: 500 });
  if (unreachable.reachable) {
    throw new Error(`Expected closed-port URL check to fail. Found: ${JSON.stringify(unreachable, null, 2)}`);
  }

  const session = await core.startSession({ base_url: baseUrl, headless: true, started_by: "system" });
  sessionId = session.id;
  if (!session.browser_cdp_port || session.browser_endpoint !== `cdp://127.0.0.1:${session.browser_cdp_port}`) {
    throw new Error(`Expected managed session to expose a CDP endpoint. Found: ${JSON.stringify(session, null, 2)}`);
  }
  const cdpVersion = await fetch(`${session.browser_cdp_url}/json/version`);
  if (!cdpVersion.ok) {
    throw new Error(`Expected CDP endpoint to answer /json/version. Found HTTP ${cdpVersion.status}`);
  }
  const page = core.browserRuntime.getActivePage(session.id);
  if (!page) {
    throw new Error("Managed page was not available.");
  }

  await page.waitForTimeout(300);
  await page.getByTestId("load-broken").click();
  await page.waitForTimeout(500);
  const stoppedSession = await core.stopSession(session.id);

  const issues = core.listIssues(session.id);
  const failedApiIssue = issues.find((issue) => issue.type === "failed_api_request");
  if (!failedApiIssue) {
    throw new Error(`Expected failed_api_request issue. Found: ${JSON.stringify(issues, null, 2)}`);
  }
  if (issues.some((issue) => issue.type === "failed_api_request" && issue.actual_outcome.includes("/static-miss.png"))) {
    throw new Error(`Expected static image 404 noise to be filtered. Found: ${JSON.stringify(issues, null, 2)}`);
  }
  if (issues.some((issue) => issue.type === "failed_api_request" && issue.actual_outcome.includes("/favicon.ico"))) {
    throw new Error(`Expected favicon 404 noise to be filtered. Found: ${JSON.stringify(issues, null, 2)}`);
  }

  const bundle = core.getIssueBundle(failedApiIssue.id);
  const artifactTypes = new Set(bundle.artifacts.map((artifact) => artifact.artifact_type));
  const expectedArtifactTypes: Artifact["artifact_type"][] = ["trace", "screenshot", "dom_snapshot", "aria_snapshot"];
  for (const expectedType of expectedArtifactTypes) {
    if (!artifactTypes.has(expectedType)) {
      throw new Error(`Expected ${expectedType} artifact in issue bundle. Found: ${JSON.stringify(bundle.artifacts, null, 2)}`);
    }
  }

  const domArtifact = bundle.artifacts.find((artifact) => artifact.artifact_type === "dom_snapshot");
  if (!domArtifact) {
    throw new Error("Expected DOM snapshot artifact.");
  }
  const domContent = await core.readArtifactContent(domArtifact.id);
  if (!domContent.content.includes("Load broken API")) {
    throw new Error(`Expected DOM snapshot content to include page text. Found: ${domContent.content.slice(0, 200)}`);
  }

  const ariaArtifact = bundle.artifacts.find((artifact) => artifact.artifact_type === "aria_snapshot");
  if (!ariaArtifact) {
    throw new Error("Expected aria snapshot artifact.");
  }
  const ariaContent = await core.readArtifactContent(ariaArtifact.id);
  if (!ariaContent.content.includes("Load broken API")) {
    throw new Error(`Expected aria snapshot content to include page text. Found: ${ariaContent.content.slice(0, 200)}`);
  }

  const networkExcerpt = core.getNetworkExcerpt({ issueId: failedApiIssue.id });
  if (!networkExcerpt.some((event) => event.type === "network_response" && Number(event.payload.status) === 500)) {
    throw new Error(`Expected network excerpt to include failed response. Found: ${JSON.stringify(networkExcerpt, null, 2)}`);
  }

  const repro = await core.generateRepro(failedApiIssue.id);
  if (repro.flake_score !== 0) {
    throw new Error(`Expected deterministic repro flake_score 0. Found: ${repro.flake_score}`);
  }

  const validation = await core.runRepro(repro.id, baseUrl);
  if (validation.status !== "failed") {
    throw new Error(
      `Expected repro to fail against the broken app. Result: ${JSON.stringify(
        { events: core.store.getEvents(session.id), repro, validation },
        null,
        2
      )}`
    );
  }

  console.log(JSON.stringify({ session: stoppedSession, issue: core.store.requireIssue(failedApiIssue.id), repro, validation }, null, 2));
} finally {
  if (sessionId) {
    const session = core.store.getSession(sessionId);
    if (session?.status === "running") {
      await core.stopSession(sessionId);
    }
  }
  if (closedPortServer.listening) {
    closedPortServer.close();
  }
  server.close();
}
