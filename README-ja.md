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

## ルールと変更案を書く

- `fixed` には比較の間ずっと成り立つ真偽値を、`facts` には値を独立に変える事実の名前を最大8個指定します。ルールには固有の `id`、`allow` または `confirm` をとる `effect`、適用条件の `when` を記述します。条件には事実の名前・真偽値を使え、`all`、`any`、`not` で組み合わせられます。
- 変更案には操作 `op`（`add` または `update`）と、条件を含むルール全体 `rule` を渡します。更新では、その比較に限って同じ ID のルールを置き換えます。
- 事実がすべて分かっていれば、該当する確認ルールを優先します。それ以外では該当する許可ルールがあれば許可し、どれも当てはまらなければ `ask` です。足りない事実があれば補い方をすべて調べます。許可と要確認の両方が成立する場合は `ask_missing_evidence` とし、それぞれの具体例と、どの追加情報があれば許可が確定するかの一例を返します。
- `diff` は各事実について真・偽・不明の全通りを調べます。判定が変わった入力、判定は同じでも根拠となるルールや補完結果が変わった入力、どちらも変わらない入力の件数を返し、変化の種類ごとに具体例を一つ示します。件数は、宣言した事実のすべての組み合わせが起こり得るとしたときの値です。

## 証拠を訂正して再生する

各事例に `id`、当時の事実 `recorded`、訂正する項目と値 `corrected`、判断材料の説明 `evidence` を記録します。独立に確かめた正解の行動があれば `expected`（`allow` または `ask`）に指定できます。値の省略と `null` は、その事実が不明であることを表します。確定した要確認も、証拠が不足した要確認も、行動としては `ask` に一致します。Ruler が説明するのは入力した証拠から導ける判定です。証拠の出典は呼び出し側で確かめます。

テストは `deno test --no-prompt` で実行できます。名前は TYPE-MOON の Fate シリーズに登場するサーヴァントのクラス「ルーラー」に由来します。
