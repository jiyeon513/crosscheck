// npm run check -- --list | <feature> ... [--live] [--verbose] | --all
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type Feature = { description: string; scenario?: string; suite?: string };
const features = new Map<string, Feature>();
const dir = "tests/scenarios/checks";
for (const file of readdirSync(dir).sort().filter(f => f.endsWith(".json"))) {
  const scenario = join(dir, file);
  const { name } = JSON.parse(readFileSync(scenario, "utf8"));
  features.set(file.slice(0, -5), { description: name, scenario });
}
features.set("history", { description: "Private chat export, decision log and recovery after restart", suite: "tests/rooms-api.test.ts" });
features.set("table", { description: "Agents’ Table, compromise and privacy checks", suite: "tests/agents-table.test.ts" });
features.set("typing", { description: "Team typing indicators, simultaneous writers and private chat isolation", suite: "tests/typing.test.ts" });
features.set("drafts", { description: "One private English draft for a Korean idea, edited and shared once", suite: "tests/draft-sharing.test.ts" });
features.set("dates", { description: "Chat timestamps and local calendar day boundaries", suite: "tests/chat-timeline.test.ts" });

function main(args: string[]): number {
  if (!args.length || (args.length === 1 && ["--list", "--help"].includes(args[0]))) {
    console.log("npm run check -- <feature> ... [--live] [--verbose]   |   --all");
    for (const [id, f] of features) console.log(`  ${id.padEnd(13)} ${f.description} [${f.scenario ? "mock / live" : "offline"}]`);
    return 0;
  }
  const flags = new Set(["--all", "--live", "--verbose"]);
  for (const arg of args) if (!features.has(arg) && !flags.has(arg)) throw new Error(`Unknown feature or option "${arg}". Use --list.`);
  const named = args.filter(arg => features.has(arg));
  if (args.includes("--all") && named.length) throw new Error("Choose feature names or --all.");
  const selected = args.includes("--all") ? [...features.keys()] : [...new Set(named)];
  if (!selected.length) throw new Error("Choose at least one feature. Use --list.");
  const live = args.includes("--live");
  if (live && selected.some(id => !features.get(id)!.scenario)) throw new Error("--live requires scenario features. Use --list for their names.");
  let passed = 0;
  for (const id of selected) {
    const f = features.get(id)!;
    const command = f.scenario
      ? ["tests/simulate.ts", "--verify", live ? "--live" : "--mock", ...(args.includes("--verbose") ? ["--verbose"] : []), f.scenario]
      : ["--test", f.suite!];
    console.log(`\n[${id}] ${live ? "LIVE · OpenRouter" : "OFFLINE · fixture models"}`);
    const result = spawnSync(process.execPath, ["--import", "tsx", ...command], { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status === 0) passed++;
    else console.error(`FAIL  ${id}`);
  }
  console.log(`\n${passed}/${selected.length} features passed.`);
  return passed === selected.length ? 0 : 1;
}

try { process.exitCode = main(process.argv.slice(2)); }
catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
