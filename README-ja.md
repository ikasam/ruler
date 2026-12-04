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

- `fixed` には比較の間ずっと成り立つ真偽値を、`facts` には値を独立に変える事実の名前を指定します。ルールには固有の `id`、`allow` または `confirm` をとる `effect`、適用条件の `when` を記述します。条件には事実の名前・真偽値を使え、`all`、`any`、`not` で組み合わせられます。
- 任意の `overrides` に、このルールが有効なときに無効にするルールの ID を列挙できます。上位のルールによってこのルールが無効になれば、その上書きも効かなくなります。記載順には依存しません。循環や存在しない上書き先はエラーです。
- 変更案には操作 `op`（`add` または `update`）と、条件を含むルール全体 `rule` を渡します。更新では、その比較に限って同じ ID のルールを置き換えます。
- 上書きを適用しても有効な確認ルールがあれば、確認を優先します。それ以外では有効な許可ルールがあれば許可し、どれも当てはまらなければ `ask` です。総当たりの再生では足りない事実の補い方をすべて調べます。許可と要確認の両方が成立する場合は `ask_missing_evidence` とし、それぞれの具体例と、どの追加情報があれば許可が確定するかの一例を返します。
- `diff` は各事実について真・偽・不明の全通りを調べます。判定が変わった入力、判定は同じでも根拠となるルールや補完結果が変わった入力、どちらも変わらない入力の件数を返し、変化の種類ごとに具体例を一つ示します。件数は、宣言した事実のすべての組み合わせが起こり得るとしたときの値です。

## 大きな台帳を Z3 で調べる

総当たりで件数を出す `diff` と再生用の `replay` は、値を変える事実を8個まで扱えます。それ以上の台帳には次のコマンドを使います。Z3 を PATH に置き、Deno にその起動を許可してください。CI は Python の `z3-solver==4.15.4.0` に同梱の実行ファイルを使います。入力と計算は手元で完結します。

```sh
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts query examples/policy.json examples/evidence.json
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts diff-symbolic examples/policy.json examples/update.json
deno run --no-prompt --allow-read=examples --allow-run=z3 cli.ts overlaps examples/policy.json examples/evidence.json
```

- `query` は、与えた証拠で許可になる場合と要確認になる場合があるかを調べます。両方あれば、どの未確認事項で判断が分かれるかを具体例で示します。事実を省略するか `null` にすると不明として扱います。
- `diff-symbolic` は、判定が変わる入力と、判定は同じで決め手となるルールの ID だけが変わる入力を1件ずつ探します。最後に証拠ファイルを加えると、特定の操作に絞れます。
- `overlaps` は、許可と要確認の対を一つずつ調べます。上書き適用後も両方が成立するなら、その入力と実際の判定を返します。全範囲を調べるには証拠に `{}` を渡します。

条件を満たす入力があれば `sat` と具体例が返り、通常の評価器でも同じ結果になることを確認します。該当例が存在しないと示せた場合は `unsat`、制限内に解けなければ `unknown` です。問い合わせの結論が出ない場合は人が確認します。検証範囲はモデルが認める真偽値の組み合わせです。個々の事実を裏付ける証跡、現実に起こり得る組み合わせの制約、自然言語を式にしたときの意味の一致には別途確認が必要です。

## 証拠を訂正して再生する

各事例に `id`、当時の事実 `recorded`、訂正する項目と値 `corrected`、判断材料の説明 `evidence` を記録します。独立に確かめた正解の行動があれば `expected`（`allow` または `ask`）に指定できます。値の省略と `null` は、その事実が不明であることを表します。確定した要確認も、証拠が不足した要確認も、行動としては `ask` に一致します。Ruler が説明するのは入力した証拠から導ける判定です。証拠の出典は呼び出し側で確かめます。

Z3 を PATH に置き、`deno test --no-prompt --allow-run=z3` でテストを実行できます。名前は TYPE-MOON の Fate シリーズに登場するサーヴァントのクラス「ルーラー」に由来します。
