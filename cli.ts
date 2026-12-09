import { choose } from "./choose.ts";
import {
  compare,
  decide,
  knownFacts,
  parsePolicy,
  type Policy,
} from "./engine.ts";
import { findOverlaps } from "./overlaps.ts";
import { lookupBook, parseLookupContext, parseRulebook } from "./rulebook.ts";
import { symbolicDecide, symbolicDiff } from "./symbolic.ts";

const usage = `Read-only rule comparison and evidence replay
  cli.ts diff   POLICY.json CHANGE.json
  cli.ts replay POLICY.json CASES.json
  cli.ts query POLICY.json EVIDENCE.json
  cli.ts diff-symbolic POLICY.json CHANGE.json [EVIDENCE.json]
  cli.ts overlaps POLICY.json EVIDENCE.json
  cli.ts ask RULEBOOK.json "QUESTION" [CONTEXT.json]
  cli.ts choose POLICY.json PLANS.json GOAL_ID
choose requires z3 on PATH and Deno permission --allow-run=z3.
The result is written to standard output as JSON.`;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function facts(raw: unknown): Record<string, boolean | null> {
  if (!object(raw)) throw new Error("Expected an object of observed facts");
  const entries = Object.entries(raw).map(([key, value]) => {
    if (typeof value !== "boolean" && value !== null) {
      throw new Error(`Expected a boolean or null for fact ${key}`);
    }
    return [key, value] as const;
  });
  return Object.fromEntries(entries);
}

export function replay(policy: Policy, input: unknown) {
  if (!Array.isArray(input)) {
    throw new Error("Expected an array of replay cases");
  }
  const ids = new Set<string>();
  return input.map((row: unknown) => {
    if (
      !object(row) || typeof row.id !== "string" || !row.id.trim() ||
      ids.has(row.id)
    ) {
      throw new Error("Each case needs a unique, non-empty id");
    }
    ids.add(row.id);
    if (
      Object.keys(row).some((k) =>
        !["id", "recorded", "corrected", "evidence", "expected"].includes(k)
      )
    ) {
      throw new Error(`Unexpected field in case ${row.id}`);
    }
    if (typeof row.evidence !== "string" || !row.evidence.trim()) {
      throw new Error(`Missing evidence in case ${row.id}`);
    }
    const recorded = facts(row.recorded);
    const corrected = facts(row.corrected);
    const before = decide(policy, recorded);
    const after = decide(policy, { ...recorded, ...corrected });
    const expected = row.expected;
    if (
      expected !== undefined && expected !== "allow" && expected !== "ask" &&
      expected !== "deny"
    ) {
      throw new Error(`Expected allow, ask or deny for case ${row.id}`);
    }
    return {
      id: row.id,
      evidence: row.evidence,
      recorded,
      corrected,
      before,
      after,
      ...(expected === undefined ? {} : {
        expected,
        agrees:
          (after.verdict === "ask_missing_evidence" ? "ask" : after.verdict) ===
            expected,
      }),
    };
  });
}

export function run(args: string[], read = Deno.readTextFileSync) {
  const [command, catalog, input] = args;
  if (args.length !== 3 || !["diff", "replay"].includes(command)) {
    throw new Error(usage);
  }
  const policy = parsePolicy(JSON.parse(read(catalog)));
  const data: unknown = JSON.parse(read(input));
  return command === "diff" ? compare(policy, data) : replay(policy, data);
}

export async function runCommand(args: string[], read = Deno.readTextFileSync) {
  const [command, catalog, input] = args;
  if (command === "choose") {
    if (args.length !== 4) throw new Error(usage);
    return choose(
      parsePolicy(JSON.parse(read(catalog))),
      JSON.parse(read(input)),
      args[3],
    );
  }
  if (command === "ask") {
    if (args.length !== 3 && args.length !== 4) throw new Error(usage);
    const book = parseRulebook(JSON.parse(read(catalog)));
    const context = parseLookupContext(
      args.length === 4 ? JSON.parse(read(args[3])) : {},
    );
    const answer = lookupBook(book, input, context);
    if (context.facts === undefined) return { ...answer, operation: null };
    return {
      ...answer,
      operation: await symbolicDecide(book.policy, context.facts),
    };
  }
  if (!["query", "diff-symbolic", "overlaps"].includes(command)) {
    return run(args, read);
  }
  const scopedDiff = command === "diff-symbolic" && args.length === 4;
  if (args.length !== 3 && !scopedDiff) throw new Error(usage);
  const policy = parsePolicy(JSON.parse(read(catalog)));
  const data: unknown = JSON.parse(read(input));
  if (command === "query") return await symbolicDecide(policy, data);
  if (command === "overlaps") return await findOverlaps(policy, data);
  if (!scopedDiff) return await symbolicDiff(policy, data);
  const observations = knownFacts(policy, JSON.parse(read(args[3])));
  const scoped = {
    ...policy,
    fixed: { ...policy.fixed, ...observations },
    facts: policy.facts.filter((fact) => !Object.hasOwn(observations, fact)),
  };
  return { evidence: observations, ...await symbolicDiff(scoped, data) };
}

if (import.meta.main) {
  if (Deno.args.length === 1 && ["--help", "-h"].includes(Deno.args[0])) {
    console.log(usage);
  } else {
    try {
      console.log(JSON.stringify(await runCommand(Deno.args), null, 2));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      Deno.exitCode = 1;
    }
  }
}
