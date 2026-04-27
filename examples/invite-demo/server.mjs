import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const publicDir = join(root, "public");
const port = Number(process.env.PORT ?? 3000);

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);

    if (url.pathname === "/api/invites") {
      const body = await readJsonBody(request);
      response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ ok: true, invite_id: "inv_demo_123", email: body.email ?? "teammate@example.com" }));
      return;
    }

    if (url.pathname === "/api/projects") {
      const body = await readJsonBody(request);
      response.writeHead(201, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ ok: true, project_id: "prj_demo_456", title: body.name ?? "Northstar Mobile Launch" }));
      return;
    }

    if (url.pathname === "/api/billing/checkout") {
      response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ ok: true, checkout_url: "/checkout/hosted-session?session=cs_demo_789" }));
      return;
    }

    if (url.pathname === "/api/exports") {
      response.writeHead(202, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ ok: true, job_id: "exp_demo_321", summary: { rows: 1280 } }));
      return;
    }

    if (url.pathname === "/api/support/replay") {
      response.writeHead(500, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ ok: false, error: "Replay snapshot is no longer available" }));
      return;
    }

    const pathname =
      url.pathname === "/" ||
      url.pathname === "/billing/canceled" ||
      url.pathname === "/checkout/hosted-session"
        ? "index.html"
        : url.pathname.replace(/^\/+/, "");
    const filePath = normalize(join(publicDir, pathname));

    if (!filePath.startsWith(publicDir)) {
      response.writeHead(403);
      response.end("Forbidden");
      return;
    }

    const body = await readFile(filePath);
    response.writeHead(200, { "content-type": mimeTypes[extname(filePath)] ?? "application/octet-stream" });
    response.end(body);
  } catch {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Clawflow demo playground running at http://127.0.0.1:${port}`);
});

async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  if (chunks.length === 0) {
    return {};
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return {};
  }
}
