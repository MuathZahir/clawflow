import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { core } from "../core/flowfix-core.js";

const args = parseArgs(process.argv.slice(2));
const baseUrl = args["base-url"];

if (typeof baseUrl !== "string") {
  console.error("Usage: npm run session:start -- --base-url http://localhost:3000 [--headed] [--record-video]");
  process.exit(1);
}

const session = await core.startSession({
  base_url: baseUrl,
  headless: !args.headed,
  record_video: Boolean(args["record-video"]),
  started_by: "user"
});

console.log(JSON.stringify({ session }, null, 2));
console.log("Use the managed browser, then press Enter here to stop and inspect issues.");

const readline = createInterface({ input, output });
await readline.question("");
readline.close();

const stopped = await core.stopSession(session.id);
const issues = core.listIssues(session.id);
console.log(JSON.stringify({ session: stopped, issues }, null, 2));

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const result: Record<string, string | boolean> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (!item.startsWith("--")) {
      continue;
    }
    const key = item.slice(2);
    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      result[key] = next;
      index += 1;
    } else {
      result[key] = true;
    }
  }
  return result;
}
