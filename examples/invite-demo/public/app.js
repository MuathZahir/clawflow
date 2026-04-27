function clawflowMarker(feature, name, phase, data = {}) {
  console.info("[clawflow:marker]", JSON.stringify({ feature, name, phase, data }));
}

window.clawflowMarker = clawflowMarker;

const inviteForm = document.querySelector("#invite-form");
const inviteStatus = document.querySelector("#invite-status");
const inviteList = document.querySelector("#invite-list");

const projectForm = document.querySelector("#project-form");
const projectStatus = document.querySelector("#project-status");
const projectList = document.querySelector("#project-list");

const checkoutButton = document.querySelector("#checkout-submit");
const checkoutStatus = document.querySelector("#checkout-status");

const exportButton = document.querySelector("#export-submit");
const exportStatus = document.querySelector("#export-status");
const exportSummary = document.querySelector("#export-summary");

const supportButton = document.querySelector("#support-submit");
const supportStatus = document.querySelector("#support-status");

const routeIndicator = document.querySelector("#route-indicator");
const routeHint = document.querySelector("#route-hint");

hydrateRouteState();

inviteForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  const formData = new FormData(inviteForm);
  const email = String(formData.get("email") || "").trim();
  clawflowMarker("invite_teammates", "invite.submit.started", "start");
  inviteStatus.textContent = "Sending invite...";

  const response = await fetch("/api/invites", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email })
  });

  if (!response.ok) {
    clawflowMarker("invite_teammates", "invite.submit.failed", "failure", { status: response.status });
    inviteStatus.textContent = "Invite failed";
    return;
  }

  const result = await response.json();
  clawflowMarker("invite_teammates", "invite.submit.api_succeeded", "checkpoint", { status: response.status });

  // Intentional bug:
  // The backend succeeds, but the UI never reaches the final visible success state
  // and never renders the newly invited teammate into the list.
  inviteStatus.textContent = `Still working on ${result.email}`;
});

projectForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  const formData = new FormData(projectForm);
  const name = String(formData.get("name") || "").trim();
  projectStatus.textContent = "Creating project...";

  const response = await fetch("/api/projects", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name })
  });

  if (!response.ok) {
    projectStatus.textContent = "Project creation failed";
    return;
  }

  const project = await response.json();
  const item = document.createElement("li");

  // Intentional bug:
  // The API returns the real project title, but the UI binds the wrong property
  // and renders a misleading placeholder label instead.
  item.textContent = project.template_name || "Untitled migration";
  projectList.prepend(item);
  projectStatus.textContent = "Project queued";
});

checkoutButton.addEventListener("click", async () => {
  checkoutStatus.textContent = "Creating checkout session...";

  const response = await fetch("/api/billing/checkout", { method: "POST" });
  if (!response.ok) {
    checkoutStatus.textContent = "Checkout failed";
    return;
  }

  await response.json();
  checkoutStatus.textContent = "Redirecting to hosted checkout...";

  // Intentional bug:
  // The app should navigate to the hosted checkout path returned by the API,
  // but it sends the user to a cancellation route instead.
  window.location.assign("/billing/canceled?demo=1");
});

exportButton.addEventListener("click", async () => {
  exportStatus.textContent = "Queueing export...";
  exportSummary.textContent = "Waiting for export summary...";

  const response = await fetch("/api/exports", { method: "POST" });
  if (!response.ok) {
    exportStatus.textContent = "Export failed";
    return;
  }

  exportStatus.textContent = "Export queued";
  const result = await response.json();

  // Intentional bug:
  // The API succeeds, but the client assumes a nested shape that does not exist
  // and throws a frontend error instead of rendering the summary.
  const rowCount = result.report.summary.rows.toLocaleString();
  exportSummary.textContent = `${rowCount} rows are ready for download.`;
});

supportButton.addEventListener("click", async () => {
  supportStatus.textContent = "Restoring replay...";

  const response = await fetch("/api/support/replay", { method: "POST" });
  if (!response.ok) {
    supportStatus.textContent = "Replay restore failed";
    return;
  }

  supportStatus.textContent = "Replay restored";
});

function hydrateRouteState() {
  routeIndicator.textContent = window.location.pathname;

  if (window.location.pathname === "/billing/canceled") {
    routeHint.textContent = "Wrong destination: the app landed on a cancellation route instead of hosted checkout.";
    checkoutStatus.textContent = "Billing was canceled";
    return;
  }

  if (window.location.pathname === "/checkout/hosted-session") {
    routeHint.textContent = "Expected success destination for the hosted checkout flow.";
    checkoutStatus.textContent = "Hosted checkout opened";
    return;
  }

  routeHint.textContent = "Home dashboard with multiple broken flows.";
}
