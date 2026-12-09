# ruler

[English](README.md)

ルールを追加・更新すると、どんな場合に判断が変わるかを具体例で示す CLI です。過去の判断に当時の証拠を入れて再生し、その証拠を訂正すると結果がどう変わるかも確認できます。入力は JSON ファイル、出力は標準出力です。

## 試す

Deno 2.8.1 以降を使い、リポジトリのルートで実行します。

```sh
deno run --no-prompt --allow-read=examples cli.ts diff examples/policy.json examples/update.json
deno run --no-prompt --allow-read=examples cli.ts diff examples/policy.json examples/add.json
deno run --no-prompt --allow-read=examples cli.ts replay examples/policy.json examples/cases.json
```

例題は目録の公開手順です。現行ルールでは、誤字だけの修正は目録のチェックが済めば公開できます。変更案ではこの例外からチェックの条件を外します。差分には、未チェックの修正まで公開できるようになる例と、そのときの新旧の判定・根拠となるルールが出ます。

`ruler` というコマンド名で使うには、手元のリポジトリからインストールできます。

```sh
deno install --global --no-prompt --allow-read --allow-run=z3 --name ruler ./cli.ts
ruler replay examples/policy.json examples/cases.json
```

## 目的に合う案を選ぶ

`choose POLICY.json PLANS.json GOAL_ID` は、同じ完了条件を満たす候補を比べ、人の介入回数が最も少ない案を推奨します。各手順の判定には `query` と同じZ3評価器を使います。`z3` をPATHに置き、DenoにZ3の起動権限を与えてください。実台帳を使う場合は、確認ルールを含む `policy.json` を指定します。

```sh
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts choose examples/choose-policy.json examples/choose-plans.json service-healthy
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts choose examples/choose-policy.json examples/choose-plans.json updated-kernel-running
```

公開例の初期状態では、サービスが異常で旧カーネルが稼働しています。サービス再起動で復旧する条件がそろっていれば、エージェントは稼働カーネルを変えずに正常応答を回復できます。ホストを再起動すると、次回用に選択されたカーネルが起動し、自動起動の設定に従ってサービスも復旧します。`service-healthy` はどちらの案でも達成できるため、介入0回のサービス再起動を推奨します。`updated-kernel-running` は人がホストを再起動する案だけが達成できるため、介入は1回です。`next_boot_uses_update` を false に変えると、両案ともカーネルの完了条件を満たせなくなります。

候補ファイルには、次の情報を記録します。

- `initial_state` で真偽値の状態変数を宣言します。初期値が不明なら `null` にします。
- `operations` で操作IDにポリシー判定用の事実（`facts`）と状態の変化（`effects`）を対応させます。変化は真偽値、状態変数、`all`・`any`・`not` を使った式で記述します。一つの操作の式はすべてその操作の直前の状態を読みます。代入のない変数は値を引き継ぎます。
- 目的には説明（`description`）と最終状態についての完了条件（`when`）を書きます。候補は手順を実行順に持ち、各手順で操作ID（`action`）、実行者（`actor`）、追加の事実を指定します。手順の事実は操作について確定している事実と整合する必要があります。ポリシーの任意項目 `human_actor_fact` は、実行者からポリシー判定用の事実を決めます。
- 各操作が記述どおりに完了した場合の最終状態で、目的の達成可否を調べます。結果の `outcome` には初期状態、操作列、完了条件、その条件と否定をそれぞれZ3で調べた結果が入ります。成立と不成立の両方が可能なら `met: null` です。状態と操作の効果を定めるのは入力側です。CLIは手元で比較し、実機の操作と結果の観測は呼び出し側が行います。
- 旧形式のファイルでは、文字列の目的説明と各案の `outcomes` に記録した予測を引き続き使えます。状態モデルを使う案は、初期状態と操作から達成可否を導きます。

各手順の出力には、与えられた事実で `allow`・`ask`・`deny` のどれが可能か、実行に承認が必要か、決め手となったルールIDが入ります。たとえば、承認に関わる別の事実が9個不明でも、エージェント自身によるホスト再起動の禁止は確定します。`ask` は承認1回として数えます。許可に該当するルールがない場合も同様です。人が実行する手順には、さらに本人の作業1回を加えます。禁止される手順がある案や目的を達成できない案は除外します。推奨案でも、実行に承認が必要な場合があります。

介入が最少で同率になった案はすべて返します。証拠を補うと最少の案が変わり得る場合は `needs_evidence` を返し、ソルバーの計算で確定できなかった場合も区別して示します。比較対象は、提示された候補と手順、モデル化した達成条件です。

## 台帳に質問する

```sh
deno run --no-prompt --allow-read=examples cli.ts ask examples/rulebook.json "Where should an evening class meet?"
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts ask examples/rulebook.json "Where should an evening class meet?" examples/room-context.json
```

最初のコマンドでは、夜の講座は閲覧室で開くという決定とその出典、閲覧室を予約するための条件が返ります。2つ目は、閲覧室が閉まっているという証拠を加えた例です。会場については同じ決定が見つかり、予約操作の判定は `deny` になります。

台帳ファイルには形式の版、照合する記録、操作を判定するためのポリシーが入ります。ID・登録済みの質問・タイトルで直接引くか、登録語の組を含む文章で探せます。組の中の語はすべて必要です。一致した記録が複数あれば、それぞれのID・改訂番号・本文・適用範囲・出典を返します。承認条件のうち式で評価できる箇所も確認できます。候補を使う前に、その適用範囲が今回の問いに合うかを確かめてください。一致がなければ、その問いは未解決です。

任意のコンテキストファイルに `repo`（対象リポジトリ）、`as_of`（評価時点）、`facts`（操作の証拠）を指定できます。`as_of` を省略すると現在時刻を使います。リポジトリ制限を満たすか確認できない記録、期限に達した記録、明示的に除外された質問と一致する記録は `review_candidates` に入ります。文章で指定された適用条件は、呼び出し側が原文を読んで確かめます。

`facts` を渡すとZ3が起動し、質問文に一致しなかった禁止も含め、操作用ポリシー全体を評価します。記録が見つかっただけで操作が許可されることはありません。追加の質問や証拠収集は呼び出し側のエージェントが行います。

## ルールと変更案を書く

以下の判定コマンドにはポリシーファイルを使います。決定の本文と出典も調べる場合は、上の台帳ファイルを使います。

- `fixed` には比較の間ずっと成り立つ真偽値を、`facts` には値を独立に変える事実の名前を指定します。ルールには固有の `id`、`allow`・`confirm`・`deny` のいずれかをとる `effect`、適用条件の `when` を記述します。条件には事実の名前・真偽値を使え、`all`、`any`、`not` で組み合わせられます。
- 任意の `overrides` に、このルールが有効なときに無効にするルールの ID を列挙できます。上位のルールによってこのルールが無効になれば、その上書きも効かなくなります。記載順には依存しません。`deny` は絶対禁止です。上書き先に `deny` を指定した場合、循環がある場合、上書き先が存在しない場合はエラーです。
- 変更案には操作 `op`（`add` または `update`）と、条件を含むルール全体 `rule` を渡します。更新では、その比較に限って同じ ID のルールを置き換えます。
- `deny` の条件が成立すれば、同時に許可や確認の条件を満たしても禁止です。`decisive_rules` に禁止の根拠が、`matching_rules` に一致した全ルールが出ます。禁止が成立せず、有効な確認ルールがあるか有効な許可がなければ `ask`、それ以外は `allow` です。証拠の補い方で結論が分かれると `ask_missing_evidence` を返します。この場合は判断に必要な事実を確かめます。成立した禁止は人間の承認でも解除できません。
- `diff` は各事実について真・偽・不明の全通りを調べます。判定が変わった入力、判定は同じでも根拠となるルールや補完結果が変わった入力、どちらも変わらない入力の件数を返し、変化の種類ごとに具体例を一つ示します。件数は、宣言した事実のすべての組み合わせが起こり得るとしたときの値です。

## 大きな台帳を Z3 で調べる

総当たりで件数を出す `diff` と再生用の `replay` は、値を変える事実を8個まで扱えます。それ以上の台帳には次のコマンドを使います。Z3 を PATH に置き、Deno にその起動を許可してください。CI は Python の `z3-solver==4.15.4.0` に同梱の実行ファイルを使います。入力と計算は手元で完結します。

```sh
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts query examples/policy.json examples/evidence.json
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts diff-symbolic examples/policy.json examples/update.json
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts overlaps examples/policy.json examples/evidence.json
```

- `query` は許可・要確認・禁止が成立する可能性を個別に調べ、成立する判定ごとに具体例を返します。例えば閉館中の美術館で入館証を提示した場合、閉館時の入館禁止により `deny: sat`、`allow: unsat`、`ask: unsat` になります。事実を省略するか `null` にすると不明として扱います。
- `diff-symbolic` は、判定が変わる入力と、判定は同じで決め手となるルールの ID だけが変わる入力を1件ずつ探します。最後に証拠ファイルを加えると、特定の操作に絞れます。
- `overlaps` は、許可と要確認については上書き適用後の条件を比較します。許可と禁止、要確認と禁止については元の条件を比較し、どの許可や確認が禁止で退けられたかを具体例で示します。全範囲を調べるには証拠に `{}` を渡します。

条件を満たす入力があれば `sat` と具体例が返り、通常の評価器でも同じ結果になることを確認します。該当例が存在しないと示せた場合は `unsat`、制限内に解けなければ `unknown` です。問い合わせの結論が出ない場合は人が確認します。検証範囲はモデルが認める真偽値の組み合わせです。個々の事実を裏付ける証跡、現実に起こり得る組み合わせの制約、自然言語を式にしたときの意味の一致には別途確認が必要です。

## 証拠を訂正して再生する

各事例に `id`、当時の事実 `recorded`、訂正する項目と値 `corrected`、判断材料の説明 `evidence` を記録します。独立に確かめた正解の行動があれば `expected`（`allow`・`ask`・`deny`）に指定できます。値の省略と `null` は、その事実が不明であることを表します。不足した事実を人に尋ねる場合は、再生上の行動を `ask` として照合します。禁止が確定した場合に一致する期待値は `deny` だけです。Ruler が説明するのは入力した証拠から導ける判定です。証拠の出典は呼び出し側で確かめます。

Z3 を PATH に置き、`deno test --no-prompt --allow-run=z3` でテストを実行できます。名前は TYPE-MOON の Fate シリーズに登場するサーヴァントのクラス「ルーラー」に由来します。
