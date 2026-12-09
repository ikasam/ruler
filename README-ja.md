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
deno install --global --no-prompt --allow-read --name ruler ./cli.ts
ruler replay examples/policy.json examples/cases.json
```

## 目的に合う案を選ぶ

`choose POLICY.json PLANS.json GOAL_ID` は、ファイルに記載された候補を比較し、推奨案を出力します。各手順には `query` と同じ操作ポリシーの確認・禁止ルールが適用されます。実台帳から取り込んだファイルを使う場合は、確認ルールを含む `policy.json` を指定してください。

```sh
deno run --no-prompt --allow-read=examples cli.ts choose examples/choose-policy.json examples/choose-plans.json service-healthy
deno run --no-prompt --allow-read=examples cli.ts choose examples/choose-policy.json examples/choose-plans.json updated-kernel-running
```

Ruler の目的の一つは、依頼を完了するために必要な人間の介入を最小限にすることです。この公開例では、エージェントの稼働ホストを再起動できるのは人間です。サービスの再起動で正常応答が戻るなら、`service-healthy` には介入0回の `restart-service` を推奨します。次回の起動に使う設定が済んだカーネルを実際に稼働させる `updated-kernel-running` には、`reboot-host` を推奨します。人が再起動を行うので介入は1回です。この例では、担当者が実行するための追加承認は不要です。

ポリシーの任意項目 `human_actor_fact` には、各手順の実行者（`actor`）から値を決める可変の事実名を指定します。これを使って、人に限った操作をエージェントが行う案を禁止できます。手順に実行者と矛盾する事実を書くと入力エラーになります。`plans` で推奨されたIDを見ると、達成見込みの根拠、実行者、実行時の承認、判定に使ったルールIDが分かります。`choose` は入力された事実と見込みを使って比較します。実際の操作・実行者・承認状態は実行側で確認します。

候補ファイルには、目的のIDと説明、各案が目的を達成できる見込み（`met`）と根拠（`evidence`）、実行順に並べた手順を記録します。達成見込みは呼び出し側が提示します。各手順は実行者（`actor`）、操作（`action`）、判定に使う事実（`facts`）を持ちます。人が実行する手順は1回と数え、ポリシーが `ask` を返せば別に承認1回を加えます。許可に該当するルールがない場合も承認が必要です。禁止される手順がある案や目的を達成できない案は除外し、最少回数で同率の案はすべて返します。

目的の達成見込みが未登録または `met: null` なら、達成できるかは未確定です。各手順でルールが参照する事実のうち、不明なものが8個以下なら全組み合わせを調べます。判定が一致すれば、その判定と、各組み合わせで決め手になったルールIDの一覧を返します。8個を超えるときはその手順の判定を保留します。取り得る判定が `ask` と `deny` の2つなら、その手順を実行できる場合には承認が少なくとも1回必要です。未確定の案が同率最少になるか、さらに少ない回数で済む可能性があれば、`needs_evidence` を返します。回数は記載した手順と、それぞれに必要な実行時の承認を対象にします。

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
