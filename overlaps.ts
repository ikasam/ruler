import { knownFacts, type Policy, type Rule } from "./engine.ts";
import { effectiveConditions } from "./precedence.ts";
import { findWitness } from "./symbolic.ts";

/** Include raw matches that explain which rule an absolute prohibition blocks. */
export async function findOverlaps(policy: Policy, evidence: unknown) {
  const facts = knownFacts(policy, evidence);
  const guards = effectiveConditions(policy.rules);
  const groups = {
    allow: policy.rules.filter((r) => r.effect === "allow"),
    confirm: policy.rules.filter((r) => r.effect === "confirm"),
    deny: policy.rules.filter((r) => r.effect === "deny"),
  };
  const kinds = [["allow", "confirm"], ["allow", "deny"], [
    "confirm",
    "deny",
  ]] as const;
  let pairs = 0;
  let disjoint = 0;
  const overlaps = [];
  const inconclusive = [];
  for (const [a, b] of kinds) {
    pairs += groups[a].length * groups[b].length;
    for (const left of groups[a]) {
      for (const right of groups[b]) {
        const pair: Partial<Record<Rule["effect"], string>> = {
          [a]: left.id,
          [b]: right.id,
        };
        const conditions = b === "deny"
          ? [left.when, right.when]
          : [guards.get(left.id)!, guards.get(right.id)!];
        const result = await findWitness(policy, { all: conditions }, facts);
        if (result.status === "sat") {
          overlaps.push({ ...pair, witness: result.witness });
        } else if (result.status === "unknown") {
          inconclusive.push(pair);
        } else {
          disjoint++;
        }
      }
    }
  }
  return {
    pairs,
    disjoint,
    overlaps,
    inconclusive,
  };
}
