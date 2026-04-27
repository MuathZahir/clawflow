import { core } from "../core/flowfix-core.js";

const args = parseArgs(process.argv.slice(2));
const reproId = args["repro-id"];

if (!reproId) {
  console.error("Usage: npm run validation:run -- --repro-id rep_xxx [--base-url http://localhost:3000]");
  process.exit(1);
}

const result = await core.runRepro(reproId, args["base-url"]);
console.log(JSON.stringify(result, null, 2));

function parseArgs(argv: string[]): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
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
    }
  }
  return result;
}
