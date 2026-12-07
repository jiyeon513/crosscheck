// Replays a real meeting transcript (data/*.json exported from the app) through moderator.detectDecision,
// one user message at a time, and compares the result with human labels.
// Each message is judged on its own with the chat up to it (no open check), like tests/eval_commitment.ts.
//
//   npx tsx tests/eval_transcript.ts tests/scenarios/ut1/labels.json            # print the table
//   npx tsx tests/eval_transcript.ts tests/scenarios/ut1/labels.json --save before.json
//   npx tsx tests/eval_transcript.ts tests/scenarios/ut1/labels.json --repeat 3  # each message 3 times
//
// Needs OPENROUTER_API_KEY (any value when a proxy adds the key). About $0.001 per call.

import fs from "node:fs";
import { detectDecision } from "../agents/moderator";
import { usageSummary } from "../agents/llm";
import type { ChatLine } from "../agents/protocol";

type Labels = { source: string; default: string; labels: Record<string, { label: string; note?: string }> };
type Msg = { author: string; kind: "user" | "moderator"; text: string };

const argv = process.argv.slice(2);
const labelsFile = argv.find((a) => !a.startsWith("--") && argv[argv.indexOf(a) - 1] !== "--save" && argv[argv.indexOf(a) - 1] !== "--repeat");
if (!labelsFile) throw new Error("usage: eval_transcript.ts <labels.json> [--save out.json] [--repeat n]");
const saveTo = argv.includes("--save") ? argv[argv.indexOf("--save") + 1] : undefined;
const repeat = argv.includes("--repeat") ? Number(argv[argv.indexOf("--repeat") + 1]) : 1;
// --old-rule: a proposal alone may open a check (rules.requireUptake = false). Pair it with PROMPTS_DIR for an older prompt.
const requireUptake = !argv.includes("--old-rule");

const spec = JSON.parse(fs.readFileSync(labelsFile, "utf8")) as Labels;
const data = JSON.parse(fs.readFileSync(spec.source, "utf8"));
const all: Msg[] = data.teamConversation;
const goal: string = data.meeting?.goal ?? "";

async function main() {
  const rows: Record<string, unknown>[] = [];
  const t = { yes: 0, hit: 0, no: 0, falseAlarm: 0, borderline: 0, borderlineYes: 0 };
  // Run the calls in parallel batches, then print in order.
  const jobs = all.map((m, i) => ({ m, i })).filter(({ m }) => m.kind === "user");
  const results = new Map<number, { yes: number; held: number; last?: Awaited<ReturnType<typeof detectDecision>> }>();
  const one = async (i: number) => {
    const group: ChatLine[] = all.slice(0, i + 1).filter((m) => m.kind === "user")
      .map((m) => ({ author: m.author, text: m.text, kind: "user" }));
    let yes = 0, held = 0;
    let last: Awaited<ReturnType<typeof detectDecision>> | undefined;
    for (let r = 0; r < repeat; r++) {
      last = await detectDecision({ goal, group, trigger: "new_message", requireUptake });
      if (last.is_decision) yes++;
      if (last.held_back) held++;
    }
    results.set(i, { yes, held, last });
  };
  for (let b = 0; b < jobs.length; b += 8) await Promise.all(jobs.slice(b, b + 8).map(({ i }) => one(i)));

  for (const { i } of jobs) {
    const n = String(i + 1);
    const human = spec.labels[n]?.label ?? spec.default;
    const { yes, held, last } = results.get(i)!;
    const model = yes * 2 > repeat ? "yes" : "no";
    let mark = "";
    if (human === "yes") { t.yes++; if (model === "yes") { t.hit++; mark = "✓"; } else mark = "✗ missed"; }
    else if (human === "no") { t.no++; if (model === "yes") { t.falseAlarm++; mark = "✗ false alarm"; } else mark = "✓"; }
    else { t.borderline++; if (model === "yes") t.borderlineYes++; mark = "~"; }
    const text = all[i].text.replace(/\s+/g, " ");
    console.log(`#${n.padStart(3)} [${all[i].author.padEnd(9)}] ${text.slice(0, 50).padEnd(50)} human=${human.padEnd(10)} model=${model}${repeat > 1 ? ` (${yes}/${repeat})` : ""}${held ? ` held back ${held}` : ""}  ${mark}`);
    if (model === "yes" && last) console.log(`        decision: ${last.decision}${last.reason ? `   reason: ${last.reason}` : ""}`);
    rows.push({ n: Number(n), author: all[i].author, text: all[i].text, human, model, yes, held, repeat, decision: last?.decision ?? "", reason: last?.reason ?? "" });
  }
  const precisionBase = t.hit + t.falseAlarm;
  console.log("\n================ SUMMARY ================");
  console.log(`  should open (yes): ${t.yes}   caught: ${t.hit}   missed: ${t.yes - t.hit}`);
  console.log(`  should NOT open (no): ${t.no}   false alarms: ${t.falseAlarm}`);
  console.log(`  borderline: ${t.borderline}   model said yes on ${t.borderlineYes}`);
  console.log(`  precision ${precisionBase ? (t.hit / precisionBase).toFixed(2) : "-"}   recall ${t.yes ? (t.hit / t.yes).toFixed(2) : "-"}`);
  console.log(`  rule: ${requireUptake ? "proposal + uptake (1-1)" : "old: a proposal is enough"}   prompts: ${process.env.PROMPTS_DIR || "prompts/"}`);
  console.log(`  ${usageSummary()}`);
  if (saveTo) fs.writeFileSync(saveTo, JSON.stringify({ labels: labelsFile, summary: t, rows }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
