# fy-cli

会话式 AI 翻译命令行工具（终端里的轻量翻译工作台）：打开终端输入 `fy`，自动检测模型连通性并选用最快模型，进入默认「中⇄英」自动互译会话。**不带 `/` 的输入一律直接翻译，加 `/` 给程序下指令**，原文与译文、不同轮次之间清晰分区。

> **重要说明（默认引导使用你自己的 NVIDIA API Key）**：本项目**不内置**任何作者的私人 API Key，也不经过第三方中转代理。默认引导你免费申请并使用自己的 **NVIDIA Build / NIM API**，同时也支持一键自动适配本地多内核离线推理（LM Studio、llama.cpp / llama-server、Ollama、vLLM、SGLang、LocalAI、Jan、TabbyAPI、Xinference）或自定义任意 OpenAI 兼容供应商（DeepSeek、OpenAI、硅基流动、OpenRouter 等）。

---

## 一、环境依赖（纯新电脑从零开始）

如果你是一台全新的电脑，只需安装 **1 个前置软件**：

| 依赖项 | 最低要求 | 说明 |
| --- | --- | --- |
| **Node.js** | `>= 20.11.0`（推荐 22 / 24 LTS） | 安装 Node.js 时会自动附带 `npm` 命令 |
| Git | **不需要** | 使用下方 GitHub 压缩包方式安装，无需额外装 Git |

### 1.1 检查电脑是否已经装过 Node.js

- **Windows**：按 `Win + X`，点击 **终端**（或搜索打开 **PowerShell**）
- **macOS**：按 `Cmd + 空格`，搜索打开 **终端（Terminal）**
- **Linux**：打开系统终端

输入下面两条命令并回车：

```bash
node -v
npm -v
```

如果输出类似 `v22.x.x`（版本号 `>= 20.11`）和 `10.x.x`，说明环境已就绪，可以直接跳到 **[二、安装 fy-cli](#二安装-fy-cli)**。

### 1.2 纯新电脑安装 Node.js

#### Windows（二选一）

- **方式 A（推荐小白，图形化安装包）**：
  1. 打开 Node.js 官网：<https://nodejs.org/>
  2. 点击下载 **LTS（长期支持版）** 的 `.msi` 安装包；
  3. 双击运行，一路点击 **Next（下一步）** 保持默认选项完成安装；
  4. **关闭并重新打开**终端，输入 `node -v` 看到版本号即成功。
- **方式 B（命令行一行装）**：
  ```powershell
  winget install OpenJS.NodeJS.LTS
  ```
  安装完成后**重开终端**，运行 `node -v` 确认。

#### macOS（二选一）

- **方式 A（图形化安装包）**：打开 <https://nodejs.org/> 下载 **LTS** 版本的 `.pkg` 安装包，双击完成安装后重开终端。
- **方式 B（Homebrew）**：
  ```bash
  brew install node
  ```

#### Linux（Ubuntu / Debian 示例）

```bash
# 推荐使用 nvm 安装 Node.js 22 LTS
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
source ~/.bashrc
nvm install 22
node -v
```

---

## 二、安装 fy-cli

在终端执行这一行命令（直接从 GitHub 安装最新版本，不需要 Git）：

```bash
npm install -g https://github.com/haji-mi/fy-cli/archive/refs/heads/master.tar.gz
```

安装完成后验证是否成功：

```bash
fy --version
```

看到版本号（如 `0.6.0`）即表示安装成功！

### 安装常见小白排坑

- **Windows PowerShell 提示「无法加载文件 `fy.ps1`，因为在此系统上禁止运行脚本」**：
  在 PowerShell 中执行一次下面这行命令即可放行当前用户的本地脚本，然后再运行 `fy --version`：
  ```powershell
  Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
  ```
- **macOS / Linux 提示权限不足（`EACCES`）**：
  给全局安装命令前加 `sudo`，或改用 `nvm` 管理的 Node.js：
  ```bash
  sudo npm install -g https://github.com/haji-mi/fy-cli/archive/refs/heads/master.tar.gz
  ```
- **下载 GitHub 压缩包超时**：
  如本机开启了代理，确认终端已配置 `HTTP_PROXY` / `HTTPS_PROXY` 环境变量后再重试。

---

## 三、配置 API（默认推荐 NVIDIA Build，支持自定义供应商）

### 3.1 默认推荐：3 步免费领取个人 NVIDIA API Key

1. 打开 NVIDIA Build 官网：<https://build.nvidia.com> 并免费注册 / 登录账号；
2. 任选一个对话模型页面，点击右上角 **Get API Key** 生成密钥（以 `nvapi-` 开头）；
3. 按下方任一方式填入密钥即可使用：

#### 方式 1：直接启动 `fy` 按提示粘贴（最简单，小白推荐）

```bash
fy
```

未配置环境变量时，程序会自动引导你：**直接回车选择默认的 NVIDIA Build / NIM**，粘贴你的 `nvapi-...` 密钥（输入自动隐藏，不写磁盘）即可开始翻译，并在屏幕上附上“永久配置环境变量”的一键复制命令。

#### 方式 2：配置为系统环境变量（配一次，以后每次敲 `fy` 直接进）

**Windows PowerShell：**

```powershell
# 仅当前终端窗口有效
$env:NVIDIA_API_KEY = "nvapi-你的密钥"

# 永久生效（执行后需关闭并重新打开终端）
setx NVIDIA_API_KEY "nvapi-你的密钥"
```

**macOS / Linux：**

```bash
# 仅当前终端窗口有效
export NVIDIA_API_KEY="nvapi-你的密钥"

# 永久生效（macOS 默认 ~/.zshrc，Linux 常用 ~/.bashrc）
echo 'export NVIDIA_API_KEY="nvapi-你的密钥"' >> ~/.zshrc
source ~/.zshrc
```

### 3.2 可选：使用其他内置供应商或自定义供应商

除默认推荐的 **NVIDIA Build / NIM** 外，你也可以随时切换以下内置供应商或接入任意 OpenAI 兼容自定义接口：

| 供应商 ID (`--provider`) | 名称 | 默认 Base URL | 对应环境变量 | 说明 |
| --- | --- | --- | --- | --- |
| `nvidia` | **NVIDIA Build / NIM（默认推荐）** | `https://integrate.api.nvidia.com/v1` | `NVIDIA_API_KEY` | 免费注册领 Key：<https://build.nvidia.com> |
| `deepseek` | DeepSeek | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` | 中英互译质量优秀：<https://platform.deepseek.com> |
| `openai` | OpenAI | `https://api.openai.com/v1` | `OPENAI_API_KEY` | 官方接口：<https://platform.openai.com/api-keys> |
| `siliconflow` | 硅基流动 SiliconFlow | `https://api.siliconflow.cn/v1` | `SILICONFLOW_API_KEY` | 国内直连稳定：<https://cloud.siliconflow.cn> |
| `openrouter` | OpenRouter | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | 聚合全球主流模型：<https://openrouter.ai/keys> |
| `local`（别名 `hy`/`hymt`） | **本地推理自动适配（多内核）** | 自动扫描本机运行中内核 / `FY_LOCAL_URL` | 免 Key | 自动探测 LM Studio / llama.cpp / Ollama / vLLM / SGLang / Jan / TabbyAPI / Xinference，未启动时自动拉起 LM Studio 或 `llama-server` |
| `llamacpp`（别名 `llama.cpp`/`llama`/`gguf`） | **llama.cpp / llama-server（本地 GGUF）** | `http://127.0.0.1:8080/v1`（自动兼容 `8081` 与 `/props`） | 免 Key | 连接运行中 `llama-server`，或用 `--gguf <模型.gguf>` 自动托管启停；自动剥离 `<think>` 思考块 |
| `lmstudio`（别名 `lms`） | **LM Studio（本地 HY-MT / GGUF）** | 自动探测（默认 `1234`/`1235`） | 免 Key | 自动拉起本地 LM Studio 并加载 `hy-mt3-1.8b` 等 GGUF 模型，启用腾讯 HY-MT 原生提示词 |
| `ollama` | Ollama（本地模型） | `http://127.0.0.1:11434/v1`（支持 `OLLAMA_HOST`） | 免 Key | 本地离线运行：<https://ollama.com> |
| `vllm`（别名 `localai`） | vLLM / LocalAI（本地服务） | `http://127.0.0.1:8000/v1` | 免 Key | 本地高吞吐 OpenAI 兼容服务；另内置 `sglang`（30000）、`jan`（1337）、`tabby`（5000）、`xinference`（9997） |
| `custom` | **自定义供应商** | 任意 OpenAI 兼容地址 | `FY_BASE_URL` + `FY_API_KEY` | 接入任意第三方中转 / 自建网关 / OneAPI |

#### 自定义 OpenAI 兼容供应商配置方式

只要你的服务支持标准 OpenAI `/v1/models` 与 `/v1/chat/completions` 接口，都可以通过以下任一方式接入：

- **通过环境变量（推荐）**：
  ```powershell
  # Windows PowerShell（永久生效，需重开终端）
  setx FY_PROVIDER "custom"
  setx FY_BASE_URL "https://your-api.example.com/v1"
  setx FY_API_KEY "sk-你的密钥"
  ```
  ```bash
  # macOS / Linux
  export FY_PROVIDER="custom"
  export FY_BASE_URL="https://your-api.example.com/v1"
  export FY_API_KEY="sk-你的密钥"
  ```
- **通过启动参数临时指定**：
  ```bash
  # 一键自动适配本机推理内核（自动发现 LM Studio / llama.cpp / Ollama / vLLM / SGLang 等，免 Key 离线）：
  fy --local
  fy --local -p "Hello, how are you?"

  # 一键优先桥接本地 HY-MT 翻译模型（不限 LM Studio 或 llama.cpp / Ollama）：
  fy --hy
  fy --hy -i paper.md -t zh --bilingual

  # 直接托管加载本地 GGUF 模型（自动拉起 llama-server，翻译结束后自动释放进程）：
  fy --gguf D:\Model\tencent\Hy-MT3-1.8B-GGUF\Hy-MT3-1.8B-Q8_0.gguf -p "Hello, world!"

  # 指定特定本地内核或自定义供应商：
  fy --provider llamacpp
  fy --provider ollama
  fy --provider vllm
  fy --provider sglang
  fy --provider custom --base-url https://your-api.example.com/v1 --api-key sk-xxx
  ```
- **在会话中随时切换供应商**：
  直接输入 `/provider` 即可交互选择或自定义新供应商，并自动重新检测新供应商下的可连通模型；输入 `/provider list` 可查看所有内置供应商预设。

---

## 四、日常使用

### 4.1 交互会话（推荐）

直接输入 `fy` 启动：
- 每次启动均为**全新纯会话态**：自动清屏、清理遗留旧缓存，不沿用历史状态；
- 当本机检测到运行中的本地推理内核（`llama.cpp` / `LM Studio` / `Ollama` / `vLLM` / `SGLang` 等）或已安装的本地运行时，与已配置 Key 的云端供应商并存时，直接输入 `fy` 会先弹出**极简 1 步选择菜单**（直接回车默认进入第 1 项本地离线引擎，`↓` 回车切云端，免重复输入 Key）；
- 启动时自动跳过非对话模型（embedding / audio / image / guard 等），优先并发探测主流对话模型并执行双向复核；配置 `FY_MODEL` 或 `-m` 时直连探测单模型实现秒开；
- 交互会话支持 **SSE 实时流式输出**、**斜杠命令 Tab 自动补全**、**`"""` 多行输入模式** 与 **跨段滑动上下文**（自动参考最近 2 轮以保持术语和人名一致）；
- **黄金交互规则**：
  - **不带 `/`**（除独立 `@文件路径` 外）：**一律直接当作待翻译正文**，正文里的 `@alice`、`@Component`、`@scope/pkg` 等均不会被误判；
  - **以 `/` 开头**：给程序下指令。

```text
$ fy

fy · AI 翻译（DeepSeek）
模型：deepseek-chat（240ms） · 可用模型 2 个 · 当前方向：中英自动互译（中⇄英）
全新会话状态 · 不带 / 直接翻译，加 / 下指令（/汉译英、/英译汉、/中英互译、/provider、/uninstall、/help）
────────────────────────────────────────────────────────────────

[中⇄英] > Hello, how are you?
┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄
▸ 译文（英→中）
你好，最近怎么样？
────────────────────────────────────────────────────────────────

[中⇄英] > 今天天气很好，我想喝一杯茶。
┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄
▸ 译文（中→英）
The weather is nice today, and I would like a cup of tea.
────────────────────────────────────────────────────────────────

[中⇄英] > /汉译英
已切换翻译方向：中文 → 英文
────────────────────────────────────────────────────────────────

[中→英] > 汉译英
┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄
▸ 译文（中→英）
Chinese to English
────────────────────────────────────────────────────────────────
```

### 4.2 常用斜杠指令

| 指令 | 效果 |
| --- | --- |
| `/汉译英` / `/英译汉` / `/中译英` / `/zh-en` / `/en-zh` | 锁定单向翻译方向（也支持 `/日译中`、`/中译日` 等） |
| `/中英互译` / `/自动互译` / `/自动` / `/中日互译` / `/zh<->en` | 切回双向自动互译模式 |
| `/反过来` / `/对调` / `/swap` | 一键反转当前源语言与目标语言 |
| `/英文` / `/中文` / `/日语` / `/to <语言>` | 快捷切换目标语言（`/to auto` 切回中英自动互译） |
| `/lang [方向]` | 查看或切换方向（如 `/lang auto`、`/lang zh-en`、`/lang zh<->ja`） |
| `/汉译英：今天天气真好` / `/翻译成日语：Hello` | 单次按指定方向翻译冒号后的文本 |
| `/再正式一点` / `/口语化` / `/直译` / `/意译` / `/简洁` | 调整文体并重译上一段 |
| `/润色` / `/换个说法` | 基于上一版译文修改 |
| `/重译` / `/重新翻译成英文` | 重译上一段原文 |
| `/保留代码和变量名不翻译` | 添加保留规则 |
| `/model` / `/model <关键词>` / `/model refresh` / `/model test` | 统一模型选择面板（同列表切本地多内核与云端）/ 按关键词一步直切 / 全量重测 / 重测当前模型 |
| `/local`（或 `/hy`）/ `/llamacpp` / `/lmstudio` / `/ollama` / `/vllm` / `/sglang` / `/nvidia` / `/deepseek` | 一行直切任意本地推理内核或云端供应商（自动复用环境变量/本会话密钥，免重复输入） |
| `/provider [名称]` / `/provider list` | 交互或一行切换供应商（如 `/provider nvidia`）/ 查看预设列表 |
| `/preset` / `/preset <名称>` / `/preset save <名称>` | 列出、应用或保存本次会话文体预设 |
| `/copy` / `/cp` | 复制最新一条译文到系统剪贴板 |
| `/context [on\|off]` | 查看或开关跨段滑动上下文（默认开启，携带最近 2 轮参考） |
| `/file <路径> [方向指令]` | 显式翻译本地文件（如 `/file README.md /翻译成英文`） |
| `"""`（单独一行） | 进入/提交多行输入模式（可安全粘贴含 `/` 开头的多行正文） |
| `/status` | 查看供应商、模型、方向、文体与可连通模型数量 |
| `/clear` | 清空当前会话上下文 |
| `/update` / `/更新` | 检查并自动更新到最新版本（支持 `/update check`、`/update --force`） |
| `/uninstall` | 清理本地残留缓存并查看完整卸载方式 |
| `/help` / `/exit` | 查看帮助 / 退出（请求中按 `Ctrl+C` 取消，空闲连按两次退出） |

### 4.3 命令行一次性翻译、管道与文件翻译

```bash
# 一次性输出（适合脚本，stdout 仅包含译文）
fy -p "Hello, world" -t zh -m deepseek-chat

# 管道模式
echo "Hello, world" | fy -p -t zh -m deepseek-chat

# 剪贴板直连（读取剪贴板翻译，输出并自动写回剪贴板）
fy --clip -m deepseek-chat

# 翻译文件（默认另存为 README.en.md，自动保护代码块/URL/HTML/LaTeX 公式与 Frontmatter）
fy -i README.md -t en -m deepseek-chat

# 双语对照导出（生成 paper.bilingual.zh.md，原文引用块 + 译文交替排版）
fy -i paper.md -t zh -m deepseek-chat --bilingual

# 进阶：术语表 + 正式文体 + 分片二次审校 + 质量报告 + 断点续跑
fy @doc.md -o doc.en.md -m deepseek-chat --glossary glossary.json --preset formal --review --report report.json
fy -i long.txt -m deepseek-chat --concurrency 3 --chunk-chars 4000 --resume
```

### 4.4 启动参数速查

| 参数 | 说明 |
| --- | --- |
| `--provider <name>` | 指定供应商：`nvidia` / `deepseek` / `openai` / `siliconflow` / `openrouter` / `local` / `llamacpp` / `lmstudio` / `ollama` / `vllm` / `sglang` / `jan` / `tabby` / `xinference` / `custom` |
| `--local` | 一键自动适配本机推理内核（优先连运行中内核，未启动则自动拉起 LM Studio 或 `llama-server`） |
| `--gguf <file>` | 直接通过 `llama.cpp`（`llama-server`）托管加载指定本地 `.gguf` 模型并在退出时自动清理进程 |
| `--hy` | 一键桥接本地 HY-MT 翻译模型（自动适配 LM Studio / llama.cpp / Ollama 等本地内核） |
| `--base-url <url>` | 指定自定义 OpenAI 兼容 API 基地址 |
| `--api-key <key>` | 单次传入 API Key（不落盘；注意命令行参数可能留在 Shell 历史，建议优先使用环境变量） |
| `-m, --model <id>` | 指定模型 ID（也可配 `FY_MODEL` 实现直连秒开） |
| `-t, --to <language>` | 目标语言（如 `日语` / `ja` / `en` / `zh`） |
| `-f, --from <language>` | 源语言（默认 `auto`） |
| `-p, --print` | 非交互模式，输出译文后退出 |
| `--clip` | 读取系统剪贴板文本翻译，输出并自动写回剪贴板 |
| `-i, --input <file>` | 输入文件（也可用 `@文件路径` 或会话内 `/file <路径>`） |
| `-o, --output <file>` | 输出文件（默认 `<原名>.<目标语言><扩展名>`；双语模式为 `<原名>.bilingual.<目标语言><扩展名>`） |
| `--glossary <file>` | 术语表 JSON 文件 |
| `--preset <name>` | 文体预设：`formal` / `casual` / `literal` / `natural` / `concise` |
| `--concurrency <n>` | 文件翻译并发数（1–8，默认 3） |
| `--chunk-chars <n>` | 长文本分片字符预算（默认 4000） |
| `--resume` | 从检查点断点续跑 |
| `--review` | 翻译完成后进行二次审校（多片文档自动分片审校防截断） |
| `--bilingual` | 文件模式输出双语对照 Markdown |
| `--report <file>` | 输出 JSON 质量报告 |
| `--overwrite` | 允许覆盖已存在的输出文件 |
| `--timeout <ms>` | 单次请求超时毫秒数（默认 `120000`） |
| `--uninstall` | 清理本地残留缓存并显示完整卸载方式 |

可选环境变量：`FY_PROVIDER`、`FY_BASE_URL`、`FY_API_KEY`、`FY_MODEL`（锁定默认模型并启用交互秒开）、`FY_TO`、`FY_PRESET`、`FY_GLOSSARY`、`FY_LOCAL_URL`（自定义本地推理内核地址）、`FY_LLAMA_SERVER`（指定 `llama-server` 可执行文件路径）、`FY_GGUF_PATH`（默认本地 GGUF 模型路径）、`FY_LOCAL_MODELS_DIR`（本地 GGUF 扫描目录）、`FY_LOCAL_PORT`（托管 `llama-server` 首选端口，默认 `8080`）、`FY_LLAMA_CTX`（托管上下文大小，默认 `8192`）、`FY_LLAMA_NGL`（GPU 卸载层数，默认 `auto`）、`FY_LLAMA_PARALLEL`（并行槽位 `-np`）、`FY_LLAMA_KV_TYPE`（KV Cache 量化，如 `q8_0`/`q4_0`）、`FY_LLAMA_FLASH_ATTN`（`on`/`off`/`auto`）、`FY_LOCAL_UNLOAD_ON_EXIT`（设 `1` 时退出后自动 `lms unload`）、`OLLAMA_HOST`、`FY_CLI_TIMEOUT_MS`、`FY_CLI_PROBE_TIMEOUT_MS`（启动单模型探测超时，默认 `10000`）、`FY_CLI_PROBE_CONCURRENCY`（启动探测并发数，1–16，默认云端 `6` / 本地 `1`）、`FY_CLI_PROBE_LIMIT`（启动最多探测候选模型数，默认 `24`，设 `0` 为全量探测）、`NO_COLOR=1`。

---

## 五、更新与彻底卸载

### 更新到最新版本

在交互会话内直接输入 `/update`（或 `/更新`）即可自动检查并安装最新版本（支持 `/update check` 仅检查、`/update --force` 强制从 `master` 重装）；也可以在终端手动执行：

```bash
npm install -g https://github.com/haji-mi/fy-cli/archive/refs/heads/master.tar.gz --prefer-online --force
```

### 卸载方式（程序内随时可查）

你随时可以在终端运行 `fy --uninstall`，或在会话内输入 `/uninstall` 清理本地残留缓存并查看完整卸载命令：

1. **卸载全局命令行包**：
   ```bash
   npm uninstall -g @haji-mi/fy-ai-cli
   ```
2. **清理本地历史缓存目录（如有）**：
   - Windows PowerShell：
     ```powershell
     Remove-Item -Recurse -Force "$HOME\.fy-cli" -ErrorAction SilentlyContinue
     ```
   - macOS / Linux：
     ```bash
     rm -rf ~/.fy-cli
     ```
3. **移除你手动配过的环境变量（按需）**：
   - Windows：在「系统属性 → 环境变量」删除 `NVIDIA_API_KEY` / `DEEPSEEK_API_KEY` / `FY_API_KEY` / `FY_BASE_URL` / `FY_PROVIDER` 等变量并重开终端。
   - macOS / Linux：从 `~/.zshrc` 或 `~/.bashrc` 删除对应的 `export ...` 行并重新加载终端。
4. **验证已彻底卸载**：
   ```bash
   fy --version
   ```
   提示找不到命令即卸载完成。本工具不会修改系统注册表或添加任何开机启动项。

---

## 六、隐私与安全

- **无内置中转，数据直达你选的供应商**：所有原文仅发送到你自己配置的 API 地址（本地 Ollama 完全离线不出本机）。
- **无磁盘落盘**：交互模式纯内存运行，API Key、历史配置、模型目录与翻译正文均不写入磁盘（仅显式使用文件翻译 `--resume` 时会在输出文件旁保存临时断点文件并在完成后自动删除）。
- **密钥脱敏**：所有报错信息与日志输出均自动脱敏隐藏 API Key。

---

## 七、常见问题排查

| 现象 | 解决方法 |
| --- | --- |
| 提示 `node` 或 `npm` 不是内部或外部命令 | 按第一章安装 Node.js >= 20.11，**关闭并重新打开终端**后再试 |
| PowerShell 提示禁止运行 `fy.ps1` | 执行 `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` 后重试 |
| 提示「未配置 API Key 或模型供应商」 | 直接运行 `fy` 进入交互配置，或按第三章设置对应供应商的环境变量 |
| 401 / 403 鉴权或权限错误 | 检查 API Key 是否复制完整、是否有余额/模型调用权限，或用 `/provider` 切换供应商 |
| 404 模型不存在 | 运行 `/model refresh` 重新拉取并筛选可连通模型 |
| 429 限流 | 稍后重试，或用 `/model` 换一个模型、减少文件翻译 `--concurrency` |
| 短词偶发未翻译 | 程序已内置自动纠偏重试；如仍提示未转换，可用 `/重译` 或 `/model` 切换更大模型 |
| 响应不是有效 JSON | 检查代理软件是否拦截了请求，并确认 `--base-url` / `FY_BASE_URL` 包含正确的 `/v1` 路径 |

---

## 八、本地开发与测试

```bash
npm install
npm run typecheck   # TypeScript 类型检查
npm run build       # tsup 打包到 dist/index.js
npm test            # Vitest 单元测试与 E2E（真实 API 测试默认跳过）
npm run smoke       # npm pack + 临时安装 + 冒烟测试
npm run verify      # 依次执行以上全部检查
```

## 许可

本项目基于 [MIT License](LICENSE) 开源。
