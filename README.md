# 个人 QQ 助手

Koishi 使用 QQ 官方机器人适配器接收单聊和群 @ 消息，采用双层权限设计，并以《星之卡比》角色口吻回复：
- **`.env` 信任群（`BOT_ALLOWED_GROUPS`）**：群内普通成员默认可直接 `@机器人` 纯聊、**发图识图**、触发 **Grok 原生联网**，以及使用 `/weather`、`/mmt`、`/mcmod`、`/parcel`；`/netping` 默认仅主人可用。
- **动态授权群（`/授权本群`）与普通白名单**：默认仅开放聊天和 `/忘记聊天`、`/ping`、`inspect`；其余功能（识图、联网、天气、摸摸头、模组、快递、测速）由主人通过 `/配置指令` 按需放开。
- **超级管理员（`BOT_OWNER_ID`）**：拥有完整管理权限，包括模型切换、权限与限额配置、群授权以及全部工具指令。

所有指令均支持 `/` 前缀（如 `/mmt 10001`）或不带前缀的中文别名（如 `摸摸头 10001`）。

| 在 QQ 中发送 | 权限 | 行为 |
| --- | --- | --- |
| 私聊或已授权群里 `@机器人` 发文字或图片 | 普通用户 / 主人 | 多模态识图 + 对话聊天（支持同频道引用图片），信任群默认开识图与 Grok 原生联网 |
| `/forget` / `忘记聊天` | 普通用户 / 主人 | 清除当前用户在当前会话中的本地聊天历史 |
| `/ping` / `inspect` | 仅主人 | 连通测试与查询自身/群组 ID |
| `/model-list`（`模型列表`）、`/model-current`（`当前模型`）、`/model-switch`（`切换模型`） | 仅主人 | 查看或切换个人模型预设 / 模型 ID，或恢复默认值 |
| `/bot-config`（`权限配置`）、`/bot-feature`（`配置指令`）、`/bot-limit`（`设置限额`） | 仅主人 | 查看权限与额度、开关动态群功能（`群聊\|识图\|联网\|天气\|摸摸头\|模组\|快递\|测速`）或调整每日限额 |
| `/group-allow`（`授权本群`）、`/group-revoke`（`取消授权本群`） | 仅主人（群内） | 动态将当前群加入或移出授权群白名单，无需改配置重启 |
| `/weather 杭州`（`天气 杭州`） | 信任群默认开放 / 其他群需放开 | 查询实时天气、气温、湿度与风力 |
| `/parcel [公司] 运单号`（`快递 [公司] 运单号`） | 信任群默认开放 / 其他群需放开 | 查询快递状态摘要（仅返回末四位与状态，支持省略公司自动识别） |
| `/mmt [@某人\|QQ号] [white\|black\|transparent]`（`摸摸头`） | 信任群默认开放 / 其他群需放开 | 省略目标摸自己，或 `@某人` / 填 QQ 号生成摸摸头 GIF 动图 |
| `/mcmod 关键词 [-s modrinth\|spigotmc] [-t mod\|plugin]`（`模组`） | 信任群默认开放 / 其他群需放开 | 搜索 Minecraft 模组或插件 |
| `/netping 域名或公网IP`（`测速`） | 默认仅主人（可放开） | 探测目标公网主机的 Ping 延迟 |

## 接入腾讯官方 QQ 机器人

1. 在 QQ 开放平台创建机器人，获取 **AppID** 和 **AppSecret**，确认应用已开通要测试的单聊或群 @ 场景。如果通过腾讯沙箱测试，先在平台添加测试成员或测试群。[腾讯接入文档](https://bot.q.qq.com/wiki/develop/api-v2/)
2. 在项目目录安装锁定依赖，并在首次配置时创建私有环境文件。项目已包含 `@koishijs/plugin-adapter-qq`。[Koishi QQ 适配器](https://koishi.chat/zh-CN/plugins/adapter/qq)

   ```bash
   pnpm install --frozen-lockfile
   test -e .env.local || install -m 600 .env.example .env.local
   ```

3. 编辑 `.env.local`，将 AppID 填入 `QQ_APP_ID`，AppSecret 填入 `QQ_APP_SECRET`。使用腾讯沙箱环境时设 `QQ_SANDBOX=true`，正式环境使用 `false`。运行 `pnpm dev`。Koishi 会换取访问凭证，通过出站 WebSocket 订阅单聊和群 @ 事件。开放平台如要求配置 IP 白名单，请填写运行 Koishi 的机器访问公网时的出口 IP。[腾讯鉴权说明](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/api-use.html) · [腾讯事件订阅](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/event-emit.html)
4. 用主号打开机器人的对话，发 `ping` 确认回复里有 `pong`，再发 `inspect`。把回复中的**平台名**和**用户 ID** 用英文冒号连接，写入 `BOT_OWNER_ID`（和 `BOT_ALLOWED_USERS`），例如 `qq:你的用户OpenID`。旧配置里的个人 QQ 号码需要换成这次查询的 ID。
5. 需要群聊时，可以直接在目标群里由主人发送 **@机器人 /授权本群**（即时生效并持久保存到 `data/bot-settings.json`，随时可用 **@机器人 /取消授权本群** 收回）；也可以发送 **@机器人 inspect** 获取群组 ID 后写入 `BOT_ALLOWED_GROUPS`（带 `qq:` 前缀，多个值用英文逗号分隔）。默认已开启授权群内普通成员 `@` 聊天，无需把每个群友都写进 `BOT_ALLOWED_USERS`。重启 Koishi 后可用主号发 `/weather 杭州` 或 `/权限配置` 验证授权。

等待平台凭据期间也可运行 `pnpm dev`。本地 Koishi 控制台通常在 `http://127.0.0.1:5140`，从控制台进入沙盒即可测试指令。沙盒业务指令使用该会话的 `inspect` 结果单独授权。

## 模型与酒馆角色

在 `.env.local` 或服务器环境里配置要使用的服务。单个服务填写 `AI_PROVIDER`（接口格式）、`AI_MODEL`、`AI_BASE_URL` 和密钥。基础地址由你指定，包含版本前缀，例如 `https://gateway.example/v1`。如果密钥已经保存在某个环境变量里，将它的**变量名**填入 `AI_KEY_ENV` 即可复用。

| 接口格式 | 请求路径 |
| --- | --- |
| `openai-compatible` | `/chat/completions` |
| `responses`（兼容原有的 `openai`、`grok`、`xai` 写法） | `/responses` |
| `gemini` | `/models/{模型ID}:generateContent` |

**通过 Amazon Bedrock 调用 Grok 的示例**（美国东部，使用 Bedrock API key 进行 Bearer 鉴权）。按账号已开通的区域和推理配置 ID 调整。AWS IAM Access Key / Secret Key 的 SigV4 签名属于另一种鉴权方式。[AWS Grok 模型与区域说明](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-xai-grok-4-7.html) · [Bedrock Chat Completions](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions.html)

```dotenv
AI_PROVIDER=openai-compatible
AI_BASE_URL=https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1
AI_MODEL=us.xai.grok-4.7
AI_API_KEY=你的Bedrock_API_key
```

第三方提供的 Grok 或 Gemini 如果使用 Chat Completions，沿用上例并替换地址、模型 ID 和密钥。如果提供 Gemini 原生接口，则用 `AI_PROVIDER=gemini` 及其基础地址，所有接口默认统一使用 `AI_API_KEY`（多网关场景仍可通过 `AI_KEY_ENV` 或预设里的 `keyEnv` 单独指定环境变量名）。保存后重启 Koishi，用已授权的 QQ 账号私聊发送 `用一句话介绍自己`。[Gemini 原生接口](https://ai.google.dev/api/generate-content) · [Gemini 的 OpenAI 兼容接口](https://ai.google.dev/gemini-api/docs/openai)

### 从 QQ 切换接口和模型

用本人主号私聊机器人发送 `inspect`，将该用户的 `qq:OpenID` 填入 `BOT_OWNER_ID`（主人会自动获得私聊与授权群的使用权限，同时建议也写入 `BOT_ALLOWED_USERS`）。管理权限仅绑定这一个 QQ 身份，`BOT_OWNER_ID` 留空即关闭管理指令。其他已授权用户继续使用 `AI_PROVIDER` 与 `AI_MODEL` 指定的默认模型。

重启 Koishi 后，发送 `模型列表`、`权限配置` 查看配置。可用 `切换模型 名称`、`切换模型 名称 模型ID`、`切换模型 默认` 切换模型；也可用 `配置指令 <群聊|天气|摸摸头|模组|测速> <开|关>` / `设置限额 20` 在线调整权限与普通用户每日聊天上限（配置保存在 `data/bot-settings.json`，重启后继续有效）。切换即时生效；下一次聊天只使用当前接口和模型的上下文。

要在多个网关间切换，可在私有环境文件中一次性定义命名预设。例如下面的 `bedrock` 预设通过 `keyEnv` 读取环境变量 `BEDROCK_API_KEY`，可改成你已经存放该服务密钥的变量名。每个预设独立指定基础地址。`AI_PROVIDER=bedrock` 可将这个预设设为默认，直接复用它的模型、地址和密钥配置。编辑预设后重启 Koishi，再发 `切换模型 bedrock`；同一个接口也可用 `切换模型 bedrock 其他模型ID` 指定其他模型。

```dotenv
AI_PRESETS='{"bedrock":{"provider":"openai-compatible","model":"us.xai.grok-4.7","baseUrl":"https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1","keyEnv":"BEDROCK_API_KEY"}}'
```

选择按机器人和用户保存到 Koishi 工作目录下的 `data/model-preferences/`，重启后继续有效。使用容器或切换生产发布目录时请挂载或复用这个目录。状态文件只保存预设名或厂商名以及手动指定的模型 ID。

“酒馆”按 SillyTavern 处理，本项目支持它的 **Character Card V2 JSON**。在酒馆的角色管理中编辑角色描述、性格、场景、开场白和示例对话，使用角色导出的 JSON 选项。默认使用[卡比角色卡](external/personal-bot/src/kirby.json)，已经编入发布包。若要换成其他角色，可指定单独的 JSON 文件。设置后重启即可；运行机器人时无需启动酒馆。[角色设计指南](https://docs.sillytavern.app/usage/core-concepts/characterdesign/) · [角色管理](https://docs.sillytavern.app/usage/characters/) · [示例角色卡](external/personal-bot/examples/qq-assistant.json)

```dotenv
BOT_PERSONA_FILE=external/personal-bot/examples/qq-assistant.json
```

生产环境把审核过的角色卡放在服务器私有目录并填写绝对路径。留空使用内置卡比。自定义私有角色卡应放在源码目录之外；内置卡的文字随产物分发。适配器仅提取上述角色文本与名字，把开场白和示例作为风格参考，替换 `{{char}}`、`{{user}}`；带未知模板的字段会跳过。PNG 卡、世界书、扩展脚本和整套提示词预设不在本次导入范围。角色内容会提交给模型，应当视为可被对话者探知的文本。

### 对话记忆与并发限制

私聊或在已授权的群里 @ 卡比，可以接着上一句话继续聊。卡比能参考你在当前频道与它的最近四轮对话。如果 QQ 适配器提供了引用的正文，也会带上同频道引用中的最多 512 个字符。成功执行的 `/weather`、`/mcmod`、`/netping` 及脱敏后的 `/parcel`（仅保留单号末四位，绝不向模型传完整运单号）查询结果也会记入本人当前会话记忆，方便接着展开对话。每个人的历史单独保存，私聊、群聊和不同模型的上下文彼此隔离。历史在内存保留 30 分钟；发送 `忘记聊天` 可清除自己在当前会话的历史。

普通用户共享最多 3 个并发业务请求（主人保留独立并发槽位）。每名用户同时最多一个请求，两次开始时间至少相隔 5 秒。满额时即时提示稍后再试。每次模型调用以及每次快递查询（含缓存命中）都计入每天共用的 100 次额度。额度按 UTC 日界重置，进程重启重新计数。每次模型请求最多 2048 个输出 token。

## 外部工具指令（UApiPro）

天气、快递、摸摸头 GIF、Minecraft 模组搜索和网络 Ping 均统一由 [UApiPro](https://uapis.cn/docs/introduction) 提供。使用前请在 `.env` / `.env.local` 或服务器环境变量中填写 `UAPI_API_KEY`（前往 [UApiPro 控制台](https://uapis.cn/console/api-keys) 获取），可选填写 `UAPI_BASE_URL` 覆盖基础 HTTPS 地址（默认 `https://uapis.cn`）。

- 所有外部工具均通过**显式指令**触发（支持 `/` 前缀或中文别名），普通聊天中提到城市或快递不会再模糊拦截。
- **图片识别与 Grok 原生联网**：直接发图或带图 `@机器人` 即可触发多模态识图（支持同频道引用图片，单次最多 2 张且限制 4 MiB 以内，历史记忆仅保留 `[图片]` 占位不存原图）；在 `grok` / `responses` 协议下开启联网后会自动启用原生 `web_search`（若模型/网关不支持则自动回退普通聊天）。
- **摸摸头（`/mmt`）三种写法**：不传目标默认摸发送者自己；`/mmt @某人` 在 QQ 推送了对方 `OpenID` 时通过官方头像地址生成；若 QQ 群把 `@` 裁剪成纯文本昵称，可改用 `/mmt 对方QQ号`（支持 `white`/`black`/`transparent` 背景）。
- **权限说明**：`.env` 中 `BOT_ALLOWED_GROUPS` 指定的信任群默认开放聊天、识图、联网、天气、摸摸头、MC 模组和快递查询；通过 `/授权本群` 加入的其他群默认仅开放聊天，可由主人发送 `/配置指令 <识图|联网|天气|摸摸头|模组|快递|测速> 开` 单独放开。`/netping` 测速默认仅主人可用。
- **安全与隐私**：UApiPro 密钥始终通过 `Authorization: Bearer` 请求头发送，不进入 URL；快递仅返回单号末四位与状态摘要，顺丰/中通等需手机号验证的承运商不予查询；`/netping` 会在本地提前拦截 `localhost` 及内网/保留 IP 地址。所有工具调用均计入每日 100 次共用额度。

## 构建产物并上传服务器

本地运行以下命令。发布脚本使用明确的文件清单，仅包含编译后的业务代码、运行清单、pnpm 工作区配置与锁文件、专用生产配置。生产配置加载业务插件、身份查询和 HTTP 客户端，填好两项 QQ 凭据后启用官方适配器。发布包排除管理控制台、私有环境文件、日志、数据库和本机依赖。

```bash
pnpm test
pnpm run release
tar -tzf release/qq-bot.tar.gz
```

只上传 `release/qq-bot.tar.gz`。例如传到普通服务账号的家目录后，在**新的空版本目录**解压，在服务器系统和 CPU 架构上安装锁定的依赖。服务器需安装兼容的 Node 与 pnpm，项目在 Node 26 与 pnpm 12 验证。

```bash
tar -xzf ~/qq-bot.tar.gz
pnpm install --frozen-lockfile
```

在服务器上的私有目录独立创建生产环境文件，权限设为 600。用普通账号启动，例如 `node --env-file=/私有目录/qq-bot.env node_modules/koishi/bin.js start`（Node 26）。也可以用 systemd 的 `EnvironmentFile=` 与 `pnpm start`，将 `WorkingDirectory` 指向解压目录。先安装依赖再给运行进程注入密钥，避免安装脚本继承生产凭据。生产环境不需要开放 Koishi 入站端口。保留上一版解压目录即可切换代码回滚。

## Docker 生产部署

项目根目录已提供生产多阶段 [Dockerfile](Dockerfile)、[docker-compose.yml](docker-compose.yml) 与 [.dockerignore](.dockerignore)（基于 `deploy/koishi.yml`，无控制台、不暴露入站端口、以非 root `node` 用户（`uid=1000`）和只读根文件系统运行，并持久化挂载 `./data`）。

在服务器上准备运行目录（如 `~/qq-bot`），创建权限 `600` 的 `.env` 和数据目录：

```bash
mkdir -p ~/qq-bot/data
install -m 600 /dev/null ~/qq-bot/.env   # 填入生产环境变量
```

- **方式 A（服务器构建）**：将项目源码（不含 `.env`、`data/`、`node_modules/`）传到 `~/qq-bot` 后执行：

  ```bash
  sudo docker compose up -d --build
  ```

- **方式 B（本地构建镜像上传，服务器不放源码）**：在本地按服务器 `linux/amd64` 架构打包并导入服务器：

  ```bash
  # 本地构建并导出
  docker build --platform linux/amd64 -t persona-bot:latest .
  docker save persona-bot:latest | gzip > persona-bot-amd64.tar.gz

  # 服务器导入并启动（需在 ~/qq-bot 放好 docker-compose.yml、.env 和 data/）
  gunzip -c persona-bot-amd64.tar.gz | sudo docker load
  sudo docker compose up -d --no-build
  ```

密钥只填写在受限文件或服务器密钥管理工具中。不要通过 QQ、角色卡、截图、控制台调试日志或 Git 传递密钥。若密钥曾进入代码仓库或上传包，到供应商后台撤销并重签。
