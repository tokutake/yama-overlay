# 山の写真 - 山名オーバーレイ

スマホのカメラで山を撮影しながら、写っている山の名前・標高・距離をリアルタイムに重ねて表示するプロトタイプです。1ファイル（`index.html`）で動作し、ビルドや外部ライブラリは不要です。

**公開ページ**: https://tokutake.github.io/yama-overlay/

## 仕組み

1. **位置**: スマホのGPS（`navigator.geolocation`）で現在地と標高を取得
2. **向き**: 方位センサー（`deviceorientation`）の3軸（alpha/beta/gamma）から端末の回転行列を作り、カメラ（端末の背面）が向いている方位・仰角・傾きを計算。縦持ち・横持ちどちらでも動く。iPhone は `webkitCompassHeading` で真北に合わせる
3. **山名データ**: `data/peaks/`（OpenStreetMap の `natural=peak` / `natural=volcano` を日本全国分書き出し、緯度経度1°ごとのタイルに分けたもの）から、現在地周辺のタイルだけ読み込み、80km以内の山を使う。外部APIは使わない
4. **描画**: 各山の方位・仰角を計算し、カメラ映像の上に山名・標高・距離を表示
   - 地球の曲率による見かけの低下を補正
   - カメラ映像の画角（長辺67°）からピンホールカメラとして画面上の位置を計算
   - 重なるラベルは高い山を優先して省略
   - 画面下に診断情報（半径内・前方・画面内・表示の件数）を出す

## 使い方

1. スマホのブラウザ（iPhoneはSafari推奨）で公開ページを開く
2. 「開始」を押し、カメラ・方位センサー・位置情報を許可する
3. 山に向けて端末を構える。山名が表示される
4. 右下の丸いボタンで撮影。カメラ映像と山名を合成した写真を保存（スマホは共有シートから「画像を保存」、PCはダウンロード）
5. 現在地が3km以上動くと山データを自動で取り直す。手動で取り直すなら「山データ再取得」

## 設定

`index.html` 内の定数で調整できます。

| 定数 | 初期値 | 内容 |
|---|---|---|
| `CAM_FOV_LONG` | `67` | カメラ映像の長辺方向の画角（度）。スマホ標準カメラ(26mm相当)で約67°。機種に合わせて調整 |
| `RADIUS_M` | `80000` | 山データの検索半径（m）。広いほど取得に時間がかかる |

## 動作確認用URL

- `?demo` … 松本城から常念岳・穂高方面を向いた状態を再現（GPS・方位センサーを使わない）。長野県外でも表示を確認できる
  - 例: https://tokutake.github.io/yama-overlay/?demo
- `?lat=…&lon=…&alt=…` … 位置を固定。`&heading=…&pitch=…` を付けると向きも固定

## 山データの更新

GitHub Actions の「Build peak data (Japan)」（`.github/workflows/build-peaks.yml`）を手動実行すると、Geofabrik の日本の OpenStreetMap データから山・火山（名前と標高があるもの）を osmium で抜き出し、`tools/build_peaks.py --from-geojsonseq` で `data/peaks/` を作り直してコミットします。`tools/build_peaks.py` を引数なしで実行すると Overpass API から直接取得することもできます（サーバーが混んでいると失敗します）。

## テスト

```
node tests/overlay.test.js [出力先]
```

- `tests/reference.py` がアプリとは別の計算方法（地心座標ECEF）で各山の画面上の位置を計算し、その位置に山を描いた合成画像を作る
- その画像を Chromium の疑似カメラに流し、Android（Chrome のセンサーエミュレーション）と iPhone 形式（相対 alpha + `webkitCompassHeading`）の方位データで、縦持ち・横持ち・傾けた状態をテスト
- 描かれた全ラベルが基準位置から3px以内か、向き・仰角が0.5°以内かを確認し、スクリーンショットを出力
- 実機（実際のセンサー・カメラ）での確認はこのテストではできない

## 既知の制限

- **実機未検証**: エミュレーションでのテストのみ。画角（`CAM_FOV_LONG`）は機種によって違うため、ラベルが左右・上下に少しずれる場合は調整が必要です。iPhone の `webkitCompassHeading` が縦に構えたときカメラの向きを表す前提で計算しています。
- **標高がない山**: OSMに `ele` タグがない山は位置（高さ）が決まらないため表示しません。
- **ラベルの重なり**: 重なるラベルは高い山を優先し、残りは省略します。
- **同名の山**: 同じ名前の山が近くにある場合、区別できません。
- **精度**: GPSと方位センサーの精度に依存します。山に近いほど仰角のずれが目立ちます。
- **HTTPS必須**: カメラとセンサーはHTTPSで配信されたページでのみ許可されます（GitHub Pages で配信）。

## データ出典

- 山名・座標・標高: © OpenStreetMap contributors（[ODbL](https://opendatacommons.org/licenses/odbl/)）
- Geofabrik (OpenStreetMap extract): https://download.geofabrik.de/asia/japan.html
- Overpass API: https://overpass-api.de/

## 今後の案

- 写真と候補の山リストを AI（Claude API）に渡して、どの山かを判定させる
- 国土地理院の標高データを使い、稜線との照合で精度を上げる
- 登った山（百名山など）のチェックリスト化
