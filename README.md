# SNS Multi Post

X・Bluesky・Misskey・Mastodonの投稿画面に同時投稿先の選択ボタンを追加する、Chrome / Firefox向けの拡張機能（Manifest V3）です。ブラウザに保存されているログイン状態を使うため、APIキーの発行やアプリ連携は要りません。

## 使い方

1. 各SNSに普段どおりログインします。
2. 投稿ボタンの左にある分岐アイコンを押し、同時に投稿するアカウントを選びます。選択は投稿元アカウントごとに記憶されます。
3. いつもどおり投稿します。元のSNSへの投稿が成功すると、選んだアカウントにも投稿され、結果が右下に表示されます。

misskey.ioとmastodon.social以外のサーバーは、ツールバーのアイコンから追加します。

### 複数アカウント

| SNS | 選べるアカウント |
| --- | --- |
| X | Xのアカウント切り替えに登録済みの全アカウント |
| Bluesky | bsky.appに保存されている全アカウント |
| Misskey | サーバーごとに、アカウント切り替えに登録済みの全アカウント |
| Mastodon | サーバーごとにログイン中の1アカウント |

表示中でないXアカウントに投稿する間は、Xのアカウントを一時的に切り替え、終わると元に戻します。

## 投稿先での扱い

| 機能 | X | Bluesky | Misskey | Mastodon |
| --- | --- | --- | --- | --- |
| 返信制限 | ○ | ○ | 設定なし | 設定なし |
| 引用制限 | 設定なし | ○ | 設定なし | ○ |
| 投票 | ○ | 選択肢を本文に記載 | ○ | ○ |
| 予約投稿 | ○（投票・返信制限つきはブラウザ） | ブラウザ | ○（連投はブラウザ） | ○（連投と直前はブラウザ） |
| 注釈（CW） | 本文の先頭に記載 | 本文の先頭に記載 | ○ | ○ |

- 「ブラウザ」の予約は、その時刻にブラウザが起動している必要があります。10分を超えて遅れた場合は投稿せず、履歴から再試行できます。
- 同じ設定がない返信制限は、より狭い範囲に置き換えます。
- フォロワー限定の投稿は、XとBlueskyには送りません。宛先を限定した投稿、連合なしの投稿、コミュニティ投稿は、どこにも送りません。
- 他人への返信は同時投稿しません。同時投稿した自分の投稿への返信は、各SNSの対応する投稿につながります。
- 文字数や添付数の上限を超える場合は、連投に分けます。

## 不具合の報告

ツールバーのアイコンから開く画面で「不具合の報告」を有効にした場合だけ、同時投稿に失敗したときに報告を送ります。初期状態は無効です。Firefoxでは、有効にするときにブラウザの確認も出ます。

| 送るもの | 例 |
| --- | --- |
| 投稿元と投稿先のSNSの種類 | X、Misskey |
| 失敗の種類、SNSが返した番号と機械用コード | 拒否、403、`RATE_LIMIT_EXCEEDED` |
| エラーの型と、拡張機能内の発生箇所 | `TypeError`、`agent:12:345` |
| 拡張機能とブラウザのバージョン | 0.1.0、Chrome 148 |

投稿の内容、アカウント、サーバー名、URL、エラーの文章は送りません。受付側も、決められた項目と形式以外を含む報告を拒否します。受信時刻は1時間単位で保存します。

偽の報告を減らすため、受付は拡張機能以外のWebサイトからの送信を拒否し、同じIPアドレス（IPv6は/64単位）からの報告を、失敗したSNSの種類ごとに毎時1件までにします。IPアドレスそのものは保存しません。制限には、秘密の鍵で変換して元に戻せなくした値を使い、報告とは結び付けずに保存して、その時間が過ぎたら消します。

## 開発

Node.js 22以降とpnpmを使います。

```sh
pnpm install
pnpm build   # .output/chrome-mv3 と .output/firefox-mv3
pnpm check   # 型とコード規約
pnpm test    # 変換規則
```

- Chrome（148以降）: `chrome://extensions` でデベロッパーモードを有効にし、`.output/chrome-mv3` を読み込みます。
- Firefox（140以降）: `about:debugging` の「一時的なアドオンを読み込む」で `.output/firefox-mv3/manifest.json` を選びます。常用するには `pnpm zip` の成果物にMozillaの署名が必要です。

### 実ブラウザでの検証

Dockerでローカルのサーバーを立て、実ブラウザで投稿します。ポート443を使います。Xはアカウントを用意できないため、Webクライアントの通信を再現した代役です。

```sh
docker compose -f e2e/servers/compose.yml up -d
node e2e/setup.ts
pnpm build
node e2e/run.ts chrome
FIREFOX=/path/to/firefox node e2e/run.ts firefox
docker compose -f e2e/servers/compose.yml down -v
```

### 報告の受付

`worker` は、報告を `https://multipost-issue.minetake.net/reports` で受け取り、CloudflareのD1に保存します。操作にはCloudflareの `cf` コマンドを使います。初回は `worker` で `pnpm cf auth login` を実行し、`minetake.net` を持つアカウントを許可します。

`main` ブランチのうち、受付に関わるファイルの変更がGitHubに届くと、Cloudflareが検査とテストを実行し、通ればデータベースの変更と受付を公開します。結果はGitHubのコミットに表示されます。手動で公開する場合は次を実行します。

```sh
pnpm --filter multipost-issue run deploy
```

IPアドレスの変換に使う鍵は `SENDER_KEY` という名前でCloudflareに登録します。値は十分に長い乱数なら何でもよく、変えても保存済みの報告に影響しません。手元で `pnpm cf dev` を使うときは、`worker/.dev.vars` に `SENDER_KEY=適当な値` と書きます。

保存した報告は、同じアカウントの権限で直接読み出します。`id` は増え続けるので、前回読んだ最後の値より後だけを取得できます。

```sh
cd worker
pnpm cf d1 query c710d539-6dce-4957-8b4f-cd8ba54ea6d6 --sql "SELECT * FROM reports WHERE id > 0 ORDER BY id"
```

## 注意

Xの投稿には非公開の仕組みを使っています。X側の変更で動かなくなることや、自動化とみなされてアカウントが制限されることがあります。
