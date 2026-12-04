import { knownFacts, type Policy } from "./engine.ts";
import { effectiveConditions } from "./precedence.ts";
import { findWitness } from "./symbolic.ts";

/** Search for opposite effects that can both remain effective on the same input. */
export async function findOverlaps(policy: Policy, evidence: unknown) {
  const facts = knownFacts(policy, evidence);
  const guards = effectiveConditions(policy.rules);
  const allows = policy.rules.filter((rule) => rule.effect === "allow");
  const confirms = policy.rules.filter((rule) => rule.effect === "confirm");
  let disjoint = 0;
  const overlaps = [];
  const inconclusive = [];
  for (const allow of allows) {
    for (const confirm of confirms) {
      const pair = { allow: allow.id, confirm: confirm.id };
      const result = await findWitness(policy, {
        all: [guards.get(allow.id)!, guards.get(confirm.id)!],
      }, facts);
      if (result.status === "sat") {
        overlaps.push({ ...pair, witness: result.witness });
      } else if (result.status === "unknown") {
        inconclusive.push(pair);
      } else {
        disjoint++;
      }
    }
  }
  return {
    pairs: allows.length * confirms.length,
    disjoint,
    overlaps,
    inconclusive,
  };
}
