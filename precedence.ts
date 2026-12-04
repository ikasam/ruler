import type { Formula, Rule } from "./engine.ts";

/** A rule can suppress another rule only while it is itself effective. */
export function effectiveConditions(rules: Rule[]): Map<string, Formula> {
  const incoming = new Map(rules.map(({ id }) => [id, [] as string[]]));
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  for (const rule of rules) {
    const targets = new Set<string>();
    for (const id of rule.overrides ?? []) {
      const winners = incoming.get(id);
      if (!winners) throw new Error(`unknown override target ${id}`);
      if (byId.get(id)!.effect === "deny") {
        throw new Error(`cannot override deny rule ${id}`);
      }
      if (targets.has(id)) {
        throw new Error(`duplicate override ${rule.id} -> ${id}`);
      }
      targets.add(id);
      winners.push(rule.id);
    }
  }
  const guards = new Map<string, Formula>();
  const visiting = new Set<string>();
  function guard(id: string): Formula {
    if (guards.has(id)) return guards.get(id)!;
    if (visiting.has(id)) throw new Error(`override cycle at ${id}`);
    visiting.add(id);
    const winners = incoming.get(id)!.map(guard);
    const when = byId.get(id)!.when;
    const result = winners.length
      ? { all: [when, { not: { any: winners } }] }
      : when;
    guards.set(id, result);
    visiting.delete(id);
    return result;
  }
  for (const rule of rules) guard(rule.id);
  return guards;
}
