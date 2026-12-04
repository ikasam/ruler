# ruler

[日本語](README-ja.md)

Ruler shows which decisions would change if you added or updated a rule. It also replays a recorded decision with corrected evidence. The CLI reads JSON files and writes its report to standard output.

## Try it

With Deno 2.8.1 or later, run these from the checkout.

```sh
deno run --no-prompt --allow-read=examples cli.ts diff examples/policy.json examples/update.json
deno run --no-prompt --allow-read=examples cli.ts diff examples/policy.json examples/add.json
deno run --no-prompt --allow-read=examples cli.ts replay examples/policy.json examples/cases.json
```

The sample catalog allows an editor to publish spelling corrections after the catalog check. The proposed update removes the check from that exception. The diff produces an input where an unchecked correction could now be published, along with the old and new verdicts and the rules responsible.

To use the command name `ruler`, install it from the checkout.

```sh
deno install --global --no-prompt --allow-read --name ruler ./cli.ts
ruler replay examples/policy.json examples/cases.json
```

## Write a policy and compare a proposal

- `fixed` sets Boolean facts for the entire analysis. `facts` lists independently varying facts. Rules have a unique `id`, an `effect` of `allow` or `confirm`, and a `when` expression. Expressions accept fact names, Boolean literals, or nested `all`, `any`, and `not`.
- An optional `overrides` array names rules to suppress when this rule is effective. If a higher-priority rule suppresses this one, its own overrides cease to apply. Rule order is immaterial. Cycles and unknown targets are errors.
- A proposal contains `op` (`add` or `update`) and a complete `rule`. An update replaces the rule with the same ID for that comparison.
- After applying overrides, an effective confirmation rule takes precedence. Otherwise any effective allow rule allows the action. When no rule applies, the result is `ask`. For partial evidence, exhaustive replay checks every completion. If some allow and others ask, it returns `ask_missing_evidence` with examples of each and one sufficient way to resolve the missing facts in favor of allow.
- `diff` checks true, false and unknown for each varying fact. It counts verdict changes, changes in which rules or completions determine an unchanged verdict, and unchanged inputs. Each transition group includes a concrete witness. The counts describe the declared input space, with all combinations treated as possible.

## Check a larger policy with Z3

The exhaustive `diff` and `replay` commands support up to eight varying facts. For larger policies, put the Z3 executable on your PATH and grant Deno permission to launch it. CI uses the binary from the `z3-solver==4.15.4.0` Python wheel. These commands run locally.

```sh
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts query examples/policy.json examples/evidence.json
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts diff-symbolic examples/policy.json examples/update.json
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts overlaps examples/policy.json examples/evidence.json
```

- `query` asks whether the evidence admits an allow and whether it admits an ask. If both are possible, the two witnesses show which missing facts can distinguish the outcomes. Omit a fact or use `null` to leave it unknown.
- `diff-symbolic` searches for two complete inputs, one where the verdict changes and one where only the set of decisive rule IDs changes. An optional fourth argument supplies evidence to restrict the search to a particular operation.
- `overlaps` checks each allow/confirm pair after applying declared overrides. For a pair that can still apply together, it returns the input and how the evaluator settled it. Provide `{}` for an unrestricted search.

Each search returns `sat` with a witness checked against the concrete evaluator, `unsat` when no such input exists, or `unknown` when Z3 cannot decide within its search budget. An inconclusive query requires human review. These results cover the Boolean combinations admitted by the model. Facts established by people or external tools, constraints on which inputs can occur, and the translation from a source rule to a formula must be justified separately.

## Replay evidence

Each case contains an `id`, the `recorded` fact values, a `corrected` subset that replaces selected values, and an `evidence` note. An optional `expected` value records an independently established action (`allow` or `ask`). A missing fact or explicit `null` leaves the varying fact unknown. Both flavors of ask require confirmation, so either can agree with an expected action of `ask`. Ruler explains the decision conditional on the supplied evidence. The caller establishes the provenance of that evidence.

With Z3 on PATH, run the tests with `deno test --no-prompt --allow-run=z3`. The name comes from the Ruler Servant class in TYPE-MOON's Fate series.
