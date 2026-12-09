import { effectiveConditions } from "./precedence.ts";

export type Formula =
  | boolean
  | string
  | { all: Formula[] }
  | { any: Formula[] }
  | { not: Formula };

export interface Rule {
  id: string;
  effect: "allow" | "confirm" | "deny";
  when: Formula;
  overrides?: string[];
}

export interface Policy {
  fixed: Record<string, boolean>;
  facts: string[];
  rules: Rule[];
  human_actor_fact?: string;
}

type Observation = Record<string, boolean | null>;
export const completeVerdicts = ["allow", "ask", "deny"] as const;
type Outcome = typeof completeVerdicts[number];
type Verdict = Outcome | "ask_missing_evidence";

export interface Witness {
  verdict: Outcome;
  facts: Record<string, boolean>;
  matching_rules: string[];
  decisive_rules: string[];
}

export interface Explanation {
  /** All fixed facts plus the query's varying facts, with omissions represented as null. */
  input_facts: Observation;
  verdict: Verdict;
  reason: string;
  /** Union of decisive rules over the compatible complete assignments. */
  rules: string[];
  compatible_completions: number;
  witnesses: Witness[];
  /** Inclusion-minimal observed varying facts that establish this settled verdict. */
  supporting_facts: Record<string, boolean> | null;
  /** Additional evidence sufficient to establish allow for every remaining completion. */
  sufficient_for_allow: Record<string, boolean> | null;
}

export function object(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) {
    throw new Error(`${path} must be a plain JSON object`);
  }
  return value as Record<string, unknown>;
}

export function fields(
  value: unknown,
  required: string[],
  path: string,
  optional: string[] = [],
) {
  const record = object(value, path);
  for (const key of Object.keys(record)) {
    if (!required.includes(key) && !optional.includes(key)) {
      throw new Error(`${path}: unknown field ${key}`);
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(record, key)) {
      throw new Error(`${path}: missing field ${key}`);
    }
  }
  return record;
}

export function name(raw: unknown, path: string): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error(`${path} must be a non-empty string`);
  }
  return raw;
}

export function formula(
  raw: unknown,
  names: Set<string>,
  path: string,
): Formula {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    if (!names.has(raw)) throw new Error(`${path}: unknown fact ${raw}`);
    return raw;
  }
  const entry = object(raw, path);
  const keys = Object.keys(entry);
  if (keys.length !== 1) {
    throw new Error(`${path} requires exactly one operator`);
  }
  const key = keys[0];
  if (key === "not") return { not: formula(entry.not, names, path + ".not") };
  if (key !== "all" && key !== "any") {
    throw new Error(`${path}: unknown operator ${key}`);
  }
  const args = entry[key];
  if (!Array.isArray(args)) throw new Error(`${path}.${key} must be an array`);
  const terms = args.map((arg, i) =>
    formula(arg, names, `${path}.${key}[${i}]`)
  );
  return key === "all" ? { all: terms } : { any: terms };
}

function parseRule(raw: unknown, names: Set<string>, path: string): Rule {
  const entry = fields(raw, ["id", "effect", "when"], path, ["overrides"]);
  const id = name(entry.id, path + ".id");
  if (
    entry.effect !== "allow" && entry.effect !== "confirm" &&
    entry.effect !== "deny"
  ) {
    throw new Error(`${path}.effect must be allow, confirm, or deny`);
  }
  if ("overrides" in entry && !Array.isArray(entry.overrides)) {
    throw new Error(`${path}.overrides must be an array of rule IDs`);
  }
  return {
    id,
    effect: entry.effect,
    when: formula(entry.when, names, path + ".when"),
    ...(Array.isArray(entry.overrides)
      ? {
        overrides: entry.overrides.map((target) =>
          name(target, path + ".overrides")
        ),
      }
      : {}),
  };
}

export function parsePolicy(raw: unknown): Policy {
  const data = fields(raw, ["fixed", "facts", "rules"], "policy", [
    "human_actor_fact",
  ]);
  const fixedEntries = Object.entries(object(data.fixed, "policy.fixed")).map(
    ([key, value]): [string, boolean] => {
      name(key, "fixed fact name");
      if (typeof value !== "boolean") {
        throw new Error(`fixed fact ${key} must be boolean`);
      }
      return [key, value];
    },
  );
  if (!Array.isArray(data.facts)) {
    throw new Error("policy.facts must be an array of varying fact names");
  }
  const names = new Set(fixedEntries.map(([key]) => key));
  const facts = data.facts.map((value) => {
    const key = name(value, "varying fact name");
    if (names.has(key)) throw new Error(`duplicate or fixed fact ${key}`);
    names.add(key);
    return key;
  });
  if (!Array.isArray(data.rules)) {
    throw new Error("policy.rules must be an array");
  }
  const ids = new Set<string>();
  const rules = data.rules.map((value, i) => {
    const rule = parseRule(value, names, `policy.rules[${i}]`);
    if (ids.has(rule.id)) throw new Error(`duplicate rule id ${rule.id}`);
    ids.add(rule.id);
    return rule;
  });
  effectiveConditions(rules);
  const policy: Policy = {
    fixed: Object.fromEntries(fixedEntries),
    facts,
    rules,
  };
  if (Object.hasOwn(data, "human_actor_fact")) {
    const key = name(data.human_actor_fact, "policy.human_actor_fact");
    if (!facts.includes(key)) {
      throw new Error(
        "policy.human_actor_fact must name a varying policy fact",
      );
    }
    policy.human_actor_fact = key;
  }
  return policy;
}

export function holds(
  expression: Formula,
  facts: Record<string, boolean>,
  cache: Map<Formula, boolean> = new Map(),
): boolean {
  if (typeof expression === "boolean") return expression;
  if (typeof expression === "string") return facts[expression];
  const previous = cache.get(expression);
  if (previous !== undefined) return previous;
  let result: boolean;
  if ("all" in expression) {
    result = expression.all.every((term) => holds(term, facts, cache));
  } else if ("any" in expression) {
    result = expression.any.some((term) => holds(term, facts, cache));
  } else {
    result = !holds(expression.not, facts, cache);
  }
  cache.set(expression, result);
  return result;
}

function evaluateWorld(
  policy: Policy,
  facts: Record<string, boolean>,
  guards: Map<string, Formula>,
): Witness {
  const cache = new Map<Formula, boolean>();
  const matching = policy.rules.filter((rule) =>
    holds(rule.when, facts, cache)
  );
  const active = matching.filter((rule) => {
    const guard = guards.get(rule.id)!;
    return guard === rule.when || holds(guard, facts, cache);
  });
  const effects = new Set(active.map((rule) => rule.effect));
  const highest = effects.has("deny")
    ? "deny"
    : effects.has("confirm")
    ? "confirm"
    : "allow";
  const decisive = active.filter((rule) => rule.effect === highest);
  return {
    verdict: !active.length || highest === "confirm" ? "ask" : highest,
    facts,
    matching_rules: matching.map((rule) => rule.id).sort(),
    decisive_rules: decisive.map((rule) => rule.id).sort(),
  };
}

/** Validate observations and retain only known varying facts. */
export function knownFacts(
  policy: Policy,
  evidence: unknown,
): Record<string, boolean> {
  const varying = new Set(policy.facts);
  const entries: [string, boolean][] = [];
  for (const [key, value] of Object.entries(object(evidence, "query facts"))) {
    if (value !== null && typeof value !== "boolean") {
      throw new Error(`fact ${key} must be true, false, or null`);
    }
    if (Object.hasOwn(policy.fixed, key)) {
      if (value !== null && value !== policy.fixed[key]) {
        throw new Error(`query contradicts fixed fact ${key}`);
      }
    } else if (!varying.has(key)) {
      throw new Error(`unknown query fact ${key}`);
    } else if (value !== null) {
      entries.push([key, value]);
    }
  }
  return Object.fromEntries(entries);
}

export function evaluateComplete(policy: Policy, evidence: unknown): Witness {
  const facts = knownFacts(policy, evidence);
  if (Object.keys(facts).length !== policy.facts.length) {
    throw new Error("a complete assignment requires every varying fact");
  }
  return evaluateWorld(
    policy,
    { ...policy.fixed, ...facts },
    effectiveConditions(policy.rules),
  );
}

export const exhaustiveFactLimit = 8;

function requireExhaustiveSize(policy: Policy) {
  if (policy.facts.length > exhaustiveFactLimit) {
    throw new Error(
      `exhaustive analysis supports at most ${exhaustiveFactLimit} varying facts; use symbolic analysis for larger policies`,
    );
  }
}

function completeWorlds(policy: Policy): Witness[] {
  requireExhaustiveSize(policy);
  const guards = effectiveConditions(policy.rules);
  return Array.from({ length: 2 ** policy.facts.length }, (_, bits) => {
    const facts = Object.fromEntries([
      ...Object.entries(policy.fixed),
      ...policy.facts.map((key, i) => [key, Boolean(bits & (1 << i))]),
    ]);
    return evaluateWorld(policy, facts, guards);
  });
}

interface PartialAssignment {
  known: number;
  values: number;
}

function match(bits: number, partial: PartialAssignment): boolean {
  return (bits & partial.known) === partial.values;
}

function compatible(worlds: Witness[], partial: PartialAssignment): number[] {
  const indices = [];
  for (let bits = 0; bits < worlds.length; bits++) {
    if (match(bits, partial)) indices.push(bits);
  }
  return indices;
}

function verdict(worlds: Witness[], indices: number[]): Verdict {
  const first = worlds[indices[0]].verdict;
  return indices.every((i) => worlds[i].verdict === first)
    ? first
    : "ask_missing_evidence";
}

function observation(names: string[], partial: PartialAssignment): Observation {
  return Object.fromEntries(names.map((key, i) => {
    const bit = 1 << i;
    return [key, partial.known & bit ? Boolean(partial.values & bit) : null];
  }));
}

/** Drop a fact if the smaller conjunction still excludes every opposing world. */
function minimalEvidence(
  names: string[],
  mask: number,
  values: number,
  opposing: number[],
) {
  for (let i = 0; i < names.length; i++) {
    const smaller = mask & ~(1 << i);
    if (opposing.every((world) => ((world ^ values) & smaller) !== 0)) {
      mask = smaller;
    }
  }
  return Object.fromEntries(
    names.flatMap((key, i) =>
      mask & (1 << i) ? [[key, Boolean(values & (1 << i))]] : []
    ),
  ) as Record<string, boolean>;
}

function explain(
  names: string[],
  worlds: Witness[],
  partial: PartialAssignment,
  indices: number[],
): Explanation {
  const outcome = verdict(worlds, indices);
  const examples = new Map<Outcome, number>();
  for (const i of indices) {
    const result = worlds[i].verdict;
    if (!examples.has(result)) examples.set(result, i);
  }
  const witnesses = completeVerdicts.flatMap((result) => {
    const i = examples.get(result);
    return i === undefined ? [] : [worlds[i]];
  });
  const allow = examples.get("allow");
  const sufficient = allow === undefined ? null : minimalEvidence(
    names,
    (worlds.length - 1) & ~partial.known,
    allow,
    indices.filter((i) => worlds[i].verdict !== "allow"),
  );
  const supporting = outcome === "ask_missing_evidence"
    ? null
    : minimalEvidence(
      names,
      partial.known,
      partial.values,
      worlds.flatMap((world, i) => world.verdict !== outcome ? [i] : []),
    );
  const reasons: Record<Verdict, string> = {
    allow:
      "Every compatible completion has an effective allow rule with no effective confirm or deny rule.",
    ask:
      "Every compatible completion avoids a deny and either has an effective confirm rule or lacks an effective allow rule.",
    deny: "Every compatible completion matches a deny rule.",
    ask_missing_evidence: `Compatible completions produce different verdicts (${
      witnesses.map((w) => w.verdict).join(", ")
    }).`,
  };
  return {
    input_facts: { ...worlds[0].facts, ...observation(names, partial) },
    verdict: outcome,
    reason: reasons[outcome],
    rules: [...new Set(indices.flatMap((i) => worlds[i].decisive_rules))]
      .sort(),
    compatible_completions: indices.length,
    witnesses,
    supporting_facts: supporting,
    sufficient_for_allow: sufficient,
  };
}

export function decide(policy: Policy, facts: Observation): Explanation {
  const partial = { known: 0, values: 0 };
  for (const [key, value] of Object.entries(knownFacts(policy, facts))) {
    const i = policy.facts.indexOf(key);
    partial.known |= 1 << i;
    if (value) partial.values |= 1 << i;
  }
  const worlds = completeWorlds(policy);
  return explain(policy.facts, worlds, partial, compatible(worlds, partial));
}

export function changeRule(policy: Policy, change: unknown) {
  const proposal = fields(change, ["op", "rule"], "change");
  const op = proposal.op;
  if (op !== "add" && op !== "update") {
    throw new Error("change.op must be add or update");
  }
  const names = new Set([...Object.keys(policy.fixed), ...policy.facts]);
  const rule = parseRule(proposal.rule, names, "change.rule");
  const existing = policy.rules.some((r) => r.id === rule.id);
  if (op === "add" && existing) {
    throw new Error(`rule ${rule.id} already exists`);
  }
  if (op === "update" && !existing) {
    throw new Error(`unknown rule to update: ${rule.id}`);
  }
  const rules = op === "add"
    ? [...policy.rules, rule]
    : policy.rules.map((r) => r.id === rule.id ? rule : r);
  effectiveConditions(rules);
  return { op, id: rule.id, candidate: { ...policy, rules } };
}

interface Example {
  facts: Observation;
  before: Explanation;
  after: Explanation;
  /** Shows which complete input changed even if both partial verdicts are the same. */
  distinguishing_completion: { before: Witness; after: Witness };
}

interface Bucket {
  from: Verdict;
  to: Verdict;
  count: number;
  example: Example;
}

export function compare(policy: Policy, change: unknown) {
  const { op, id, candidate } = changeRule(policy, change);
  const before = completeWorlds(policy);
  const after = completeWorlds(candidate);
  const changedReason = before.map((world, i) =>
    world.verdict !== after[i].verdict ||
    JSON.stringify(world.decisive_rules) !==
      JSON.stringify(after[i].decisive_rules)
  );
  const transitions = new Map<string, Bucket>();
  const reasonChanges = new Map<string, Bucket>();
  const assignments = 3 ** policy.facts.length;
  let verdictChanged = 0;
  let reasonOnlyChanged = 0;
  for (let code = 0; code < assignments; code++) {
    const partial = { known: 0, values: 0 };
    let digits = code;
    for (let i = 0; i < policy.facts.length; i++) {
      const digit = digits % 3; // false, true, unknown
      digits = Math.floor(digits / 3);
      if (digit < 2) partial.known |= 1 << i;
      if (digit === 1) partial.values |= 1 << i;
    }
    const indices = compatible(before, partial);
    const distinguishing = indices.find((i) =>
      before[i].verdict !== after[i].verdict
    ) ??
      indices.find((i) => changedReason[i]);
    if (distinguishing === undefined) continue;
    const from = verdict(before, indices);
    const to = verdict(after, indices);
    const buckets = from === to ? reasonChanges : transitions;
    if (from === to) reasonOnlyChanged++;
    else verdictChanged++;
    const key = from + "/" + to;
    const existing = buckets.get(key);
    if (existing) {
      existing.count++;
      continue;
    }
    buckets.set(key, {
      from,
      to,
      count: 1,
      example: {
        facts: observation(policy.facts, partial),
        before: explain(policy.facts, before, partial, indices),
        after: explain(policy.facts, after, partial, indices),
        distinguishing_completion: {
          before: before[distinguishing],
          after: after[distinguishing],
        },
      },
    });
  }
  return {
    operation: op,
    rule_id: id,
    assignments,
    verdict_changed: verdictChanged,
    reason_only_changed: reasonOnlyChanged,
    unchanged: assignments - verdictChanged - reasonOnlyChanged,
    transitions: [...transitions.values()],
    reason_changes: [...reasonChanges.values()],
  };
}
