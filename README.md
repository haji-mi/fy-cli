# fy-cli

会话式 AI 翻译命令行工具，默认通过项目在线 API 使用 NVIDIA Build / NIM，也支持使用个人 NVIDIA Key 直连。像用 Claude Code 一样用翻译：运行 `fy` 进入会话，直接输入文本即可翻译，用自然语言继续修改。

首版专注翻译，不做通用聊天、Shell Agent 或多 Provider 平台。阶段二已支持文件翻译、长文本切分、内容保护、术语表、文体预设、有界并发、断点续跑、二次审校和质量报告。

## 安装

直接安装 GitHub 上的最新版本：

```bash
npm install -g https://github.com/haji-mi/fy-cli/archive/refs/heads/master.tar.gz
```

要求 Node.js >= 20.11（推荐 Node 24）。

## API 模式

默认使用本项目的在线翻译 API，NVIDIA Key 由服务端管理，本地无需配置密钥。

可选：设置 `NVIDIA_API_KEY` 后，CLI 会改为直连 NVIDIA Build / NIM：

1. 打开 <https://build.nvidia.com>，进入任意模型页面点击 **Get API Key**。
2. 设置环境变量：

```bash
# Git Bash / macOS / Linux
export NVIDIA_API_KEY="nvapi-..."

# PowerShell（当前窗口）
$env:NVIDIA_API_KEY = "nvapi-..."

# Windows 永久生效（需重开终端）
setx NVIDIA_API_KEY "nvapi-..."
```

首次运行 `fy` 会直接进入翻译会话；直连 NVIDIA 时会拉取模型目录、引导搜索并选择模型、探测可用性、设置默认目标语言。

## 使用

```bash
fy                          # 进入交互会话
fy "把这段话翻译成中文"      # 执行首条指令，然后留在会话
fy -p "把 Hello 翻译成中文"  # 一次性输出，供脚本使用
echo "Hello" | fy -p -t zh  # 管道模式
fy -i README.md -t en       # 翻译文件，默认另存为 README.en.md
fy @doc.md -o doc.en.md --glossary glossary.json --preset formal --review --report report.json
fy -i long.txt --concurrency 3 --chunk-chars 4000 --resume
```

交互示例：

```text
$ fy

fy · NVIDIA AI 翻译
模型：qwen/xxx · 默认翻译成中文
输入 /help 查看帮助

> Hello, how are you?
你好，最近怎么样？

> 再正式一点
您好，请问您近况如何？

> 改成英文
Hello, how have you been?

> 以后默认翻译成英文
已将默认目标语言设为英文（后续会话生效）
```

### 自然语言指令

| 说法 | 效果 |
| --- | --- |
| 直接输入文本 | 翻译成当前目标语言 |
| `翻译成日语` / `改成英文` | 切换本次会话目标语言，并重译上一段 |
| `从日语翻译成中文` | 同时指定源语言与目标语言 |
| `源语言是日语` / `源语言设为自动` | 修改源语言 |
| `再正式一点` / `更口语化一些` | 调整文体并重译上一段 |
| `直译一点` / `意译一点` | 调整直译程度 |
| `润色一下` / `换个说法` | 基于上一版译文修改 |
| `重新翻译` / `重新翻译成英文` | 重译上一段原文 |
| `保留代码和变量名不翻译` | 添加保留规则 |
| `以后默认翻译成英文` | 持久修改默认目标语言 |
| `@文件路径` | 翻译文件并另存，可叠加 `翻译成日语` 等指令 |

无明确指令时，输入一律视为待翻译文本。多行粘贴会合并为一次请求。

### 斜杠命令

斜杠命令只管理程序状态，不消耗翻译请求。

| 命令 | 用途 |
| --- | --- |
| `/model` | 搜索、选择并测试模型 |
| `/model refresh` | 强制刷新模型目录后选择 |
| `/model test` | 重新测试当前模型 |
| `/preset` | 列出文体预设 |
| `/preset <名称>` | 应用文体预设 |
| `/preset save <名称>` | 将当前文体保存为自定义预设 |
| `/status` | 查看模型、语言、文体与连接状态 |
| `/clear` | 清空当前会话上下文 |
| `/help` | 查看自然语言示例与命令 |
| `/exit` | 退出（Ctrl+D 同样退出） |

请求进行中按 Ctrl+C 取消当前请求；空闲时连按两次 Ctrl+C 退出。

### 启动参数

| 参数 | 说明 |
| --- | --- |
| `-p, --print` | 非交互模式，输出译文后退出 |
| `-t, --to <language>` | 目标语言，支持名称或代码（`日语` / `ja`） |
| `-f, --from <language>` | 源语言，默认 `auto` |
| `-m, --model <id>` | 指定模型 ID |
| `--base-url <url>` | 覆盖 NVIDIA API 基地址 |
| `--timeout <ms>` | 单次请求超时，默认 120000 |
| `--refresh-models` | 强制刷新模型目录缓存 |
| `-i, --input <file>` | 输入文件，也可用 `@文件路径` |
| `-o, --output <file>` | 输出文件，默认 `<原名>.<目标语言><扩展名>` |
| `--glossary <file>` | 术语表 JSON |
| `--preset <name>` | 文体预设：`formal` / `casual` / `literal` / `natural` / `concise` 或自定义预设 |
| `--concurrency <n>` | 文件翻译并发数，1–8，默认 3 |
| `--chunk-chars <n>` | 长文本分片字符预算，默认 4000 |
| `--resume` | 从输出文件旁的检查点断点续跑 |
| `--review` | 翻译完成后进行二次审校 |
| `--report <file>` | 写入 JSON 质量报告 |
| `--overwrite` | 明确确认覆盖已存在的输出文件 |

`-t` / `-f` / `-m` 只作用于本次调用，不会改写已保存的默认值；要持久修改请在会话里说“以后默认翻译成 X”。

## 模型选择

采用「动态目录 → 交互筛选 → 主动探测 → 缓存结果」：

- 目录来自 `GET /v1/models`，缓存 24 小时，可用 `/model refresh` 手动刷新。
- 不维护硬编码模型名单，也不按名称武断判断是否支持翻译。
- 选中模型后发送固定短句探测：是否有权限、是否返回有效文本、是否遵循目标语言、是否只输出译文。
- 状态分为 `已验证` / `未验证` / `当前不可用` / `已失效`。
- 不会自动遍历探测全部模型；默认模型失效时明确提示，不静默切换。
- 探测通过只代表基本可用，不代表翻译质量排名。

## 翻译质量

- 原文以 `<source_text>` 标签包裹并作为数据处理，降低原文指令干扰任务的风险。
- 明确源语言、目标语言、文体与保留规则；默认低温采样。
- 要求模型仅输出译文，并自动移除多余的说明前缀、引号或代码块包裹（会在 stderr 提示）。
- 保留换行、数字、URL、代码、变量与占位符。
- 检查空响应、异常冗长与明显截断。
- 保存最近 6 轮会话用于上下文修改，`/clear` 立即清除。

## 文件翻译与长文本

- 用 `-i <文件>` 或 `@文件路径` 显式引入文件；程序只读取你明确指定的文件。
- 默认另存为 `<原名>.<目标语言><扩展名>`，不会覆盖原文件。输出已存在时，交互终端会询问，非交互环境必须显式加 `--overwrite`。
- 长文本按段落、句子和字符预算无损切分；默认预算 4000 字符，可用 `--chunk-chars` 调整。
- 文件翻译使用有界并发（默认 3，可用 `--concurrency` 调整为 1–8），完成后按原顺序合并。
- 每个分片独立进行网络重试和格式重试；失败后检查点保留在 `<输出文件>.fy-state.json`，加 `--resume` 可只翻译未完成分片。
- 二次审校用 `--review` 开启；术语表用 `--glossary` 引入；质量报告用 `--report` 输出 JSON。

术语表示例：

```json
{
  "API": "接口",
  "cache": "缓存",
  "idempotent": "幂等"
}
```

也支持数组格式：

```json
[{ "source": "API", "target": "接口" }]
```

质量报告包含：分片数、续跑数、并发数、耗时、成功率、受保护内容/数字/URL/占位符/Markdown 保留情况、行数与段落数，以及每个分片的延迟和警告。

## 隐私与安全

- 默认模式会将原文发送至本项目在线 API，由服务端转发至 NVIDIA；直连模式会直接发送至 NVIDIA。
- 个人 API Key、请求头与错误信息全部脱敏；日志和缓存不包含密钥。
- 默认无遥测，不记录翻译正文，翻译内容缓存默认关闭。
- 使用 `--resume` 时，用户主动开启的检查点会保存已完成分片的译文，以便断点续跑；成功后检查点自动删除。
- 不执行 Shell，不访问未显式提供的文件。
- 配置与缓存写入采用原子写入。

## 文件位置

| 路径 | 内容 |
| --- | --- |
| `~/.fy-cli/config.json` | 非敏感偏好：模型、语言、文体、保留规则 |
| `~/.fy-cli/cache/models.json` | 模型目录缓存（24 小时） |
| `~/.fy-cli/cache/probes.json` | 模型探测结果 |
| `<输出文件>.fy-state.json` | 文件翻译断点检查点（仅 `--resume` 流程使用，成功后删除） |

可用 `FY_CLI_HOME` 覆盖整个目录，`FY_CLI_PROJECT_API_URL` 覆盖项目在线 API 地址，`FY_CLI_BASE_URL` 覆盖 NVIDIA 直连地址，`FY_CLI_TIMEOUT_MS` 覆盖超时，`NO_COLOR=1` 关闭颜色。

## 输出与退出码

`stdout` 只输出译文，进度、提示与错误全部写 `stderr`，因此管道结果干净。

| 退出码 | 含义 |
| --- | --- |
| 0 | 成功 |
| 1 | 未预期错误 |
| 2 | 用法或配置问题（缺少密钥、缺少模型、参数无效） |
| 3 | 鉴权失败（401 / 403） |
| 4 | 限流且重试耗尽（429） |
| 5 | 网络错误或超时 |
| 6 | 模型不存在或已失效（404） |
| 7 | 接口响应异常或空响应 |
| 130 | 用户取消 |

网络错误、429、5xx 使用指数退避加随机抖动重试，并遵守 `Retry-After`；400、401、403 不盲目重试。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 提示缺少 `NVIDIA_API_KEY` | 按上文设置环境变量后重开终端 |
| 401 / 403 | 密钥失效或账号无权调用该模型，重新获取密钥或 `/model` 换模型 |
| 404 | 模型已下线，`/model refresh` 后重新选择 |
| 429 | 触发限流，稍后重试或更换模型 |
| 译文为空 / 被截断 | `/model test` 检查模型，或换模型、分段翻译 |
| 输出文件已存在 | 换一个 `-o` 路径，或显式加 `--overwrite` |
| 分片失败 | 修复网络或模型问题后，加 `--resume` 从检查点继续 |
| 术语不一致 | 用 `--glossary` 提供统一译法，并开启 `--review` 二次审校 |
| 非交互环境无法选择模型 | 用 `-m <模型ID>` 指定，或先在终端运行 `fy` 完成配置 |
| 响应不是有效 JSON | 检查代理或网关是否拦截，确认 `FY_CLI_BASE_URL` |

## 开发

```bash
npm install
npm run typecheck   # 类型检查
npm run build       # tsup 打包到 dist
npm test            # Vitest（真实 API 测试默认跳过）
npm run smoke       # npm pack + 临时安装 + 运行冒烟
npm run verify      # 以上全部
```

真实 API 测试需显式开启，不进入普通 CI：

```bash
FY_LIVE_TEST=1 NVIDIA_API_KEY=nvapi-... npm test
# 可选：FY_LIVE_MODEL=<模型ID> 指定评测模型
```

## 交付状态

- **阶段一 · 薄 MVP：已完成**（REPL、自然语言翻译、多轮修订、首次引导、动态模型选择与探测、配置缓存、`-p`、重试与测试）。
- **阶段二 · 实用 V1：已完成**（`@文件`、长文本切分、Markdown/代码/HTML/占位符保护、术语表、文体预设、分片并发、断点续跑、二次审校与质量报告）。
- **阶段三 · 发布硬化：部分完成**（GitHub 安装、项目在线 API、打包与安装冒烟已验证；三系统 CI 与自动发布未做）。

详见 [PLAN.md](./PLAN.md)。

## 比赛演示站

`site/` 目录包含 2026 Qoder 高校创造力大赛 StudyHack 赛道的在线终端演示：

- 静态前端在 `site/` 根目录：`index.html`、`styles.css`、`app.js`。
- `site/functions/index.ts` 是同源 `app` Edge Function，负责调用 NVIDIA NIM，密钥只放在 Qoder Sites Secret。
- `node site/build.mjs` 生成 `site/dist` 发布产物。
- `node site/dev/serve.mjs` 启动本地预览（默认 <http://127.0.0.1:4175>）；未设置 `NVIDIA_API_KEY` 时使用本地模拟译文。
- `node --experimental-strip-types site/dev/check-function.mjs` 检查 Function 的健康检查、翻译和错误映射。

参赛材料在 `submission/`：作品介绍、演示脚本和演示截图。

## 许可

本软件为专有软件，保留所有权利。允许通过 npm 安装和使用，但不提供源代码，也不授予修改、再分发或反向工程的权利。