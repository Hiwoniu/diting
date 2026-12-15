# 多 Agent 接入方案

> 2026-12-05。目标：本机装的、以及同类的 AI Agent 都能进"等我"队列。读得到会话的直接读；读不到的，靠旁听系统通知兜底。

## 一、现状

已接：Claude Code、Codex（含 ChatGPT 桌面版）、OpenCode、Cursor 命令行、Antigravity、豆包。
信源已是注册表（`src/sources/registry.ts`），但六个信源都写在这一个文件里，设置开关的类型也是写死的六个键。

## 二、本机调研结果

| Agent | 包标识 | 数据在哪 | 形态 | 档位 |
| --- | --- | --- | --- | --- |
| WorkBuddy | com.tencent.workbuddy.mac | `~/.workbuddy/projects/<目录名>/<会话号>.jsonl`（另有 `~/.workbuddy-ai`） | 逐行记录：message / function_call / function_call_result / reasoning / ai-title / acp-terminal-state（带 stopReason），每行有 cwd、sessionId、毫秒时间戳 | A 全文 |
| CodeBuddy | — | `~/.codebuddy/projects`（本机暂无会话） | 与 WorkBuddy 同一套格式 | A |
| Qoder / Qoder CN | com.qoder.app / com.qodercn.app | `~/.qoder/projects`、`~/.qoder-cn/projects/<目录名>/<会话号>.jsonl`；`~/Library/Application Support/com.qodercn.app.stable/main.sqlite` | 逐行记录，目录结构像 Claude Code | A |
| QwenWork | 待查 | `~/.qwenwork/`、`~/Library/Application Support/QwenWork/data/agents.db` | SQLite | A 或 B |
| Kiro | dev.kiro.desktop | `~/.kiro/sessions/<哈希>/sess_*/session.json` + `~/.kiro/session-index/*.jsonl` | JSON，有标题、工作目录、时间 | A |
| Trae CN | 待查 | `~/Library/Application Support/Trae CN/ModularData/ai-agent/database.db` | SQLite | A 或 B |
| 豆包工作 | 待查（`~/Applications` 下的"豆包工作浏览器"） | `~/Library/Application Support/DoubaoWork/Default/IndexedDB/chrome_doubaowork-chat_0.indexeddb.leveldb`；另有 `magpie-doubao-work/profile` | 和豆包同一套 IndexedDB | B 只有标题和时间 |
| Coze（扣子） | 待查 | `~/Library/Application Support/Coze/IndexedDB`、`~/.coze` | IndexedDB | B |
| StepCode | com.stepfun.stepcode | `~/.stepcode/agent` | 待查 | A 或 B |
| ZCode | 待查 | `~/.zcode/v2`、`~/.zcode/cli` | 待查 | A 或 B |
| T3 Code | 待查 | `~/.t3/userdata` | 待查 | A 或 B |
| Pi | — | `~/.pi/agent`（今天还在更新） | 待查 | A |
| OpenClaw | — | `~/.openclaw/state` | 待查 | A 或 B |
| Namiwork（纳米） | com.qihoo.namiwork.desktop | `~/.namiwork/agents/<agent>/sessions/<账号>/<会话号>.jsonl`（同目录 `_session-meta.json` 存标题；`data/sessions/sessions.db` 实测是空的，不读） | 逐行记录，和 Pi 同一套格式（实测） | A 全文 |
| Grok Bot | com.anysphere.sand | `~/.grokbot` | 待查 | B 或 C |
| Orca | com.stablyai.orca | `~/.orca` | 待查 | B 或 C |
| Gemini 桌面版 | com.google.GeminiMacOS | `~/Library/Application Support/com.google.GeminiMacOS` | 待查 | C |
| DeepSeek Harness | com.deepseek.dsh | `~/.dsh` | 待查 | A / B / C |
| Gugu、千帆等 | — | `~/.gugu`、`~/.qianfan` | 待查 | 读得到就接，读不到归 C |

"待查"的由负责那一组的子代理自己打开真实文件确认。

## 三、三档接入

- **A 全文**：读得到每一轮对话。产出完整的 `Session` + `Agg`（最后一句话、最后回复、停下原因），续接卡由内置 AI 写。
- **B 只有列表**：只有标题、时间、未读。`bodyless: true`，续接卡照实写，不让 AI 猜。做法照抄豆包。
- **C 读不到**：本地没有可读的会话数据（纯云端、加密、或格式认不出）。靠**旁听系统通知**：这个应用弹了"完成了 / 需要你确认"之类的通知，就当它有一件事在等你。

通知旁听同时给 A、B 档加一层信号：B 档本来分不清"在跑"还是"停了"，通知到了就能确定是停了等你。

### 通知旁听怎么做（只读）

- 外壳程序（`shell/`）已经有辅助功能权限。新增一个旁听器：用辅助功能观察通知中心（`com.apple.notificationcenterui`）新出现的横幅，取出应用名、标题、正文，POST 给本机服务 `/api/notice`。
- 外壳先按名单筛：启动和每次心跳时 GET `/api/notice/apps`（同样只收本机、带令牌），拿到注册表里所有声明了 `notice` 的包标识和应用名（去空白、转小写，和服务端 `noticeSource` 用同一个归一化函数），只发名单内应用的通知；名单还没拉到时一条都不发。
- "新的一条"按看得见的横幅算：一个内容从看不见变成看得见就报一次，一直挂着的不重复报。通知中心面板开着时一条都不报，只记进"看得见"，"看得见"里的旧内容也不过期，关面板后还挂着的横幅不重报。认面板按结构不按文字：通知条目（子角色 `AXNotificationCenter…` 的组）之外出现 `AXButton` / `AXMenuButton`（面板独有的"编辑小组件""清除通知…"；横幅自己的按钮在条目里，不算），或一屏超过 4 条（兜底），任一成立就算；判成面板后 1 秒内仍按面板算。已知取舍：面板开着的这段时间里新到的通知不上报。服务端只挡 5 秒内的重复投递，更晚到的同内容通知是新通知。
- 只看，不点、不关、不改系统通知设置，不碰别的应用的通知配置。
- 服务端把通知存在 `~/谛听/.cache/notices.jsonl`（留 7 天），按包标识或应用名对到信源。
- 对到 A/B 档信源：找标题最匹配、且最后更新时间早于通知的那条会话，标成"等你"，提示里写通知原文。对不上具体会话就不动（A 档从不合成会话；B 档只在本轮一条会话都没读到时按 C 档的办法合成）。`notice.also` 列出这个应用的通知还能对哪些别的信源的会话（豆包填 `['doubaowork']`：豆包"任务"模式的会话归豆包工作读，通知却是豆包主程序发的）；只算本轮启用中的信源，候选和本信源的会话混在一起挑（同分先本信源），一条通知只标一条会话、一条会话只认最新的通知；合不合成仍只看本信源自己的会话数。
- 对到 C 档信源：按"应用 + 通知标题"合成一条 bodyless 会话（`key: notice:<信源>:<标题哈希>`），归到该应用的虚拟项目；同一标题的新通知只刷新时间。用户"看过了"之后，要等下一条新通知才重新进队。
- 没有辅助功能权限时：C 档信源在信源页上写"需要辅助功能权限才能旁听通知"，其余不受影响。
- 只认注册表里声明了 `notice` 的应用，别的应用的通知一概不收、不存。

## 四、架构改动

1. **一个信源一个文件**。`src/sources/<id>.ts` 默认导出 `AgentSource`；`registry.ts` 只负责按顺序汇总。新接一个 Agent = 新增一个文件 + 汇总处加一行。
2. **设置开关放开**。`Settings.sources` 改成"已知键 + 任意信源编号"，新信源默认开；`defaults()` 从注册表生成，接口和设置页不再写死名单。设置页的信源列表、图标颜色按 `w.sources` 动态出，新信源给一个默认的首字图标。
3. **公共件 `src/sources/common.ts`**：
   - `listSession()`：从"编号、标题、创建 / 更新时间、未读"造一条 bodyless 会话（从豆包里抽出来）；
   - `virtualRoot(name)`：没有工作目录的对话归到 `/<应用名>` 虚拟项目；
   - `memo` / `fileKey`：库没变就不重读（从 registry 里搬出来）；
   - `appRunning(pattern)`：看进程在不在；
   - `readJsonl(file, fromOffset)`：增量读逐行记录。
4. **`AgentSource` 新增**：`notice?: { bundles: string[]; names: string[]; only?: boolean; also?: string[] }`（`only` = C 档，全靠通知；`also` = 通知还能对哪些别的信源的会话）。
5. **通知通道**：`src/sources/notices.ts`（存取、匹配、合成会话）+ `shell/NoticeTap.swift`（旁听）+ `server.ts` 加 `/api/notice`（只收本机、带令牌）+ `sense.ts` 在各信源扫完后套一遍通知。
6. **去对话**：每个新信源至少填 `open.app`；有续接命令或直达链接的填上；都没有就只把程序调到前面。

## 五、不变的原则

- 只读。所有库只读打开或拷快照再读；不改任何 Agent 的配置，不装钩子。
- 一个信源出错只标自己"读取出错"。
- 没装的应用：信源页上写"没有发现"，不报错。
- 每个信源带测试：用造的样例文件测解析，不依赖本机真实数据。

## 六、分工

| 步 | 谁 | 做什么 | 只动这些文件 |
| --- | --- | --- | --- |
| 0 | 地基（1 个，先跑完） | 第四节 1–4；把现有六个信源拆成各自文件；给下面每个新信源建好空壳文件并在汇总处登记；通知通道留好接口空壳 | registry / config / common / sense / server / web / 现有测试 |
| 1a | 腾讯系 | workbuddy、codebuddy | `src/sources/workbuddy.ts`、`codebuddy.ts` + 测试 |
| 1b | 阿里系 | qoder（含 CN）、qwenwork | `qoder.ts`、`qwenwork.ts` + 测试 |
| 1c | 编辑器系 | kiro、trae | `kiro.ts`、`trae.ts` + 测试 |
| 1d | 字节系 | doubaowork（豆包工作）、coze | `doubaowork.ts`、`coze.ts` + 测试（可复用 `doubao-idb.js`） |
| 1e | 命令行与小众 | stepcode、zcode、t3code、pi、openclaw | 各自文件 + 测试 |
| 1f | 其余桌面应用 | namiwork、grokbot、orca、gemini、deepseek、gugu；读不到的定为 C 档 | 各自文件 + 测试 |
| 1g | 通知通道 | 第三节"通知旁听"全部 | `notices.ts`、`shell/NoticeTap.swift`、`shell/main.swift`、`shell/build.sh`、`sense.ts`、`server.ts` 的 `/api/notice` + 测试 |
| 2 | 验证（1 个，最后跑） | 全量测试、真实数据扫一轮、核对只读原则、编译外壳、实际看信源页 | 只读，发现问题回报 |

1a–1g 并行，互不碰对方文件。全部在当前工作区直接改，不提交。

## 七、验证情况（2026-12-05）

- **用真实数据验证过**：Claude Code、Codex、OpenCode、Cursor、Antigravity、豆包、豆包工作、WorkBuddy、Qoder CN、Pi、DeepSeek、Grok Bot、Kiro、纳米Work；通知通道（Claude 的真实横幅、通知中心面板不误报）。
- **只用样例测过**（本机没装、没登录或没配模型，用户决定先到这，用到哪个再核对）：CodeBuddy、ZCode、QwenWork、咕咕、Gemini CLI、StepCode、OpenClaw。纳米Work 的教训：照空库推出来的读法，真有对话时可能对不上，核对时以真实文件为准。
- **豆包不发完成通知**：系统里豆包的通知和横幅都开着，实测任务完成后没有任何系统通知，通知中心的历史里也没有豆包的条目。豆包、豆包工作只靠读会话列表；`also: ['doubaowork']` 保留，只有测试覆盖，等豆包哪天发通知了才用得上。
