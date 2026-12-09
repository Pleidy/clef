# Clef × Orca × T3 Code 对照分析与改进方案（定稿）

> 状态：**方案定稿，未开始实施**。决定 8 由你确认（C1 始终下载最新 LTS）；其余 10 项按推荐选项定稿（见第六节），实施前仍可修改。本轮只整理方案，没有改代码，也没有执行构建。
> 依据：
> - 微信文章《Orca + Magpie + Ego + Cua 从 0 到 1 小白完整教程》（2026-12-08）
> - Orca 源码（`stablyai/orca` @ `cd572e4f`）
> - T3 Code 源码（`pingdotgg/t3code` @ `55d1301a`）
> - Clef 当前分支 `clef/v1.1-ui-v3`
> - 在空 HOME、最小 PATH 环境下的实测
> - **Antigravity（agy）独立审查**：agy 先独立审查代码，再逐条核对本方案，见下方"审查记录"。
>
> 范围：**额度耗尽 / 多账号池化暂不处理**（按你的要求排除）。
> 行号以 HEAD `e4ed345` 为准。工作区里另一个会话的 UI v6 改动还没提交，个别行号可能有偏移。

## 审查记录：agy 带来的修正

agy 列出的每一条事实，我都在源码里核对过，确认属实后才写进本方案。

| 类型 | 内容 | 处理 |
| --- | --- | --- |
| 方案错误 | P1 原方案会让**只读 Worker 加载用户配置里的 `clef`**：`~/.clef/codex-home/config.toml` 是 `~/.codex/config.toml` 的软链接；Claude 的 `~/.claude.json` 里也可能已有 `clef` | P1 改为显式禁用；Claude 改用合并后的配置文件 |
| 方案错误 | C5 用 `xcode-select -p` 判断有没有 Git，会把**只装了 Homebrew/Nix Git** 的用户误判成没有 Git | 只在 git 解析到 `/usr/bin/git` 时才检查 |
| 方案错误 | P3 的 `git ls-files --exclude-from` 不会和 `.gitignore` 取交集，会把未跟踪的源码也拷进工作树；而且会把 `node_modules` 展开成几万个文件 | 改为字面路径 + `git check-ignore` + 整目录 `cp -c` |
| 低估 | C1 原估 +60 行 Swift，实际要 120～250 行。单个 `node` 文件约 106MB（实测 111,332,720 字节） | 已改估算 |
| 新发现 | 截至今天，最新 LTS 是 **Node v26.14.0**（已核实 `index.json`）。它自带的 undici 8 默认启用 HTTP/2，T3 Code 为此专门写了绕过代码。Clef 从没在 Node 26 上测过 | 你已确认仍取最新 LTS；配套措施见 C9（CI 跟着最新 LTS 测）、C12（Node 26 实测与兜底） |
| 遗漏 | README 承诺 Worker 能在工作树里提交，代码没实现；`.command` 脚本覆盖 PATH；Codex 默认模型写死；合并时没有 git 身份会失败；锁不会过期；路径含空格时中断 Worker 失败；`fetch` 不走代理；clef-watch 找 Node 的排序有错；装完 CLI 立刻检测用的是旧环境；更新器的架构命名和安装路径 | 全部补进方案（C3、C11～C13、P9、P10 等） |
| 遗漏 | `auto` 模式下 agy 只放行 45 条命令；Claude/OpenCode/pi 拦截 `Bash(rm *)`。与"默认开放"有落差 | 交给你决定（决定 11） |
| 过度设计 | 设置页的"环境诊断"面板、"更新到最新 LTS"按钮、启动时同步等待 5+20 秒、解析 `ps lstart`、Intel 单独出包 | 已删除或简化 |
| 细节 | P7 第 1229 行实际在 `listSessions()` 里，不是"启动恢复"；`isPidAlive` 漏列了 3 个调用点；`caller_session_id` 这个参数不存在；O11 漏了两处直接写文件的地方；测试数量前后不一致；C6 行号有误 | 已改 |

---

## 0. 取舍原则

每一条建议都先过三道筛子：

1. **干净电脑能跑（首要）**：别人在一台什么都没配过的 Mac 上下载安装，按 README 操作就能跑通，不依赖"我这台电脑恰好装过、配过"的东西。
2. **轻**：不引入 npm 依赖，不新增配置格式（能用现成约定就用），新增代码按几十行算，能删的优先删。
3. **默认开放**：不默认收紧 Agent 的能力；需要限制的地方做成默认关闭、由用户自己打开的选项。

Orca 是一个"什么都做"的 IDE：
- Electron + React + Rust，约 4 万个 TS 文件
- 支持 40 多种 Agent
- 带 Bots、云端 VM、手机端、SSH、插件市场

Clef 是一个约 1.7 万行、零依赖、原生 Swift 外壳的编排桥。**我们要学的是 Orca 在几个具体点上踩坑之后的做法，不学它的规模。**

| | Clef | Orca |
| --- | --- | --- |
| 体量 | ~16.9k 行 JS/Swift，零 npm 依赖 | ~40k 个 TS 文件，pnpm workspace，Rust 原生模块 |
| 外壳 | 原生 Swift + WebKit（内存小） | Electron（文章建议 16GB 内存起步） |
| 执行方式 | 无头 CLI，后台独立进程，MCP 重启后仍存活 | PTY 终端 / 原生聊天，两种可切换 |
| 编排 | Master 通过 MCP 派发 Worker，`agent_wait` 阻塞等待（0 token） | 协调者通过 `orca` CLI 派发，结束回合后由 Orca 唤醒 |
| 工作树 | 有冲突才建，放在 `.clef/worktrees/` | 默认共用当前工作区，需要时再建，带 setup 钩子 |

T3 Code（约 2.9 万个 TS 文件，Electron + 手机端 + 远程访问）和 Orca 一样重，但它在"装上就能跑"这件事上下了很多功夫，正好对应你的首要目标：
- 命令行版可以 `curl | sh` 一行安装；
- 首次打开有欢迎页；
- 每个 provider 都能手填可执行文件路径；
- GUI 启动时用登录 shell 补全 PATH，还专门处理了 mise、fnm 的坑（`apps/server/src/os-jank.ts`）。

---

## 零、首要目标：干净电脑上开箱即用

**根本原因**：你自己的电脑一直在用"开发模式"运行。
- App 的 `Info.plist` 里写的是源码目录（`ClefProjectRoot`）。
- 用的是 nvm 里的 Node 22.20。
- Xcode 命令行工具、各家 CLI、登录状态、git 身份、Codex 账号的模型权限也都配齐了。

而发给别人的"独立包"（`--standalone`）在本地从来没跑过，CI 也只检查了文件存不存在（[release.yml](../.github/workflows/release.yml)）。下面这些问题，在你的电脑上都不会出现。

### C1. 干净的 Mac 上没有 Node，第一步就跑不起来

**现状**
- `Clef.app` 不带运行时。启动时只在 nvm、`/opt/homebrew/bin`、`/usr/local/bin` 和 GUI 的 PATH 里找 Node ≥22.5（[main.swift:118-145](../desktop/Sources/main.swift)）。
- 用 fnm、volta、mise、asdf 装的 Node，以及 Homebrew 的 `node@22`，都找不到。
- 找不到时只弹一个只有"好"按钮的提示框（[main.swift:422-433](../desktop/Sources/main.swift)）。点完以后界面一直停在"正在启动 Clef…"，没有重试的办法。
- Codex 和 Claude Code 现在都有不需要 Node 的原生安装方式，所以很多用户电脑上**根本没有 Node**。

**参考做法**
- Orca：找不到合适的 Node，就下载一份"托管运行时"（`src/main/node-runtime/`），并支持镜像环境变量（`node-dist-mirror.ts`）。
- T3 Code：桌面端直接自带运行时。

**方案（已定：不随包附带；找不到时经用户确认后下载）**

1. **查找顺序**：
   - 先找已下载的托管运行时 `~/.clef/runtime/current/bin/node`；
   - 再找系统 Node（nvm 按语义版本排序、Homebrew、`/usr/local/bin`、登录 shell 的 PATH），版本要求 ≥22.13（见 C2）。
   - **已有可用的 Node 就直接用**：比如系统里已经是 24.x（满足 ≥22.13），Clef 直接使用，不下载、不弹提示，也不会强制升级到最新 LTS。"最新 LTS"只决定**需要下载时**下载哪个版本。
2. **都没有，或版本太低**：在启动页上直接显示原因，以及"下载 Node.js"和"重试"两个按钮。按钮旁写明要下载的版本号和大小（压缩包约 50MB，解压后约 110MB），用户点了才开始下载。
3. **下载哪个版本（已定：最新 LTS）**：读取 `https://nodejs.org/dist/index.json`（有镜像变量时读镜像上的），取第一个同时满足下面三个条件的条目：
   - `lts` 是非空字符串（这个字段可能是 `false`，也可能是 `"Lithium"` 这样的代号，Swift 解码时要按两种类型处理）；
   - `files` 里包含 `osx-arm64-tar` 或 `osx-x64-tar`（按本机架构；刚发布的版本可能还没有 macOS 包）；
   - 版本 ≥22.13。

   今天取到的是 v26.14.0。校验用的 `SHASUMS256.txt` 只从 nodejs.org 下载。
4. **下载与校验**：
   - 下载到临时目录 `~/.clef/runtime/.staging-<uuid>`，界面显示进度，可以取消。每次启动时清掉残留的临时目录。
   - 只接受 HTTP 200。设置超时：单次请求 30 秒，整个下载 300 秒。
   - 用 `CryptoKit.SHA256` 分块计算哈希，不把 50MB 一次读进内存。
   - 支持 `NODEJS_ORG_MIRROR` / `NVM_NODEJS_ORG_MIRROR`，方便国内用户。用镜像时只从镜像下载压缩包，校验值仍以 nodejs.org 的或代码里固定的为准。
5. **安装**：
   - 先检查磁盘剩余空间（至少 200MB）。
   - 用 `/usr/bin/tar --no-xattrs -xzf` 只解压 `bin/node`，不要改动这个二进制（官方二进制带签名和公证，用 URLSession 下载的文件没有隔离属性，可以直接运行）。
   - 解压后先运行一次 `node -p process.versions.node`，确认能用。
   - 新建一个临时软链接，再用 `rename()` 把它原子地换成 `~/.clef/runtime/current`。
6. **实现位置**：只能写在 `main.swift` 里，因为这时还没有可用的 Node。全部用系统自带的 `URLSession`、`CryptoKit`、`/usr/bin/tar`，不引入依赖。
7. **失败兜底**：没网、校验失败或空间不足时，写明原因，并给出手动安装方法（官网安装包、`brew install node`），保留"重试"按钮。
8. **不自动升级，也不在设置页做升级按钮**：只有当前 Node 低于最低要求时才再次提示下载。设置页"关于"区域只用两行文字显示 Node 的路径和版本、Git 是否可用。
9. **连带修改**：`mods/clef-watch/hooks/register.tsx` 也要把托管运行时加进候选路径，并把 nvm 目录的字典序排序（L55-60）改成按语义版本排序。现在 `v22.9.0` 会排在 `v22.20.0` 前面。

**注意**：托管的 Node 只给 Clef 自己的进程用（监控服务、MCP 服务），**不要放到子进程 PATH 的最前面**，否则用户用 npm 装的 CLI（`#!/usr/bin/env node`）会改用 Clef 的 Node 运行。现在 [main.swift:131](../desktop/Sources/main.swift) 会把 Node 所在目录放在 PATH 最前面，需要改为放到最后。开发模式照旧优先用系统 Node。

**附带好处**：MCP 配置里写的是 `~/.clef/runtime/current/bin/node`。以后升级 Node 只换软链接指向，这个路径不变，下载了托管运行时的用户就不会遇到 P8 的"路径失效"。

**改动量**：
- 约 180～250 行 Swift（动态读取 `index.json` 和 `SHASUMS256.txt`）；
- 外加 clef-watch 约 10 行。

### C2. Node 22.5～22.12 下监控服务一启动就崩溃

**现状**
- `core/native-sessions.mjs` 在模块顶层执行 `await import("node:sqlite")`，没有 try（[native-sessions.mjs:11](../core/native-sessions.mjs)）。
- `monitor/server.mjs` 一启动就导入它（[server.mjs:46](../monitor/server.mjs)）。`server.mjs` 自己导入 sqlite 时有 try（[server.mjs:23-27](../monitor/server.mjs)），只是这里漏了。
- 根据 Node 官方文档，`node:sqlite` 是 v22.5.0 加入的，**到 v22.13.0 才去掉 `--experimental-sqlite` 开关**。所以 22.5～22.12 能通过 `main.swift` 的版本检查，却会在导入阶段崩溃。
- CI 用的是 `setup-node "22"`，也就是最新的 22.x，所以一直没暴露出来。

**方案**：
- 最低版本改为 22.13（`main.swift` 和两份 README）。
- `native-sessions.mjs` 改成和 `server.mjs` 一样用 try 动态导入，失败时只是不显示原生会话。

**改动量**：约 +5 行。

### C3. 检测、安装、运行、终端授权各用各的 PATH（原 P2，已在干净环境实测）

**实测**：在空 HOME 里放一个只有 `~/.zprofile` 才加进 PATH 的 `~/.volta/bin/codex`：
- 登录 shell 的 `command -v codex` 找到的是 `~/.volta/bin/codex`；
- 执行端的 `resolveBin` 给出的是另一个位置（在干净的电脑上会是找不到的裸名 `codex`）。

也就是"检测显示已安装，一运行就失败"。

**现在有五套互不一致的查找逻辑**
- `resolveCodexBin`（[codex.mjs:75-86](../adapters/codex.mjs)）：不查 `~/.local/bin` 和 `env.PATH`。
- `resolveClaudeBin`、`resolveAgyBin`：不查 `env.PATH`。
- `resolveCliBin`（[shell.mjs](../core/shell.mjs)）：给 OpenCode、pi、dsh 用。
- `integrations.mjs:58-76`：又多扫了 `~/.nvm`。
- `provider-install.mjs`：用登录 shell 执行 `command -v`。

**另外三个相关问题**
- **装完立刻检测失败**：应用内安装成功后，`provider-install.mjs:140-160` 马上用常驻进程的旧环境调用 `checkEnable()`。官方脚本装到 `~/.opencode/bin`、`~/.antigravity/bin` 的 CLI 会直接被判定为"未安装"（[cli-install.mjs:83](../core/cli-install.mjs) 明明知道这两个安装位置）。
- **终端授权和接管会覆盖 PATH**：[main.swift:612, 635](../desktop/Sources/main.swift) 生成的 `.command` 脚本先写了 `#!/bin/zsh -l`，紧接着 `export PATH='<GUI 的最小 PATH>'`，把 `.zprofile` 刚设好的 PATH 整条盖掉。CLI 装在 mise、volta、nvm 里的用户，点"发起授权"或"终端接管"会报 `command not found`。
- `/api/providers` 返回的提示原文是"新增 PATH、切换 nvm/Node 或设置 CLEF_*_BIN 后，需重启 Clef 及监听服务"，说明这个问题早就知道。

**方案**
1. `core/shell.mjs` 新增 `loginShellEnv()`，在后台异步探测，不阻塞启动：
   - 启动时先用现有 PATH，界面马上打开；
   - 后台用登录 shell 探测，超时 10 秒，完成后更新缓存；
   - 安装任务完成后、点"重新检测"时，清掉缓存重新探测。装完新 CLI 不再需要重启。
2. 探测细节（来自 Orca 和 T3 Code，每条 1～3 行）：
   - 用 `printf '\0MARK\0'; /usr/bin/env -0; printf '\0MARK\0'` 一次取出完整环境，按 `\0` 切分，不受 MOTD、报错输出和多行变量值的干扰。
   - 带上 `CLEF_SHELL_PROBE=1`，配置复杂的 `.zshrc` 可以据此跳过交互式初始化。
   - 命令前加上 `(trap - DEBUG) 2>/dev/null && trap - DEBUG`，防止终端标题之类的 DEBUG trap 污染输出。
   - 子进程设 `detached: true`，防止从终端启动时 `-ilc` 触发作业控制而挂起。
   - `SHELL` 为空时，用 `os.userInfo().shell` 代替。
   - 记住进程刚启动时的 PATH，每次重新探测都从这个原始 PATH 出发，避免越叠越长，也避免 Clef 自己的 Node 挡住用户 nvm 里的默认版本。
   - 只取 `PATH`、`__MISE_DIFF`、`FNM_MULTISHELL_PATH` 三个变量，否则 mise 的包装器可能无限递归，fnm 的路径会失效。
3. 删掉 `resolveCodexBin`、`resolveClaudeBin`、`resolveAgyBin` 里写死的候选目录，全部改用 `resolveCliBin`（仍然保留 `CLEF_*_BIN` 环境变量覆盖）。`integrations.mjs` 也改用它。
4. `.command` 脚本改为把 Clef 需要的目录**追加**到 PATH 末尾：`export PATH="$PATH:<追加目录>"`。

**改动量**：约 +50 / −45 行，统一后代码更少。

### C4. 想指定 CLI 路径只能设环境变量，GUI 用户做不到

**现状**：找不到 CLI 时，提示用户"设置 `CLEF_CODEX_BIN` 等环境变量后重启 Clef"（[cli-install.mjs:136-140](../core/cli-install.mjs)）。从 Finder 或 Dock 打开的 App 读不到 shell 里设置的环境变量。

**T3 Code 的做法**：每个 provider 的设置里都有一个"Binary path"输入框。

**方案**：
- Driver 详情抽屉里加一个"可执行文件路径"输入框（可以留空），存为 `settings.providers[id].binPath`。
- `resolveCliBin` 先看这个设置，再看环境变量，最后才走 PATH。
- 这是兜底手段：登录 shell 探测（C3）万一失败，用户还能自己解决。

**改动量**：约 +15 行。

### C5. 干净的 Mac 上 git 可能不可用，或者没有 git 身份

**现状**
- 每次启动会话都会执行 `git rev-parse --show-toplevel`（[runner.mjs:187-190](../core/runner.mjs)），就算目录不是 Git 仓库也一样。代码里一共有 13 处会自动调用 git。
- 没装 Xcode 命令行工具时，`/usr/bin/git` 只是一个占位程序，调用它可能弹出"需要安装命令行开发者工具"的系统对话框。**这一点还没在没装命令行工具的机器上实测过。**
- 合并工作树前会自动执行 `git commit -m "clef: …"`（[worktrees.mjs:91-94](../core/worktrees.mjs)）。从没配过 `user.name` / `user.email` 的机器上，这一步会直接报错。

**方案**
- 只有当 `git` 解析到 `/usr/bin/git` 时，才用 `xcode-select -p` 检查一次（agy 指出的修正）。Homebrew、Nix 等单独安装的 git 直接使用。
- 检查不通过时，跳过所有 git 调用，把目录当作非 Git 目录处理（也就是排队，与现有逻辑一致）。设置页显示"未检测到 Git，工作树功能不可用"。
- 合并提交前先读取 `git config user.email`；没有时临时带上 `-c user.name=Clef -c user.email=clef@localhost`。只影响这一次提交，不改用户的配置。

**改动量**：约 +15 行。

### C6. 探测超时太短，慢一点的机器上会误报

**现状**
- 安装前检查用登录 shell 执行 `command -v npm` 和 `node -v`，超时都是 3 秒（[provider-install.mjs:58, 66](../core/provider-install.mjs)；当前工作区在第 63、71 行）。超时就报"登录 shell 中未找到 npm"，直接拦住安装。
- `--version` 探测超时 3 秒（[cli-install.mjs:124](../core/cli-install.mjs)），`node -p` 探测超时 2 秒（[cli-install.mjs:117](../core/cli-install.mjs)）。
- 装了 oh-my-zsh 加 nvm 的 shell，启动一次常常要 1～3 秒；新下载的 CLI 第一次运行时，Gatekeeper 还要扫描，更慢。

**方案**：
- 统一改为 10 秒；
- 超时时显示"检测超时，可重试"，不再显示"未找到"；
- 不加配置项。

**改动量**：约 +5 行。

### C7. 首次打开时所有 driver 都是关闭的，新用户不知道下一步做什么

**现状**：新安装时 driver 默认全部关闭（[store.mjs:35](../core/store.mjs)），这是之前定下的设计。在干净的电脑上打开 Clef，新建会话页只有一句"没有可用选项"。

**T3 Code 的做法**：首次运行显示欢迎页，只要求准备好一个 Agent。

**方案（轻量版，不做欢迎页）**：没有任何已启用的 driver 时，在新建会话页直接显示一张卡片：
- 列出"检测到本机已安装：Codex、Claude Code"，每项旁边一个"启用"按钮；
- 一个都没装时，列出安装入口；
- 仍然不会自动启用，只是把下一步摆到眼前。

**改动量**：约 +30 行（复用现有的检测和启用接口）。

### C8. 安装方式：会被 Gatekeeper 拦截，README 里也不好找

**现状**
- 发布包用的是 ad-hoc 签名（[build.sh:75](../desktop/build.sh)），没有经过 Apple 公证。浏览器下载的文件带隔离属性，会被 macOS 拦截。
- 每次更新签名都会变，可能需要重新授予通知和开机启动的权限。
- 更新器写死了 `/Applications/Clef.app`（[updater.mjs:198-219](../core/updater.mjs)）。非管理员用户装在 `~/Applications` 里时，没法自动更新。
- README 的安装说明在第 118 行以后才出现，也没写需要 Xcode 命令行工具（只有源码构建需要）。

**方案**
- 新增 `scripts/install.sh`（约 30 行）：
  - 用 curl 下载最新 Release 的 zip，用 curl 下载的文件不带隔离属性；
  - 用 `SHA256SUMS.txt` 校验；
  - 解压到 `/Applications`，没有写权限时改装到 `~/Applications` 并提示。
- 更新器改为更新 App 当前所在的位置（`Bundle.main` 的路径），不再写死 `/Applications`。约 +5 行。
- README 顶部加一段 30 秒快速开始：
  1. `curl … | sh` 安装；
  2. 打开 Clef；
  3. 启用一个已安装的 CLI。
- 源码构建说明里写明需要 Xcode 命令行工具和 `--standalone`（见 C9）。
- 暂不做：在仓库里放一个 `Casks/clef.rb`（约 25 行，参考 Orca 的 `Casks/orca.rb`），用户就能 `brew install --cask` 安装和卸载。按决定 9，这一轮只做 `install.sh`，以后需要时再加。

### C9. 本地从来没跑过发给别人的那个包，CI 也只跑了 2 个测试

**现状**
- README 的源码安装命令是 `bash desktop/build.sh --install`，没加 `--standalone`。这样装出来的 App 指向源码目录：源码目录一删或一挪，App 就坏了；接入 Codex、Claude 的 MCP 配置里写的也是源码路径（你本机就是 `/Users/pleidy/www/onem/Clef/mcp/server.mjs`）。
- `tests/` 下的回归测试都用假 CLI，不需要任何模型凭据。HEAD 上共 24 个（22 个 selftest + 2 个 smoke），工作区里加上 ui-v6 共 25 个。但 `release.yml` 只跑了 `v3-selftest` 和 `desktop-ui-selftest`。
- `run-regressions.mjs` 把所有测试**同时**启动。实测有一次全量运行中，`worktrees-selftest` 报了 `ECONNRESET`，单独重跑两次都通过，是并发过高导致的偶发失败。

**方案（原 O10 合并进来，并提前到第一阶段第 2 步）**
- README 里面向别人的源码安装改为 `--standalone`；开发模式只写在开发说明里。
- 新增 `scripts/clean-smoke.sh`（约 20 行）：用空 HOME、最小 PATH（`/usr/bin:/bin:/usr/sbin:/sbin`）启动**打包后**的 `Contents/Resources/clef/monitor/server.mjs`，检查首页、`/api/providers`、`/api/sessions` 都能正常返回。这一轮的手工实测就是这么做的，结果正常。
- CI 打包后跑一次这个脚本。CI 改为执行 `node tests/run-regressions.mjs`，并把并发限制在 4。另外用**最低支持版本 22.13.0** 和**最新 LTS**（`setup-node` 写 `lts/*`）各跑一遍。这样以后出了新的 LTS 大版本，CI 会先于用户发现问题。
- 发版前在本机另建一个 macOS 用户装一次，这是成本最低的"干净电脑"。

**改动量**：约 +30 行。

### C10. Intel Mac 没有发布包

**现状**
- Release 只有 arm64 包。
- `release.yml` 用 `uname -m` 给产物命名（Intel 上是 `x86_64`），更新器用的是 `process.arch`（Intel 上是 `x64`）。两边对不上，只是因为现在只发 arm64，才没暴露出来。

**方案（决定 10：暂不支持）**：README 写明"发布包仅支持 Apple Silicon，Intel Mac 请从源码构建"。以后要支持时，用 `lipo` 出一个通用包，同时统一更新器的命名（约 +10 行），不分架构单独出包。

### C11. Codex 的默认模型写死成作者账号能用的值

**现状**：[codex.mjs:49, 848-849](../adapters/codex.mjs) 把默认模型写死为 `gpt-6.1-sol`、默认 effort 写死为 `max`，其余 5 个 driver 默认都是空字符串（跟随 CLI 的默认设置）。别人的 Codex 账号如果没有这个模型或档位，一启动就报错。

**方案**：默认值改为空字符串，跟随 Codex CLI 自己的默认。用户在设置里选过的值照旧生效。`agent` skill 里"Codex 默认 `gpt-6.1-sol` + `effort: max`"的说法也一起改掉。

**改动量**：约 3 行。

### C12. Node 的 `fetch` 不走代理环境变量

**现状**：直连 API（[direct-api.mjs:79](../core/direct-api.mjs)）和拉取模型列表（[models.mjs:65](../core/models.mjs)）用的是 Node 内置的 `fetch`，全仓库都没开 `NODE_USE_ENV_PROXY`。检查更新（`updater.mjs`）走的是 `/usr/bin/curl`，会使用代理。结果是：只配了 `HTTPS_PROXY` 的用户能检查更新，却连不上直连 API。

**方案（参考 T3 Code `apps/server/src/outboundHttp.ts`）**：
- 监控服务启动子进程时设置 `NODE_USE_ENV_PROXY=1`（Node 24 起支持，老版本会忽略）；
- 启动时调用 `net.setDefaultAutoSelectFamilyAttemptTimeout(1000)`，避免 IPv6 不通时连接过早失败。

**改动量**：约 +5 行。

**Node 26 的 HTTP/2 问题（因为 C1 取最新 LTS，今天下载的就是 v26）**

- Node 26 自带的 undici 8 默认用 HTTP/2，流式连接空闲时可能报超时错误（T3 Code `outboundHttp.ts`，undici issue #5936）。T3 用 npm 包 `undici` 把 `fetch` 强制退回 HTTP/1.1，Clef 零依赖，没法照搬。
- 先在 Node 26 上实测直连 API 的流式对话（发一个长回答，中间停顿超过 30 秒）。
- 能复现时，把 `direct-api.mjs` 的流式请求改用 `node:https`。它只走 HTTP/1.1，零依赖，约 +30 行。`models.mjs` 拉取模型列表是短请求，不受影响，不用改。

### C13. 三个小 bug：锁不会过期、路径含空格、端口写死

- **`integrations.lock` 不会过期**：[integrations.mjs:105-128](../core/integrations.mjs) 用 `mkdirSync` 加锁，但没有像 [store-base.mjs:81-83](../core/store-base.mjs) 那样，锁超过 10 秒就回收。进程异常退出一次，"MCP 集成"开关就会一直报"接入配置正在更新"，只能手动删除目录。照抄 store-base 的做法即可，约 +5 行。
- **路径含空格时中断不了 Worker**：[process-tree.mjs:9](../core/process-tree.mjs) 的正则 `/^(?:\S*\/)?node\s+\S*\/worker-exec\.mjs/` 要求路径里没有空格（已实测）。Node 或 Clef.app 的路径一旦含空格（用户名、外置磁盘），`isWorkerExecPid` 就永远返回 false，中断会失败。改成匹配 `worker-exec.mjs` 加会话 ID，约 3 行。
- **端口 43917 写死**（[main.swift:8, 68, 510](../desktop/Sources/main.swift)）：被占用时 6 秒后启动失败。只在错误提示里写明"端口 43917 被占用"，不做自动换端口。约 2 行。

---

## 一、功能问题

### P1. Codex / Claude 的 Worker 屏蔽了用户自己的 MCP 和插件，与"默认开放"相反

**现状**
- **Codex Worker**：固定带 `--disable plugins`，并给 `~/.codex/config.toml` 里的每个 MCP 加上 `enabled=false`，只放行 `clef` 和 `allow_mcp` 里点名的（[codex.mjs:132-147](../adapters/codex.mjs)）。注释里点名被关掉的就有 `cua_repl`（Cua Driver 的 Codex 插件）。
- **Claude Worker**：`--strict-mcp-config --mcp-config <只有 clef 的文件>`（[claude.mjs:71-72](../adapters/claude.mjs)）。
- **其余四个**（agy / OpenCode / pi / dsh）不做屏蔽。六个 driver 的行为不一致。

**后果**：用户在 CLI 里装好的 Ego Lite、Cua Driver、Playwright 等工具，到了 Clef 派出的 Codex/Claude Worker 里全部失效，而且没有任何提示。

**Orca 的做法**：保留 Agent 自己的 MCP 配置，只**追加** Orca 自己的服务器，并且避开同名条目（`agent-own-mcp-server-names.ts`：Codex 会合并同名条目，其他 Agent 会直接覆盖）。

**需要特别处理的两点（agy 指出，原方案漏了）**：
- 用户通过"MCP 集成"接入 Clef 后，`~/.codex/config.toml` 和 `~/.claude.json` 里本身就有一条 `clef`，而且这一条**没有 `AGENT_BRIDGE_ROLE=worker`**。只是去掉屏蔽，会带来两个问题：
  - 只读 Worker 也会加载 `clef`（原来是故意不给的）；
  - 可写 Worker 里，用户那条 `clef` 和 Clef 注入的那条同名冲突。如果用户那条胜出，嵌套派发的父子关系和预算限制就会失效。
- Codex 会把 `-c mcp_servers.clef.*` 和配置文件里的同名条目**合并**，要确认 `env` 不会被用户那条静态配置污染。

**方案**
- **Codex**：
  - 去掉 `--disable plugins` 和逐个禁用的循环；
  - 始终禁用旧名 `agent-bridge`；
  - 可写模式：完整注入 `clef`（`command`、`args`、`env` 全部覆盖）；
  - 只读模式：**显式**传 `-c mcp_servers.clef.enabled=false`。
- **Claude**：
  - 保留 `--strict-mcp-config`；
  - 每次启动时生成一份合并后的配置：读取用户的 MCP（`~/.claude.json` 的全局条目和当前项目条目、项目里的 `.mcp.json`），**去掉其中的 `clef`**；可写模式再加上 Worker 专用的 `clef`。
  - 这样不依赖 Claude 自己怎么合并同名条目。插件自带的 MCP 会不会被 `--strict-mcp-config` 一起屏蔽，需要实测；如果会，就把插件的 MCP 也写进合并后的配置。
- **`allow_mcp` 参数**：保留以兼容旧调用，但不再起作用，并从文档中删除。
- **不加"干净 Worker"开关**（见决定 1）。

**要验证**：
- 用真实的 Codex、Claude 各跑一次带 3～5 个用户 MCP 的 Worker，确认需要 OAuth 的服务器不会卡住无头启动；
- 确认只读 Worker 里没有 `clef`；
- 确认可写 Worker 里 `clef` 的环境变量带有 `AGENT_BRIDGE_ROLE=worker`。

**改动量**：Codex 约 −20 / +5 行，Claude 约 +25 行，外加测试。

### P2. （已并入 C3）

### P3. 新工作树里缺少被 git 忽略的文件（.env、node_modules）

**现状**：[worktrees.mjs:52](../core/worktrees.mjs) 只执行 `git worktree add`，`.env`、`node_modules` 等被忽略的文件都不会带进工作树。而 `agent_batch` 在有写冲突时会**自动**切换到工作树，用户没有主动选择，Worker 却跑不了测试，也起不了服务。

**Orca 的做法**：
- `.worktreeinclude` 列出要带进工作树的文件（Claude Code 也认这个文件，属于现成约定）；
- 用 APFS 克隆复制（`worktree-include-file.ts`、`worktree-apfs-clone.ts`）。

**方案（按 agy 的修正）**
- `.worktreeinclude` 里每行只接受**字面相对路径**（例如 `.env`、`node_modules`、`apps/web/.env.local`），拒绝 `*`、`?`、`..`、`.git` 和绝对路径。不支持通配符：一是不用自己写匹配逻辑，二是不会误拷文件。
- 每条路径都先用 `git check-ignore -q` 确认它**确实被忽略**才复制。这是为了防止把未跟踪的源码拷进工作树：合并时有一步 `git add -A`（[worktrees.mjs:92](../core/worktrees.mjs)），会把它们一起提交。
- 整个目录作为一项，用 `cp -c -Rp` 复制，APFS 上是克隆，瞬间完成、不额外占空间。
- 如果不是 APFS（`cp -c` 失败），**不复制大目录**：小文件（< 10MB）照常复制，大目录跳过，并在工作树提示里说明，避免在外置盘或网络盘上卡住。
- 不覆盖工作树里已有的文件。
- 没有 `.worktreeinclude` 时行为不变，只在工作树提示里加一句："工作树不包含被 git 忽略的文件，可在仓库根目录添加 .worktreeinclude"。
- **不做 setup 脚本**（见决定 2）。

**改动量**：约 +45 行。

### P4. 空仓库、detached HEAD 时建工作树，报错不清楚

**现状**
- 刚 `git init` 还没有提交的仓库：[worktrees.mjs:41](../core/worktrees.mjs) 的 `rev-parse HEAD` 直接把 `fatal: ambiguous argument 'HEAD'` 抛给用户。
- detached HEAD：`baseBranch` 为空，工作树照样建成，要到合并时才报错（[worktrees.mjs:95](../core/worktrees.mjs)），活都干完了才发现合并不回去。

**方案**（不替用户提交，不改用户的仓库）
- `makeWorktree` 开头先检查 `rev-parse --verify HEAD` 和当前分支。
- 由冲突**自动**触发的隔离：条件不满足时退回排队，并在会话里提示原因。
- 用户或 Master **明确**要求工作树时：直接返回清楚的中文错误。

**改动量**：约 +15 行。

### P5. `agent_review` 默认很可能自己审自己

**现状**：不填 `provider` 时（[mcp/server.mjs:177](../mcp/server.mjs)），用注册顺序里第一个已启用的 driver，往往就是写代码的那个。

**方案**（只改默认值，不加限制）：
- `provider` 为空时，优先选一个与调用方不同的已启用 driver；
- 只启用了一个时照旧；
- 工具描述里补一句说明。

**改动量**：约 +10 行。

### P6. 删除会话会留下孤儿工作树和 `clef/*` 分支

**现状**：`/api/delete`（[server.mjs:1589](../monitor/server.mjs)）调用的 `deleteBridgeSession`（[store.mjs:480](../core/store.mjs)）只删除 Clef 自己的状态文件，不处理 `isolation.worktree`。"合并""放弃"按钮挂在会话卡片上，会话一删，入口也跟着没了。工作树目录和分支会一直留着，里面可能有还没合并的改动。

**方案**：
- 有未清理工作树的会话，拒绝删除，提示"先合并或放弃工作树"（与"运行中不可删除"的处理一致）；
- 也可以在确认框里一起放弃（见决定 5）。

**改动量**：约 +5 行。

### P7. 只凭 PID 判断 Worker 是否存活，PID 被复用后会话会"假运行"

**现状**：`isPidAlive`（[store-base.mjs:156](../core/store-base.mjs)）只执行 `kill(pid, 0)`。只靠它判断的地方有：
- 会话状态（[store.mjs:316](../core/store.mjs)）
- `agent_wait`（[wait.mjs:106](../core/wait.mjs)）
- `listSessions()`（[runner.mjs:1229](../core/runner.mjs)）
- [view.mjs:73](../core/view.mjs)
- [runner.mjs:641](../core/runner.mjs)
- [monitor/server.mjs:343](../monitor/server.mjs)

电脑重启或运行很久之后，原来的 PID 可能被别的进程占用。结果是：
- 会话一直显示"运行中"，因此也删不掉；
- `agent_wait` 要一直等到 12 小时超时。

**方案**：
- 新增 `isWorkerAlive(pid, sessionId)`：先用 `kill(pid, 0)`，再用修好的 `isWorkerExecPid`（C13）核对命令行里有没有 `worker-exec.mjs`，结果按 PID 缓存 5 秒。
- 上面这些调用点都改用它。
- 不解析 `ps -o lstart`：它的输出格式受系统语言和地区设置影响，解析起来很脆弱。

**改动量**：约 +15 行。

### P8. 写进用户 CLI 配置的 node 路径会失效，而且没人发现

**现状**：接入 Clef 时，写进各家 CLI 配置的是**当前运行 Clef 的 node 的绝对路径**。本机的实际配置是：

```
command = "/Users/pleidy/.nvm/versions/node/v22.20.0/bin/node"
```

用 nvm 升级 Node 并删掉 v22.20.0 之后，Clef MCP 就会**悄悄失效**。设置页的状态检查只看配置里"有没有 `[mcp_servers.clef]`"（[codex.mjs:819-824](../adapters/codex.mjs)、[claude.mjs:586-590](../adapters/claude.mjs)），照样显示"已接入"。

**方案**：
- 状态检查时顺带确认 `command` 和 `args[0]` 这两个路径还存在；不存在就显示"需要修复"，点一下重新执行一遍现有的接入流程。
- 用了托管运行时（C1）的用户，这个路径本来就不会变。

**改动量**：约 +15 行。

### P9. README 说 Worker 能在工作树里提交，代码里并没有实现（agy 发现）

**现状**
- [README.md:87](../README.md) 原文是："Codex, Antigravity, and dsh receive the shared Git metadata directory as an additional writable directory in their writable sandbox modes, so Workers can commit inside linked worktrees."
- 但 [codex.mjs:166-186](../adapters/codex.mjs)、[antigravity.mjs:244](../adapters/antigravity.mjs)（只传了 `--add-dir <workDir>`）和 [dsh.mjs:47-50](../adapters/dsh.mjs) 都没有把 `git rev-parse --git-common-dir` 加进可写目录。
- 在工作树里执行 `git commit` 需要写 `<仓库>/.git/worktrees/<名称>`，在沙箱里会超出可写范围（各家 CLI 具体怎么报错还没实测）。
- 另外，`agent` skill 里又写着"Worker 在沙箱内无法提交，不要要求它提交"，两处文档说法相反。

**方案**：在工作树里运行、并且是可写模式时，三个适配器都把 git 公共目录加进可写目录（agy 已有 `--add-dir`；Codex 和 dsh 用各自 CLI 支持的额外可写目录参数，实现前先查各自 `--help` 确认），兑现 README 的说法，同时更新 skill 里的说法。如果某个 CLI 不支持，就改 README，不再承诺。约 +15 行。用真实 CLI 各验证一次能否提交。

### P10. `auto` 权限模式下仍有默认限制（与"默认开放"有落差）

**现状**
- **agy**：`auto` 模式实际是 `--mode accept-edits --sandbox` 加 45 条命令的白名单（[antigravity.mjs:255-270](../adapters/antigravity.mjs) 的 `AGY_WRITABLE_ALLOW`），`bash`、`sh`、`sed`、`swift`、`rm`、`git merge` 都不在里面。
- **Claude / OpenCode / pi**：`auto` 模式都会用 [policy.mjs](../core/policy.mjs) 的 `CLAUDE_WORKER_DISALLOWED_TOOLS`，其中有 `Bash(rm *)` 和 `Bash(rmdir *)`，连正常的 `rm tmp.txt` 也会被拦。

**背景**：这张禁止列表以前已经写进 README，作为 `auto` 模式的定义被接受过。

**方案（决定 11：只拦截真正不可逆的命令）**
- `CLAUDE_WORKER_DISALLOWED_TOOLS` 去掉 `Bash(rm *)` 和 `Bash(rmdir *)`，保留 `git reset --hard`、`git push --force/-f`、`git clean -f`、`sudo`、`mkfs`、`dd`。
- agy 的 `AGY_WRITABLE_ALLOW` 补上常用命令：`bash`、`sh`、`sed`、`awk`、`rm`、`swift`、`git merge` 等。实现前先确认 agy 的 `--sandbox` 是否支持"拒绝列表"；如果支持，就改成和 Claude 同一张拒绝列表，不再维护白名单。
- README 中英两份同步更新 `auto` 模式的说明。
- 约 ±10 行，外加测试断言的更新。

---

## 二、可以优化的地方（让 Clef 更轻）

### O1. 仓库体积主要来自设计稿 PNG
- 已跟踪的文件共约 28MB，其中 `docs/design/` 约 24MB，占 85% 以上；未跟踪的 ui-v6 还有 5.5MB。每做一轮 UI 迭代，仓库就永久增加约 5MB。
- 建议：今后设计稿不再进仓库；已有的旧版本从当前版本中删除（历史保留，不改写历史）。见决定 4。

### O2. 测试按 UI 版本命名，越积越多
- `ui-v3`、`ui-v4`、`ui-v5`、`v3-selftest` 是按版本命名的，旧版本的断言会层层叠加。
- 建议：以后改到相关代码时，顺手按功能合并（如 `sidebar`、`hub`、`new-session`），不专门花时间重构。

### O3. README 写得太细，跟着 UI 一起频繁变动
- 例如"36px two-line row (43.75% shorter)"这类像素级描述。
- 建议：README 只写能力和概念，配合 C8 的快速开始一起瘦身，中英两份同步。

### O4. 可执行文件查找逻辑重复（已并入 C3）

### O5. MCP 工具定义太长：Master 和可写 Worker 每轮都要加载约 2 万字符
- 实测 `tools/list` 共 19,673～20,058 字符（两次测量，差别来自工作区的改动）。其中约 7,000 字符是在多个工具之间重复的参数说明（`provider`、`permission_mode`、`run_id`、`master_session_id` 等，`MASTER_IDENTITY_HELP`、`CALLER_SUB_HELP` 也各自复制了多份）。MCP 的 `instructions` 字段是空的。
- **方案**：
  - 各工具的参数说明压缩到一句话；
  - `agent_batch` 不再重复 `agent_start` 的参数说明；
  - 通用规则写进 `instructions`；
  - 但**最关键的一两句红线**（高风险操作停下问用户、不要轮询）仍然保留在 `agent_start` / `agent_wait` 的工具描述里，因为六家客户端未必都会读取 `instructions`。
  - 目标：压到 1 万字符以内。不删工具，也不按角色隐藏工具。

### O6. 删除会话时不清理隔离 CODEX_HOME 里的原生记录
- `~/.clef/codex-home/sessions/` 现在有 28 个 rollout 文件，共 128MB。
- **方案**：删除会话时，顺带删除隔离目录里对应 `nativeSessionId` 的 rollout 文件（不碰用户的 `~/.codex`）。约 +10 行。

### O7. Worker 的环境变量里没有工作树路径
- **方案**：在工作树中运行时，补上 `CLEF_WORKTREE_PATH` 和 `CLEF_REPO_PATH`，项目脚本可以据此给每个工作树分配不同的端口（参考 Orca 的 `ORCA_WORKTREE_PATH`）。+2 行。

### O8. 进程活着却很久没有输出时，没有提示
- **方案**：只提示，不终止。超过 10 分钟没有新事件时，界面显示"已 N 分钟无输出"，`agent_wait` 的进度消息里也带上这句。约 +15 行。直连 API 流式响应中途卡住，也由这一条覆盖。

### O9. 旧名 `agent-bridge` 的残留
- 代码里还有 85 处旧命名。不专门重构，以后改到哪里就改掉哪里，读取时继续兼容旧环境变量。

### O10. （已并入 C9，提前到第一阶段）

### O11. 写配置时会把符号链接替换成普通文件
- 下面三处都会把指向 dotfiles 仓库的符号链接变成普通文件：
  - [integrations.mjs:30-38](../core/integrations.mjs) 的 `atomicJson`（先写临时文件再 `rename`，还会强制 `chmod 600`）；
  - [codex.mjs:836](../adapters/codex.mjs) 直接 `writeFileSync` 加 `chmod 600`；
  - [dsh.mjs:125](../adapters/dsh.mjs) 用自己写的 `writeFileSync` + `renameSync`。
- **方案**：写入前先用 `realpathSync` 解析到真实路径，再在真实路径上做替换。三处共用一个小函数，约 +8 行。

### O12. 可选：开启 Node 的编译缓存加快冷启动
- Node 22.8 起有 `module.enableCompileCache()`。`worker-exec.mjs`、`mcp/server.mjs` 这类频繁启动的入口各加 3 行即可，零依赖（参考 T3 `cliCompileCache.ts`）。收益没有实测，放在最后做，做完测一下启动时间再决定是否保留。

---

## 三、值得学习，但只学思路不搬代码

| 来源与做法 | 对 Clef 的意义 | 结论 |
| --- | --- | --- |
| Orca：默认共用当前工作区，需要时才建工作树 | Clef 已经这样做 | ✅ 一致，保持 |
| Orca：编排纪律（失败了不要自己重试、不要轮询、并行不超过约 4 个） | 在 Master 提示词里补一句"不要自行重试失败的派发" | 只改提示词文字 |
| Orca：权限只是对各家 CLI 原生参数的薄映射 | Clef 的 agy `auto` 模式和 `rm` 禁止列表不完全是薄映射 | 见 P10 |
| Orca：编排说明放在按需加载的 skill 里，工具命令本身很短 | Clef 的工具描述太长 | 见 O5 |
| Orca：`.worktreeinclude`：字面路径 + `git check-ignore` + APFS 克隆 | 带上 .env 和 node_modules | 见 P3 |
| Orca：工作区环境变量 `ORCA_WORKTREE_PATH` | 按工作树区分端口 | 见 O7 |
| Orca：托管 Node 运行时 + 镜像环境变量 | 没有 Node 时能下载，国内能用 | 见 C1 |
| Orca：用 `env -0` 加 NUL 分隔探测环境、探测标记变量、保存原始 PATH | 登录 shell 探测更稳 | 见 C3 |
| Orca：仓库里放一个 Homebrew Cask 文件 | 不另建 tap 仓库就能 `brew install` | 可选，见 C8 |
| T3：provider 设置里可以手填可执行文件路径 | 版本管理器装的 CLI 的兜底 | 见 C4 |
| T3：mise/fnm 的环境变量、DEBUG trap、`detached`、`SHELL` 为空时的兜底 | 登录 shell 探测更稳 | 见 C3 |
| T3：首次运行只要求准备好一个 Agent | 新用户知道下一步做什么 | 轻量版，见 C7 |
| T3：`curl \| sh` 一行安装 | 避开浏览器下载带来的隔离拦截 | 见 C8 |
| T3：`NODE_USE_ENV_PROXY` 和 Happy Eyeballs 超时 | 代理和 IPv6 网络下能连上 | 见 C12 |
| T3：Node 26 的 `fetch` 默认走 HTTP/2，需要强制退回 HTTP/1.1 | Clef 零依赖，不能用 undici 包 | 实测后改用 `node:https`，见 C12 |
| T3：`module.enableCompileCache` | 冷启动更快 | 可选，见 O12 |

## 四、明确不学（会让 Clef 变重）

- **Bots、定时自动化、Slack/Linear/GitHub 集成**：属于另一类产品。
- **云端 VM、SSH 远程、手机端、配对服务器、T3 Connect**：Clef 的定位是本机编排桥。
- **setup / archive 脚本 + 信任哈希审批**：脚本会执行仓库里的代码，安全上必须配一整套审批流程，太重。
- **插件系统、主题市场、40 多种 Agent 适配、ACP 注册表**：Clef 只维护 6 个 driver。
- **原生聊天和终端双模式切换**：Clef 已有终端接管，够用。
- **后台浏览器、虚拟光标**（文章里的 Ego Lite / Cua Driver）：P1 修好后，用户装的这类工具在 Worker 里自然可用。Clef 的方式是**编排，而不是包揽**。
- **代码质量棘轮、端口扫描与转发、主进程卡死看门狗、Effect 框架**：规模不匹配。
- **同一个 provider 开多个实例（多账号）**：属于暂不处理的额度问题。
- **完整的欢迎页、"环境诊断"面板、"更新 Node"按钮**（agy 建议删掉）：C7 的卡片和设置页里两行文字就够了。
- **启动时同步等待登录 shell 探测（5 秒 + 20 秒重试）**：改为后台探测（C3）。
- **解析 `ps lstart` 判断进程**：受系统语言影响，改为核对命令行（P7）。
- **按架构分别出包**：要么出通用包，要么不支持（C10）。
- **自动切换端口**：只把错误提示写清楚（C13）。

## 四之二、已排查、无需改动

- **监控服务安全**：只监听 `127.0.0.1`，校验 Host 白名单、Origin 和 `Sec-Fetch-Site`，写操作还要求令牌（[server.mjs:79-85, 1098-1111](../monitor/server.mjs)）。
- **自动更新的校验**：校验 SHA-256，并执行 `codesign --verify --deep --strict`；默认只检查、不自动安装。安装路径和架构命名的问题见 C8、C10。
- **终止会话**：发信号前会核对命令行，不会误杀别的进程（[runner.mjs:1038](../core/runner.mjs)）。路径含空格时的问题见 C13。
- **单个会话的日志**：超过阈值会轮转（[store.mjs:371](../core/store.mjs)）。
- **桌面端 WebView 桥接**：只接受主框架和本机来源的调用，每个动作都有字段白名单，命令由服务端生成（[main.swift:508-560](../desktop/Sources/main.swift)）。
- **Markdown 渲染**：先整体转义，链接只放行 `http(s)`（[app.js:341-400](../monitor/app.js)）。
- **接入 CLI 的方式**：通过官方的 `claude mcp add` / `codex mcp add` 完成，配置文件格式不对时不会用空对象覆盖。锁不会过期见 C13，符号链接问题见 O11。
- **原生会话扫描**：按文件签名缓存。
- **直连 API**：`redirect: "error"`，API Key 会脱敏。代理问题见 C12。

---

## 五、实施顺序与验收（按 agy 建议重排：先止血，再补 CI，然后按闭环推进）

### 第一阶段：干净的 Mac 能跑通

| 步骤 | 项目 | 预估 | 验收 |
| --- | --- | --- | --- |
| **1 止血** | C2 sqlite 改 try 导入、最低版本 22.13；C11 Codex 默认模型改为空；C3 第 4 点 `.command` 改为追加 PATH；C13 锁过期、空格正则、端口提示 | +20 | 用 Node 22.12 启动监控服务不崩溃；新账号的 Codex 能直接启动；授权脚本里 `.zprofile` 的 PATH 还在；路径含空格的假 Worker 能被中断；残留的锁 10 秒后自动回收 |
| **2 CI 护栏** | C9：`clean-smoke.sh`；CI 跑全量回归，并发 4；分别用 22.13.0 和最新 LTS（`lts/*`）测试；README 改为 `--standalone` | +30 | CI 日志里能看到全部测试；打包后的 App 在空 HOME、最小 PATH 下启动成功；本地连续全量跑 3 次没有偶发失败 |
| **3 PATH 统一** | C3 后台探测登录 shell，统一 `resolveCliBin`，装完后重新探测；C6 超时 10 秒；C4 可执行文件路径；C12 代理，以及 Node 26 流式实测（复现时改用 `node:https`） | +75～105 / −45 | 只有 `~/.zprofile` 才能找到的 CLI，检测和执行解析到同一个路径；应用内装完不重启也能用；填写路径后检测和执行都用这个路径；shell 人为慢 5 秒时不误报；设置 `HTTPS_PROXY` 后直连 API 能通；Node 26 下流式对话中途停顿不报错 |
| **4 Node 下载与安装** | C1 托管运行时（最新 LTS）+ clef-watch；C8 `install.sh`、`~/Applications` 兜底、更新器改为当前路径、README 快速开始 | +230～300 | 在新建的 macOS 用户（没有 Node）里首次打开：出现下载按钮，有进度、能取消，校验后进入新建会话页；断网时显示手动安装方法和重试按钮；用 `curl \| sh` 安装后不被 Gatekeeper 拦截 |
| **5 引导与兜底** | C7 一键启用卡片；C5 修正后的 git 检查和 git 身份兜底；P8 MCP 路径健康检查 | +60 | 全新状态下打开就能看到已安装的 CLI 并一键启用；没装命令行工具的用户启动会话时不弹系统对话框；没有 git 身份也能合并成功；node 路径失效时显示"需要修复" |

### 第二阶段：功能闭环与减重

| 步骤 | 项目 | 预估 | 验收 |
| --- | --- | --- | --- |
| **6 默认开放** | P1 Worker 继承用户 MCP（只读模式显式禁用 `clef`，Claude 用合并后的配置）；P10 只拦截不可逆命令 | +10～30 | 假 CLI 测试：只读 Worker 不含 clef；可写 Worker 的 clef 带有 worker 身份；用户的其他 MCP 都在；`auto` 模式下 `rm tmp.txt` 能执行，`git push --force` 仍被拦。真实 Codex/Claude 各跑一次 |
| **7 工作树闭环** | P9 git 公共目录加入可写目录；P4 空仓库 / detached HEAD；P6 有工作树时拒绝删除；P3 `.worktreeinclude` | +80 | 真实 Codex/agy 能在工作树里提交；空仓库自动退回排队；删除时返回 409；`.env` 和 `node_modules` 被克隆进工作树，未被忽略的文件被拒绝 |
| **8 健壮性** | P7 存活判断；O11 三处符号链接；O6、O7、O8；P5 | +65 | PID 被复用时会话判定为已退出；写入后符号链接仍是符号链接；删除会话时 rollout 一起删除；10 分钟无事件时出现提示；审查默认交给另一个 driver |
| **9 减重** | O5 工具描述瘦身；O1～O3、O9；O12 可选 | 以删除为主 | `tools/list` 低于 1 万字符，MCP 测试全部通过；仓库里不再新增设计稿 |
| — | C10 只改 README 说明 | +2 | — |

**合计**：第一阶段约 +415～515 / −45 行，其中 C1 的 Swift 代码约占一半；第二阶段约 +155～175 行，O5 会删掉一大段文字。不增加任何 npm 依赖或新的配置格式（`.worktreeinclude` 是现成约定）。安装包大小不变。

---

## 六、决定（已定稿）

决定 8 由你确认；其余 10 项按推荐选项定稿，实施前仍可修改。

| # | 决定 | 结论 |
| --- | --- | --- |
| 1 | P1 的"干净 Worker"开关 | **不加，统一继承**用户 MCP（agy 也同意） |
| 2 | P3 的 setup 脚本 | **不做**，只做 `.worktreeinclude` + APFS 克隆 |
| 3 | P4 空仓库 / detached HEAD | **自动隔离时退回排队，明确要求工作树时报错** |
| 4 | O1 设计稿 | **今后不进仓库**，从当前版本中删掉旧版设计稿（历史保留） |
| 5 | P6 删除有工作树的会话 | **拒绝删除**，提示先合并或放弃 |
| 6 | O8 静默提示阈值 | **固定 10 分钟**，不加设置项 |
| 7 | 范围 | **先做第一阶段**（干净电脑能跑），再做第二阶段 |
| 8 | C1 下载哪个 Node 版本 | ✅ 你已确认：**始终取最新 LTS**（今天是 v26.14.0）。配套措施：CI 同时测最新 LTS（C9）；在 Node 26 上实测直连 API 的流式对话，能复现就改用 `node:https`（C12） |
| 9 | C8 安装方式 | **只加 `install.sh`**，不加 Homebrew Cask，不买 Developer ID |
| 10 | C10 Intel Mac | **暂不支持**，README 写明 |
| 11 | P10 `auto` 模式默认限制 | **只拦截真正不可逆的命令**：去掉 `rm`/`rmdir`，给 agy 的白名单补上常用命令 |

## 附：其他观察（暂不列入方案）

- 合并时自动生成的 `clef: <title>` 提交带了 `core.hooksPath=/dev/null`（[worktrees.mjs:7](../core/worktrees.mjs)），会跳过用户的 pre-commit 钩子。按"默认开放"可以保留，这里只是记录。
- 文章提到 Google 可能限制第三方工具接入的 Antigravity 账号。Clef 调用的是官方 `agy` CLI，不直接调用 Google 的接口，风险低。
- dsh 的遥测默认关闭，与文章"装完先关遥测"的建议一致。
- 前端轮询间隔为 1 秒、2.5 秒、15 秒，服务端每次都要构建完整的快照才能算出 ETag。会话到几百个时可能需要缓存。**未实测。**
- "打开终端""CLI 授权"生成的临时脚本用完不删，macOS 会定期清理，影响很小。
- macOS 上 undici 的 `setTypeOfService` 偶尔会抛 `EINVAL`（T3 Code 专门处理了）。Clef 没有观察到，先不处理。
