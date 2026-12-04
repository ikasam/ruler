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

- `fixed` sets Boolean facts for the entire analysis. `facts` lists up to eight independently varying facts. Rules have a unique `id`, an `effect` of `allow` or `confirm`, and a `when` expression. Expressions accept fact names, Boolean literals, or nested `all`, `any`, and `not`.
- A proposal contains `op` (`add` or `update`) and a complete `rule`. An update replaces the rule with the same ID for that comparison.
- For complete evidence, a matching confirmation rule takes precedence. Otherwise any matching allow rule allows the action. When no rule matches, the result is `ask`. For partial evidence, Ruler checks every completion. If some allow and others ask, it returns `ask_missing_evidence` with examples of each and one sufficient way to resolve the missing facts in favor of allow.
- `diff` checks true, false and unknown for each varying fact. It counts verdict changes, changes in which rules or completions determine an unchanged verdict, and unchanged inputs. Each transition group includes a concrete witness. The counts describe the declared input space, with all combinations treated as possible.

## Replay evidence

Each case contains an `id`, the `recorded` fact values, a `corrected` subset that replaces selected values, and an `evidence` note. An optional `expected` value records an independently established action (`allow` or `ask`). A missing fact or explicit `null` leaves the varying fact unknown. Both flavors of ask require confirmation, so either can agree with an expected action of `ask`. Ruler explains the decision conditional on the supplied evidence. The caller establishes the provenance of that evidence.

Run the tests with `deno test --no-prompt`. The name comes from the Ruler Servant class in TYPE-MOON's Fate series.
