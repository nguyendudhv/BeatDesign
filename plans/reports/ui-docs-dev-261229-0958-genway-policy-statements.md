# Policy and terms statements changed for Genway

Date: 2026-12-29. Branch: `feat/genway-provider`. For the user's review before publication.

Only statements about where data goes, or whose terms apply, were changed. Each `-` line is the old text and each `+` line is the new text.
`updated_at` still reads 2026-08-22 in all six files; set it when the change is published.

## privacy-policy.en.mdx

```diff
-  description: 'How the local-first BeatDesign workspace stores data and connects to BeatAPI and other services.',
+  description: 'How the local-first BeatDesign workspace stores data and connects to Genway and other services.',
-This policy applies to BeatDesign itself. When you use a BeatAPI account, API key, credits, file service, or hosted generation workflow, the [BeatAPI Privacy Policy](https://beatapi.io/privacy-policy) also applies to BeatAPI's processing.
+This policy applies to BeatDesign itself. When you use a Genway account, API key, credits, uploads, or generation service, Genway's own policy and terms also apply to its processing.
-- BeatAPI configuration, masked credential previews, and storage configuration.
+- Genway configuration, masked credential previews, and storage configuration.
-- A BeatAPI API key sent server-to-server for authentication.
+- A Genway API key sent server-to-server for authentication.
-These requests are sent to the official BeatAPI endpoint and may be processed by BeatAPI's upstream AI, infrastructure, storage, and security providers. Provider processing is governed by the [BeatAPI Privacy Policy](https://beatapi.io/privacy-policy) and any model-specific terms that apply.
+These requests are sent to the Genway API (`api.genway.io`) and may be processed by the upstream providers Genway uses. Provider processing is governed by Genway's own policy and terms and any model-specific terms that apply.
-Imported local assets are copied into the project-owned local asset directory in the default SQLite setup. When a confirmed workflow requires a remote reference, BeatDesign may upload that reference just in time to BeatAPI Files or to storage configured by the operator.
+Imported local assets are copied into the project-owned local asset directory in the default SQLite setup. When a confirmed workflow requires a remote reference, BeatDesign uploads that reference just in time to Genway, or to storage configured by the operator, from which it is then imported into Genway.
-Generated files may remain at URLs returned by BeatAPI or an upstream provider and may be indexed locally instead of copied to your device. Availability and retention of those remote files are controlled by the relevant service. Download important outputs if you need a durable local copy.
+Generated files are saved into the local project storage. Genway deletes the result files it holds after its own retention period and controls their availability until then.
-The BeatDesign open-source project does not receive your local workspace data by default. Information intentionally sent to BeatAPI is used and disclosed as described in the BeatAPI Privacy Policy, including to provide requested workflows, authenticate requests, operate credits and billing, secure the service, troubleshoot failures, comply with law, and work with necessary service providers.
+The BeatDesign open-source project does not receive your local workspace data by default. Information intentionally sent to Genway is used and disclosed under Genway's own policy and terms.
-Deleting a local project does not necessarily delete information already sent to BeatAPI, storage providers, or upstream model providers. To request access, correction, export, or deletion of information held by BeatAPI, contact [support@beatapi.io](mailto:support@beatapi.io). Other providers may require a separate request under their own policies.
+Deleting a local project does not necessarily delete information already sent to Genway, storage providers, or upstream model providers. To request access, correction, export, or deletion of information held by BeatAPI, contact [support@beatapi.io](mailto:support@beatapi.io). Other providers may require a separate request under their own policies.
```

## privacy-policy.zh.mdx

```diff
-  description: 'BeatDesign 本地优先工作台如何存储数据，以及何时连接 BeatAPI 和其他服务。',
+  description: 'BeatDesign 本地优先工作台如何存储数据，以及何时连接 Genway 和其他服务。',
-本政策适用于 BeatDesign 本身。当您使用 BeatAPI 账户、API Key、credits、文件服务或托管生成工作流时，BeatAPI 对相关信息的处理还受 [BeatAPI 隐私政策](https://beatapi.io/zh/privacy-policy)约束。
+本政策适用于 BeatDesign 本身。当您使用 Genway 账户、API Key、credits、上传或生成服务时，Genway 对相关信息的处理还受其自身的政策和条款约束。
-- BeatAPI 配置、脱敏后的凭据预览和存储配置。
+- Genway 配置、脱敏后的凭据预览和存储配置。
-- 用于服务端身份验证的 BeatAPI API Key。
+- 用于服务端身份验证的 Genway API Key。
-这些请求会发送到 BeatAPI 官方接口，并可能由 BeatAPI 的上游 AI、基础设施、存储和安全服务商处理。相关处理受 [BeatAPI 隐私政策](https://beatapi.io/zh/privacy-policy)及适用的模型特定条款约束。
+这些请求会发送到 Genway API（`api.genway.io`），并可能由 Genway 使用的上游服务商处理。相关处理受 Genway 自身的政策和条款及适用的模型特定条款约束。
-在默认 SQLite 环境中，导入的本地素材会复制到项目专属的本地素材目录。当已确认的工作流需要远程参考素材时，BeatDesign 可能在生成前将其上传到 BeatAPI Files 或运营者配置的存储服务。
+在默认 SQLite 环境中，导入的本地素材会复制到项目专属的本地素材目录。当已确认的工作流需要远程参考素材时，BeatDesign 会在生成前将其上传到 Genway，或上传到运营者配置的存储服务，再从该存储导入 Genway。
-生成文件可能继续保存在 BeatAPI 或上游供应商返回的 URL 中，BeatDesign 只在本地记录索引，而不会自动复制到您的设备。远程文件的可用性和保留周期由相关服务决定。如果需要长期保存，请及时下载重要输出。
+生成文件会保存到本地项目存储。Genway 会在其自身的保留期结束后删除其持有的结果文件；在此之前的可用性由 Genway 决定。
-BeatDesign 开源项目默认不会收到您的本地工作台数据。您主动发送给 BeatAPI 的信息会按照 BeatAPI 隐私政策进行使用和披露，包括完成所请求的工作流、验证请求、运营 credits 与计费、保护服务安全、排查故障、遵守法律以及使用必要的服务供应商。
+BeatDesign 开源项目默认不会收到您的本地工作台数据。您主动发送给 Genway 的信息会按照 Genway 自身的政策和条款进行使用和披露。
-删除本地项目不一定会同步删除已经发送给 BeatAPI、存储服务商或上游模型供应商的信息。如需访问、更正、导出或删除由 BeatAPI 持有的信息，请联系 [support@beatapi.io](mailto:support@beatapi.io)。其他供应商可能要求您按照其政策另行提交申请。
+删除本地项目不一定会同步删除已经发送给 Genway、存储服务商或上游模型供应商的信息。如需访问、更正、导出或删除由 BeatAPI 持有的信息，请联系 [support@beatapi.io](mailto:support@beatapi.io)。其他供应商可能要求您按照其政策另行提交申请。
```

## privacy-policy.ja.mdx

```diff
-  description: 'ローカルファーストなBeatDesignワークスペースのデータ保存と、BeatAPIなどのサービスへの接続について。',
+  description: 'ローカルファーストなBeatDesignワークスペースのデータ保存と、Genwayなどのサービスへの接続について。',
-本ポリシーはBeatDesign自体に適用されます。BeatAPIのアカウント、APIキー、クレジット、ファイルサービス、またはホスト型生成ワークフローを利用する場合、BeatAPIによる処理には[BeatAPIプライバシーポリシー](https://beatapi.io/privacy-policy)も適用されます。
+本ポリシーはBeatDesign自体に適用されます。Genwayのアカウント、APIキー、クレジット、アップロード、または生成サービスを利用する場合、Genwayによる処理にはGenway自身のポリシーと規約も適用されます。
-- BeatAPI設定、マスクされた認証情報のプレビュー、ストレージ設定。
+- Genway設定、マスクされた認証情報のプレビュー、ストレージ設定。
-- 認証のためにサーバー間で送信されるBeatAPI APIキー。
+- 認証のためにサーバー間で送信されるGenway APIキー。
-これらのリクエストはBeatAPIの公式エンドポイントへ送信され、BeatAPIが利用する上流のAI、インフラ、ストレージ、セキュリティプロバイダーによって処理される場合があります。プロバイダーによる処理には、[BeatAPIプライバシーポリシー](https://beatapi.io/privacy-policy)と該当するモデル固有の規約が適用されます。
+これらのリクエストはGenway API（`api.genway.io`）へ送信され、Genwayが利用する上流プロバイダーによって処理される場合があります。プロバイダーによる処理には、Genway自身のポリシーと規約、および該当するモデル固有の規約が適用されます。
-デフォルトのSQLite設定では、読み込んだローカル素材はプロジェクト所有のローカル素材ディレクトリへコピーされます。確認済みのワークフローでリモート参照が必要な場合、BeatDesignは必要な時点でBeatAPI Filesまたは運営者が設定したストレージへ参照をアップロードすることがあります。
+デフォルトのSQLite設定では、読み込んだローカル素材はプロジェクト所有のローカル素材ディレクトリへコピーされます。確認済みのワークフローでリモート参照が必要な場合、BeatDesignは必要な時点で参照をGenwayへアップロードします。運営者が設定したストレージへアップロードする場合は、そこからGenwayへ取り込まれます。
-生成ファイルは、BeatAPIまたは上流プロバイダーから返されたURLに残り、デバイスへコピーされずローカルでインデックス化される場合があります。リモートファイルの可用性と保持期間は該当サービスが管理します。永続的なローカルコピーが必要な場合は、重要な出力をダウンロードしてください。
+生成ファイルはローカルのプロジェクトストレージに保存されます。Genwayが保持する結果ファイルは、Genway独自の保持期間の終了後に削除されます。それまでの可用性はGenwayが管理します。
-BeatDesignオープンソースプロジェクトは、デフォルトでは利用者のローカルワークスペースデータを受け取りません。BeatAPIへ意図的に送信された情報は、要求されたワークフローの提供、リクエストの認証、クレジットと請求の運用、サービスの保護、障害対応、法令遵守、必要なサービスプロバイダーとの連携など、BeatAPIプライバシーポリシーに記載された方法で利用・開示されます。
+BeatDesignオープンソースプロジェクトは、デフォルトでは利用者のローカルワークスペースデータを受け取りません。Genwayへ意図的に送信された情報は、Genway自身のポリシーと規約に基づいて利用・開示されます。
-ローカルプロジェクトを削除しても、BeatAPI、ストレージプロバイダー、上流モデルプロバイダーへすでに送信された情報が削除されるとは限りません。BeatAPIが保有する情報へのアクセス、訂正、エクスポート、削除を求める場合は、[support@beatapi.io](mailto:support@beatapi.io)へご連絡ください。他のプロバイダーには、それぞれのポリシーに基づく別個の申請が必要な場合があります。
+ローカルプロジェクトを削除しても、Genway、ストレージプロバイダー、上流モデルプロバイダーへすでに送信された情報が削除されるとは限りません。BeatAPIが保有する情報へのアクセス、訂正、エクスポート、削除を求める場合は、[support@beatapi.io](mailto:support@beatapi.io)へご連絡ください。他のプロバイダーには、それぞれのポリシーに基づく別個の申請が必要な場合があります。
```

## terms-of-service.en.mdx

```diff
-  description: 'Terms for using the BeatDesign open-source workspace and its connection to BeatAPI.',
+  description: 'Terms for using the BeatDesign open-source workspace and its connection to Genway.',
-## 3. BeatAPI services
+## 3. Genway services
-BeatDesign can connect to BeatAPI for image, video, and other supported generation workflows. BeatAPI accounts, API keys, credits, billing, files, hosted outputs, logs, webhooks, and model access are separate hosted services governed by the [BeatAPI Terms of Service](https://beatapi.io/terms-of-service) and [BeatAPI Privacy Policy](https://beatapi.io/privacy-policy).
+BeatDesign can connect to Genway (`api.genway.io`), a separate hosted API service, for image and video generation. Genway accounts, API keys, credits, billing, uploads, hosted outputs, and model access are governed by Genway's own policy and terms.
-These Terms do not replace the BeatAPI Terms of Service. When you use a BeatAPI API key through BeatDesign, both these Terms and the applicable BeatAPI terms apply to their respective services.
+These Terms do not replace Genway's own terms. When you use a Genway API key through BeatDesign, both these Terms and the applicable Genway terms apply to their respective services.
-When you request a generation, BeatDesign may transmit the selected Inputs and generation settings to BeatAPI, configured storage, and the upstream model providers needed to complete your request. You authorize that processing solely as needed to provide the requested workflow.
+When you request a generation, BeatDesign may transmit the selected Inputs and generation settings to Genway, configured storage, and the upstream model providers needed to complete your request. You authorize that processing solely as needed to provide the requested workflow.
```

## terms-of-service.zh.mdx

```diff
-  description: '使用 BeatDesign 开源工作台及其 BeatAPI 连接服务的条款。',
+  description: '使用 BeatDesign 开源工作台及其 Genway 连接服务的条款。',
-## 3. BeatAPI 服务
+## 3. Genway 服务
-BeatDesign 可以连接 BeatAPI，完成图片、视频及其他受支持的生成工作流。BeatAPI 账户、API Key、credits、计费、文件、托管输出、日志、webhook 和模型访问属于独立的托管服务，并受 [BeatAPI 服务条款](https://beatapi.io/zh/terms-of-service)和 [BeatAPI 隐私政策](https://beatapi.io/zh/privacy-policy)约束。
+BeatDesign 可以连接独立的托管 API 服务 Genway（`api.genway.io`），完成图片和视频生成。Genway 账户、API Key、credits、计费、上传、托管输出和模型访问受 Genway 自身的政策和条款约束。
-本条款不替代 BeatAPI 服务条款。当您在 BeatDesign 中使用 BeatAPI API Key 时，本条款与适用的 BeatAPI 条款分别适用于对应服务。
+本条款不替代 Genway 自身的条款。当您在 BeatDesign 中使用 Genway API Key 时，本条款与适用的 Genway 条款分别适用于对应服务。
-当您确认生成时，BeatDesign 可能会把选定的输入内容和生成参数发送给 BeatAPI、您配置的存储服务，以及完成请求所需的上游模型提供方。您授权这些服务仅在提供相应工作流所需的范围内处理这些内容。
+当您确认生成时，BeatDesign 可能会把选定的输入内容和生成参数发送给 Genway、您配置的存储服务，以及完成请求所需的上游模型提供方。您授权这些服务仅在提供相应工作流所需的范围内处理这些内容。
```

## terms-of-service.ja.mdx

```diff
-  description: 'BeatDesignのオープンソースワークスペースとBeatAPIへの接続に関する利用条件。',
+  description: 'BeatDesignのオープンソースワークスペースとGenwayへの接続に関する利用条件。',
-## 3. BeatAPIサービス
+## 3. Genwayサービス
-BeatDesignは、画像、動画、その他対応する生成ワークフローのためにBeatAPIへ接続できます。BeatAPIのアカウント、APIキー、クレジット、請求、ファイル、ホスト型出力、ログ、Webhook、モデルへのアクセスは、[BeatAPI利用規約](https://beatapi.io/terms-of-service)と[BeatAPIプライバシーポリシー](https://beatapi.io/privacy-policy)が適用される別個のホスト型サービスです。
+BeatDesignは、画像と動画の生成のために、別個のホスト型APIサービスであるGenway（`api.genway.io`）へ接続できます。Genwayのアカウント、APIキー、クレジット、請求、アップロード、ホスト型出力、モデルへのアクセスには、Genway自身のポリシーと規約が適用されます。
-本規約はBeatAPI利用規約に代わるものではありません。BeatDesignからBeatAPI APIキーを使用する場合、それぞれのサービスについて本規約と該当するBeatAPIの規約が適用されます。
+本規約はGenway自身の規約に代わるものではありません。BeatDesignからGenway APIキーを使用する場合、それぞれのサービスについて本規約と該当するGenwayの規約が適用されます。
-生成を要求すると、BeatDesignは選択された入力と生成設定を、リクエストの実行に必要なBeatAPI、設定済みストレージ、上流モデルプロバイダーへ送信する場合があります。利用者は、要求したワークフローを提供するために必要な範囲に限り、その処理を許可します。
+生成を要求すると、BeatDesignは選択された入力と生成設定を、リクエストの実行に必要なGenway、設定済みストレージ、上流モデルプロバイダーへ送信する場合があります。利用者は、要求したワークフローを提供するために必要な範囲に限り、その処理を許可します。
```

