import {
  fields,
  type Formula,
  formula,
  holds,
  knownFacts,
  name,
  object,
  type Policy,
  type Witness,
} from "./engine.ts";
import { findWitness, type Search } from "./symbolic.ts";

interface Operation {
  facts: Record<string, boolean | null>;
  effects: Record<string, Formula>;
}

export interface StateModel {
  initial: Record<string, boolean | null>;
  operations: Map<string, Operation>;
  goals: Map<string, { description: string; when: Formula }>;
}

export function parseStateModel(
  input: Record<string, unknown>,
  policy: Policy,
): StateModel {
  const initial = Object.fromEntries(
    Object.entries(object(input.initial_state, "initial_state")).map(
      ([key, value]) => {
        name(key, "state variable");
        if (value !== null && typeof value !== "boolean") {
          throw new Error(`initial_state.${key} must be true, false or null`);
        }
        return [key, value] as const;
      },
    ),
  );
  const names = new Set(Object.keys(initial));
  const operations = new Map<string, Operation>();
  for (
    const [id, raw] of Object.entries(object(input.operations, "operations"))
  ) {
    name(id, "operation ID");
    const path = `operations.${id}`;
    const operation = fields(raw, ["facts", "effects"], path);
    // The scenario declares policy evidence; state expressions have their own namespace.
    knownFacts(policy, operation.facts);
    const facts = { ...operation.facts as Record<string, boolean | null> };
    const effects = Object.fromEntries(
      Object.entries(object(operation.effects, path + ".effects")).map(
        ([key, value]) => {
          if (!names.has(key)) {
            throw new Error(`${path}.effects: unknown state variable ${key}`);
          }
          return [key, formula(value, names, `${path}.effects.${key}`)];
        },
      ),
    );
    operations.set(id, { facts, effects });
  }
  const goals: StateModel["goals"] = new Map();
  for (const [id, raw] of Object.entries(object(input.goals, "goals"))) {
    name(id, "goal ID");
    const path = `goals.${id}`;
    const goal = fields(raw, ["description", "when"], path);
    goals.set(id, {
      description: name(goal.description, path + ".description"),
      when: formula(goal.when, names, path + ".when"),
    });
  }
  return { initial, operations, goals };
}

// A leaf points into the previous symbolic state. Reuse that formula object
// so repeated operations build a DAG, including when an effect reads itself.
function substitute(
  expr: Formula,
  state: ReadonlyMap<string, Formula>,
): Formula {
  if (typeof expr === "boolean") return expr;
  if (typeof expr === "string") return state.get(expr)!;
  if ("not" in expr) return { not: substitute(expr.not, state) };
  if ("all" in expr) {
    return { all: expr.all.map((term) => substitute(term, state)) };
  }
  return { any: expr.any.map((term) => substitute(term, state)) };
}

export async function deriveOutcome(
  model: StateModel,
  goalId: string,
  actions: readonly string[],
) {
  const goal = model.goals.get(goalId);
  if (!goal) throw new Error(`Unknown goal: ${goalId}`);
  const criterion = goal.when;
  const operations = actions.map((id) => {
    const op = model.operations.get(id);
    if (!op) throw new Error(`Unknown operation: ${id}`);
    return op;
  });
  const entries = Object.entries(model.initial);
  const state = new Map<string, Formula>(
    entries.map(([key, value]) => [key, value ?? key]),
  );
  for (const op of operations) {
    // All right-hand sides read the same pre-step state. Unassigned variables persist.
    const writes = Object.entries(op.effects).map(([key, expr]) =>
      [key, substitute(expr, state)] as const
    );
    for (const [key, value] of writes) state.set(key, value);
  }
  const condition = substitute(criterion, state);
  const initialPolicy: Policy = {
    fixed: Object.fromEntries(
      entries.filter((e): e is [string, boolean] => e[1] !== null),
    ),
    facts: entries.filter(([, value]) => value === null).map(([key]) => key),
    rules: [],
  };
  const [positive, negative] = await Promise.all([
    findWitness(initialPolicy, condition),
    findWitness(initialPolicy, { not: condition }),
  ]);
  function replay(result: Search<Witness>, expected: boolean) {
    if (result.status !== "sat") return result;
    const initial = result.witness.facts;
    let current = initial;
    for (const op of operations) {
      const writes = Object.entries(op.effects).map(([key, expr]) =>
        [key, holds(expr, current)] as const
      );
      current = { ...current, ...Object.fromEntries(writes) };
    }
    if (holds(criterion, current) !== expected) {
      throw new Error("Z3 goal witness failed concrete operation replay");
    }
    return {
      status: "sat" as const,
      witness: { initial_state: initial, final_state: current },
    };
  }
  const checks = {
    satisfied: replay(positive, true),
    unsatisfied: replay(negative, false),
  };
  if (positive.status === "unsat" && negative.status === "unsat") {
    throw new Error("No initial state is compatible with the model");
  }
  const met = positive.status === "sat" && negative.status === "unsat"
    ? true
    : negative.status === "sat" && positive.status === "unsat"
    ? false
    : null;
  const inconclusive = positive.status === "unknown" ||
    negative.status === "unknown";
  const status = inconclusive
    ? "solver_unknown" as const
    : met === null
    ? "different_completions" as const
    : "established" as const;
  let evidence: string;
  if (inconclusive) {
    evidence = "Z3 could not settle goal attainment for the modeled actions.";
  } else if (met === null) {
    evidence =
      "After the modeled actions, some compatible initial states meet the goal and others miss it.";
  } else if (met) {
    evidence =
      "After the modeled actions, every compatible initial state meets the goal.";
  } else {
    evidence =
      "After the modeled actions, every compatible initial state misses the goal.";
  }
  return {
    source: "state_model" as const,
    met,
    status,
    evidence,
    initial_state: model.initial,
    actions,
    condition: criterion,
    checks,
  };
}
