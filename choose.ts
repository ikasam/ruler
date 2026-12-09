import {
  decide,
  evaluateComplete,
  exhaustiveFactLimit,
  fields,
  type Formula,
  knownFacts,
  name,
  object,
  type Policy,
} from "./engine.ts";

interface Outcome {
  met: boolean | null;
  evidence: string | null;
}

type Eligibility = "eligible" | "excluded" | "unknown";
type Status = "recommended" | "tie" | "needs_evidence" | "no_eligible_plan";

function referencedFacts(policy: Policy) {
  const names = new Set<string>();
  function visit(term: Formula) {
    if (typeof term === "string") names.add(term);
    else if (typeof term === "object") {
      if ("not" in term) visit(term.not);
      else ("all" in term ? term.all : term.any).forEach(visit);
    }
  }
  for (const rule of policy.rules) visit(rule.when);
  return names;
}

function assessOperation(
  policy: Policy,
  observed: Record<string, boolean>,
  missing: string[],
) {
  if (!missing.length) {
    const result = evaluateComplete(policy, observed);
    return {
      verdict: result.verdict,
      possible_verdicts: [result.verdict],
      rules: result.decisive_rules,
      basis: "complete_evidence" as const,
    };
  }
  // An unreferenced fact cannot affect any rule, including override conditions.
  const referenced = referencedFacts(policy);
  const varying = missing.filter((key) => referenced.has(key));
  if (varying.length > exhaustiveFactLimit) {
    return {
      verdict: "unknown" as const,
      possible_verdicts: null,
      rules: [],
      basis: "exhaustive_limit" as const,
    };
  }
  const projected = {
    rules: policy.rules,
    fixed: { ...policy.fixed, ...observed },
    facts: varying,
  };
  const result = decide(projected, {});
  if (result.verdict === "ask_missing_evidence") {
    return {
      verdict: "unknown" as const,
      possible_verdicts: result.witnesses.map((world) => world.verdict),
      rules: [],
      basis: "different_completions" as const,
    };
  }
  return {
    verdict: result.verdict,
    possible_verdicts: [result.verdict],
    rules: result.rules,
    basis: "every_completion" as const,
  };
}

function uniqueId(raw: unknown, seen: Set<string>, path: string): string {
  const id = name(raw, path);
  if (seen.has(id)) throw new Error(`${path}: duplicate ID ${id}`);
  seen.add(id);
  return id;
}

function evaluateStep(
  policy: Policy,
  raw: unknown,
  ids: Set<string>,
  path: string,
) {
  const step = fields(raw, ["id", "action", "actor", "facts"], path);
  const id = uniqueId(step.id, ids, path + ".id");
  const action = name(step.action, path + ".action");
  const actor = step.actor;
  if (actor !== "agent" && actor !== "human") {
    throw new Error(`${path}.actor must be agent or human`);
  }
  let observed = knownFacts(policy, step.facts);
  const humanActorFact = policy.human_actor_fact;
  if (humanActorFact !== undefined) {
    const isHuman = actor === "human";
    if (
      Object.hasOwn(observed, humanActorFact) &&
      observed[humanActorFact] !== isHuman
    ) {
      throw new Error(
        `${path}.facts.${humanActorFact} contradicts the step actor`,
      );
    }
    observed = { ...observed, [humanActorFact]: isHuman };
  }
  const missing = policy.facts.filter((key) => !Object.hasOwn(observed, key));
  const assessment = assessOperation(policy, observed, missing);
  const verdict = assessment.verdict;
  const approvals = {
    allow: "not_required",
    ask: "required",
    deny: "prohibited",
    unknown: "unknown",
  } as const;
  let approvalReason = null;
  if (verdict === "ask") {
    if (!assessment.rules.length) approvalReason = "no_effective_permission";
    else if (assessment.basis === "every_completion") {
      approvalReason = "required_in_every_completion";
    } else approvalReason = "confirmation_rule";
  }
  return {
    id,
    action,
    actor,
    verdict,
    possible_verdicts: assessment.possible_verdicts,
    approval: approvals[verdict],
    approval_reason: approvalReason,
    verdict_basis: assessment.basis,
    decisive_rules: assessment.rules,
    missing_facts: missing,
    facts: { ...policy.fixed, ...observed },
  };
}

function evaluatePlan(
  policy: Policy,
  raw: unknown,
  ids: Set<string>,
  goals: Map<string, string>,
  goalId: string,
  path: string,
) {
  const plan = fields(raw, ["id", "outcomes", "steps"], path);
  const id = uniqueId(plan.id, ids, path + ".id");
  let outcome: Outcome = { met: null, evidence: null };
  for (
    const [key, value] of Object.entries(
      object(plan.outcomes, path + ".outcomes"),
    )
  ) {
    if (!goals.has(key)) {
      throw new Error(`${path}.outcomes: unknown goal ${key}`);
    }
    const at = `${path}.outcomes.${key}`;
    const entry = fields(value, ["met", "evidence"], at);
    if (entry.met !== null && typeof entry.met !== "boolean") {
      throw new Error(`${at}.met must be true, false, or null`);
    }
    const evidence = name(entry.evidence, at + ".evidence");
    if (key === goalId) outcome = { met: entry.met, evidence };
  }
  if (!Array.isArray(plan.steps) || !plan.steps.length) {
    throw new Error(`${path}.steps must be a nonempty array`);
  }
  const stepIds = new Set<string>();
  const steps = plan.steps.map((step, i) =>
    evaluateStep(policy, step, stepIds, `${path}.steps[${i}]`)
  );
  const reasons: string[] = [];
  if (outcome.met === false) reasons.push("goal_not_met");
  if (steps.some((step) => step.verdict === "deny")) {
    reasons.push("prohibited_step");
  }
  let eligibility: Eligibility = reasons.length ? "excluded" : "eligible";
  if (outcome.met === null) reasons.push("goal_evidence_missing");
  if (steps.some((step) => step.verdict === "unknown")) {
    reasons.push("policy_evidence_missing");
  }
  if (eligibility === "eligible" && reasons.length) eligibility = "unknown";
  if (eligibility === "eligible") {
    reasons.push("goal_met", "steps_permitted_or_require_approval");
  }
  const manual = steps.filter((step) => step.actor === "human").length;
  // If every executable completion asks, its approval is a lower bound even
  // when other completions would prohibit the step entirely.
  const approvals =
    steps.filter(({ possible_verdicts }) =>
      possible_verdicts?.includes("ask") && !possible_verdicts.includes("allow")
    ).length;
  const minimum = manual + approvals;
  return {
    id,
    outcome,
    eligibility,
    reasons,
    interventions: eligibility === "eligible" ? minimum : null,
    minimum_interventions: minimum,
    steps,
  };
}

/** Compare declared plans for one shared goal. This only assesses their supplied evidence. */
export function choose(policy: Policy, raw: unknown, goalId: string) {
  const input = fields(raw, ["goals", "plans"], "choice");
  const goals = new Map<string, string>();
  for (
    const [key, description] of Object.entries(
      object(input.goals, "choice.goals"),
    )
  ) {
    goals.set(name(key, "goal ID"), name(description, `choice.goals.${key}`));
  }
  const description = goals.get(goalId);
  if (description === undefined) throw new Error(`Unknown goal: ${goalId}`);
  if (!Array.isArray(input.plans)) {
    throw new Error("choice.plans must be an array");
  }
  const ids = new Set<string>();
  const plans = input.plans.map((raw, i) =>
    evaluatePlan(
      policy,
      raw,
      ids,
      goals,
      goalId,
      `choice.plans[${i}]`,
    )
  );
  plans.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const eligible = plans.filter((p) => p.eligibility === "eligible");
  const cheapest = eligible.reduce(
    (min, p) => Math.min(min, p.minimum_interventions),
    Infinity,
  );
  const unresolved = plans.some((p) =>
    p.eligibility === "unknown" && p.minimum_interventions <= cheapest
  );
  let status: Status;
  let reason: string;
  const recommended: string[] = [];
  if (unresolved) {
    status = "needs_evidence";
    reason =
      "Missing evidence could change which plans achieve the goal with the fewest interventions.";
  } else if (!eligible.length) {
    status = "no_eligible_plan";
    reason = "No supplied plan can be recommended for this goal.";
  } else {
    for (const p of eligible) {
      if (p.minimum_interventions === cheapest) recommended.push(p.id);
    }
    status = recommended.length === 1 ? "recommended" : "tie";
    reason =
      `The recommended plans meet the goal with the minimum of ${cheapest} additional human interventions among the supplied plans.`;
  }
  return {
    goal: { id: goalId, description },
    objective: "minimize_human_interventions",
    status,
    recommended,
    reason,
    plans,
  };
}
