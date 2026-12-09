import {
  changeRule,
  completeVerdicts,
  evaluateComplete,
  type Formula,
  holds,
  knownFacts,
  type Policy,
  type Rule,
  type Witness,
} from "./engine.ts";
import { effectiveConditions } from "./precedence.ts";

export type Search<T> =
  | { status: "sat"; witness: T }
  | { status: "unsat" }
  | { status: "unknown" };

function join(operator: "and" | "or", terms: string[]): string {
  if (!terms.length) return operator === "and" ? "true" : "false";
  if (terms.length === 1) return terms[0];
  return `(${operator} ${terms.join(" ")})`;
}

// All symbols are generated locally. Neither rule IDs nor fact names are SMT text.
class Encoding {
  readonly lines = [
    "(set-logic QF_UF)",
    "(set-option :timeout 10000)",
    "(set-option :produce-models true)",
  ];
  readonly symbols = new Map<string, string>();
  readonly shared = new Map<Formula, string>();
  private next = 0;

  constructor(readonly policy: Policy) {
    for (const [name, value] of Object.entries(policy.fixed)) {
      this.symbols.set(name, String(value));
    }
    policy.facts.forEach((name, i) => {
      this.symbols.set(name, `f${i}`);
      this.lines.push(`(declare-const f${i} Bool)`);
    });
  }

  define(expression: string): string {
    const symbol = `b${this.next++}`;
    this.lines.push(`(define-fun ${symbol} () Bool ${expression})`);
    return symbol;
  }

  term(condition: Formula): string {
    if (typeof condition === "boolean") return String(condition);
    if (typeof condition === "string") {
      const symbol = this.symbols.get(condition);
      if (symbol === undefined) throw new Error("unknown symbolic fact");
      return symbol;
    }
    const existing = this.shared.get(condition);
    if (existing !== undefined) return existing;
    let expression: string;
    if ("not" in condition) expression = `(not ${this.term(condition.not)})`;
    else if ("all" in condition) {
      expression = join("and", condition.all.map((c) => this.term(c)));
    } else {
      expression = join("or", condition.any.map((c) => this.term(c)));
    }
    const symbol = this.define(expression);
    this.shared.set(condition, symbol);
    return symbol;
  }

  outcomes(policy: Policy) {
    const guards = effectiveConditions(policy.rules);
    const matches = new Map(
      policy.rules.map((rule) =>
        [rule.id, this.term(guards.get(rule.id)!)] as const
      ),
    );
    const matchesFor = (effect: Rule["effect"]) =>
      policy.rules.filter((r) => r.effect === effect).map((r) =>
        matches.get(r.id)!
      );
    const deny = this.define(join("or", matchesFor("deny")));
    const noDeny = `(not ${deny})`;
    const noConfirm = this.define(`(not ${join("or", matchesFor("confirm"))})`);
    const allow = this.define(
      join("and", [join("or", matchesFor("allow")), noConfirm, noDeny]),
    );
    const ask = this.define(join("and", [noDeny, `(not ${allow})`]));
    const winningOutcome = { allow, confirm: ask, deny };
    const decisive = new Map(policy.rules.map((rule) => {
      const match = matches.get(rule.id)!;
      return [
        rule.id,
        join("and", [winningOutcome[rule.effect], match]),
      ] as const;
    }));
    return { allow, ask, deny, decisive };
  }
}

async function runZ3(
  script: string,
  facts: string[],
): Promise<Search<Record<string, boolean>>> {
  const child = new Deno.Command("z3", {
    args: ["-in", "-smt2"],
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const input = child.stdin.getWriter();
  const output = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
  const errors = new Response(child.stderr).text();
  const encoder = new TextEncoder();
  let response = "";
  try {
    await input.write(encoder.encode(script + "\n"));
    while (!response.includes("\n")) {
      const part = await output.read();
      if (part.done) throw new Error("Z3 exited without a status");
      response += part.value;
    }
    const lineEnd = response.indexOf("\n");
    const status = response.slice(0, lineEnd).trim();
    response = response.slice(lineEnd + 1);
    if (status === "sat" && facts.length) {
      const symbols = facts.map((_, i) => `f${i}`).join(" ");
      await input.write(encoder.encode(`(get-value (${symbols}))\n`));
    }
    await input.close();
    while (true) {
      const part = await output.read();
      if (part.done) break;
      response += part.value;
    }
    const exit = await child.status;
    if (!exit.success) {
      throw new Error(
        `Z3 failed (${exit.code}): ${
          (await errors).trim() || response.trim() || status
        }`,
      );
    }
    if (status === "unsat" || status === "unknown") return { status };
    if (status !== "sat") throw new Error("unexpected Z3 status");
    return {
      status,
      witness: facts.length ? readModel(response.trim(), facts) : {},
    };
  } finally {
    await input.close().catch(() => {});
    await child.status;
    await errors;
  }
}

function readModel(text: string, facts: string[]): Record<string, boolean> {
  if (!/^\(\s*(?:\(f\d+\s+(?:true|false)\)\s*)+\)$/.test(text)) {
    throw new Error("Z3 returned a malformed Boolean model");
  }
  const values = new Map<number, boolean>();
  for (const pair of text.matchAll(/\(f(\d+)\s+(true|false)\)/g)) {
    const index = Number(pair[1]);
    if (index >= facts.length || values.has(index)) {
      throw new Error("invalid fact in Z3 model");
    }
    values.set(index, pair[2] === "true");
  }
  if (values.size !== facts.length) throw new Error("incomplete Z3 model");
  return Object.fromEntries(facts.map((name, i) => [name, values.get(i)!]));
}

async function search<T>(
  encoding: Encoding,
  condition: string,
  known: Record<string, boolean>,
  check: (facts: Record<string, boolean>) => T,
): Promise<Search<T>> {
  const assertions = Object.entries(known).map(([name, value]) => {
    const symbol = encoding.symbols.get(name)!;
    return `(assert ${value ? symbol : `(not ${symbol})`})`;
  });
  const script = [
    ...encoding.lines,
    ...assertions,
    `(assert ${condition})`,
    "(check-sat)",
  ].join("\n");
  const result = await runZ3(script, encoding.policy.facts);
  if (result.status !== "sat") return result;
  const facts = result.witness;
  if (Object.entries(known).some(([name, value]) => facts[name] !== value)) {
    throw new Error("Z3 witness contradicts the input evidence");
  }
  return { status: "sat", witness: check(facts) };
}

export function findWitness(
  policy: Policy,
  condition: Formula,
  evidence: unknown = {},
): Promise<Search<Witness>> {
  const known = knownFacts(policy, evidence);
  const encoding = new Encoding(policy);
  return search(encoding, encoding.term(condition), known, (facts) => {
    const witness = evaluateComplete(policy, facts);
    if (!holds(condition, witness.facts)) {
      throw new Error("Z3 witness failed concrete condition evaluation");
    }
    return witness;
  });
}

export function verdictFromSearches(
  allow: Search<Witness>["status"],
  ask: Search<Witness>["status"],
  deny: Search<Witness>["status"] = "unsat",
) {
  const statuses = { allow, ask, deny };
  if (Object.values(statuses).includes("unknown")) return "inconclusive";
  const possible = completeVerdicts.filter((result) =>
    statuses[result] === "sat"
  );
  if (!possible.length) {
    throw new Error("no assignment is compatible with valid Boolean evidence");
  }
  return possible.length === 1 ? possible[0] : "ask_missing_evidence";
}

export async function symbolicDecide(
  policy: Policy,
  evidence: unknown,
  includeDecisiveRules = false,
) {
  const known = knownFacts(policy, evidence);
  const encoding = new Encoding(policy);
  const terms = encoding.outcomes(policy);
  const outcome = (verdict: Witness["verdict"]) =>
    search(
      encoding,
      terms[verdict],
      known,
      (facts) => {
        const witness = evaluateComplete(policy, facts);
        if (witness.verdict !== verdict) {
          throw new Error("Z3 witness failed concrete verdict evaluation");
        }
        return witness;
      },
    );
  const [allow, ask, deny] = await Promise.all(completeVerdicts.map(outcome));
  const verdict = verdictFromSearches(allow.status, ask.status, deny.status);
  const results = { allow, ask, deny };
  const result = { verdict, ...results } as const;
  if (
    !includeDecisiveRules || verdict === "inconclusive" ||
    verdict === "ask_missing_evidence"
  ) return result;

  const settled = results[verdict];
  if (settled.status !== "sat") {
    throw new Error("Missing settled verdict witness");
  }
  const rules = new Set(settled.witness.decisive_rules);
  let complete = true;
  if (Object.keys(known).length < policy.facts.length) {
    const effect = verdict === "ask" ? "confirm" : verdict;
    // One example cannot establish the union. Each additional witness covers
    // at least one previously unseen decisive rule. An UNSAT search closes it.
    let unseen = policy.rules.filter((rule) => rule.effect === effect)
      .map((rule) => rule.id).filter((id) => !rules.has(id));
    while (unseen.length) {
      const condition = join("or", unseen.map((id) => terms.decisive.get(id)!));
      const found = await search(encoding, condition, known, (facts) => {
        const witness = evaluateComplete(policy, facts);
        if (
          witness.verdict !== verdict ||
          !witness.decisive_rules.some((id) => unseen.includes(id))
        ) {
          throw new Error("Z3 witness failed decisive rule evaluation");
        }
        return witness.decisive_rules;
      });
      if (found.status !== "sat") {
        complete = found.status === "unsat";
        break;
      }
      for (const id of found.witness) rules.add(id);
      unseen = unseen.filter((id) => !rules.has(id));
    }
  }
  return {
    ...result,
    decisive_rules: [...rules].sort(),
    decisive_rules_complete: complete,
  };
}

export async function symbolicDiff(policy: Policy, change: unknown) {
  const { op, id, candidate } = changeRule(policy, change);
  const encoding = new Encoding(policy);
  const old = encoding.outcomes(policy);
  const updated = encoding.outcomes(candidate);
  const ids = new Set([...old.decisive.keys(), ...updated.decisive.keys()]);
  const changedRules = join(
    "or",
    [...ids].map((id) =>
      `(xor ${old.decisive.get(id) ?? "false"} ${
        updated.decisive.get(id) ?? "false"
      })`
    ),
  );
  const changeOfVerdict = join(
    "or",
    completeVerdicts.map((v) => `(xor ${old[v]} ${updated[v]})`),
  );
  const difference = (decision: boolean) => {
    const condition = decision
      ? changeOfVerdict
      : join("and", [`(not ${changeOfVerdict})`, changedRules]);
    return search(encoding, condition, {}, (facts) => {
      const before = evaluateComplete(policy, facts);
      const after = evaluateComplete(candidate, facts);
      const differentVerdict = before.verdict !== after.verdict;
      if (
        differentVerdict !== decision ||
        (!decision &&
          JSON.stringify(before.decisive_rules) ===
            JSON.stringify(after.decisive_rules))
      ) {
        throw new Error("Z3 witness failed concrete difference evaluation");
      }
      return { before, after };
    });
  };
  const [decision_change, reason_only_change] = await Promise.all([
    difference(true),
    difference(false),
  ]);
  return { operation: op, rule_id: id, decision_change, reason_only_change };
}
