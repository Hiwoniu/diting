# 谛听

[![谛听 · 踏云 · 翡翠](assets/app-icon/png/diting-128.png)](assets/app-icon/README.md)

注意力前台。同时开着很多 Agent、很多项目时，菜单栏上只给一个数字：有几件事在等你。点开是一张卡（它做了什么、要你定什么）和三个键，一次只看一件。

功能与已知边界见 `docs/功能与目的.md`，架构与只读约束见 `docs/设计.md`，多 Agent 接入与通知旁听方案见 `docs/多Agent接入方案.md`，原生悬浮窗动效样板在 `design/mobbin/v2/float.html`。

## 怎么跑

需要 Node 24 以上（直接跑 `.ts`，没有任何 npm 依赖）和 Xcode 命令行工具（编菜单栏壳用）。

```bash
sh shell/build.sh          # 编出 build/谛听.app
open build/谛听.app         # 菜单栏显示踏云图标和待处理件数，服务没在跑会自动拉起来
```

只要服务、不要菜单栏：

```bash
bin/diting serve           # http://127.0.0.1:4517/
```

命令行（都支持 `--json`）：`bin/diting status | next | list | projects | inbox | plan | sources | capture "一句话"`。

- 点菜单栏图标：悬浮窗（原生，macOS 26 上是液态玻璃），一张卡三个键——去对话 ⏎ / 看过了 E / 稍后 H；J / K 翻下一件；L 摊开全部；Z 撤销；⌘O 打开主窗口；Esc 关。右键菜单可以把它钉在桌面角上。
- 主窗口左侧栏分为 **等我 / 收件箱 / 项目 / 计划 / 回顾** 五页（外加设置与快捷键面板 `?`）：等我、收件箱、项目采用左列表 + 右详情结构，⌘K 呼出命令面板（问一句 / 速记 / 切页），`G` + `W/I/P/L/R` 切页，`J/K` 翻条目。
- `ctrl+alt+space`：速记小窗（在设置里改，改完重开菜单栏程序）。
- 菜单栏壳内置**系统通知旁听**（需辅助功能权限，只读观察已登记应用的通知横幅）与**久坐提醒**（默认连续用电脑 50 分钟提醒休息 3 分钟，可在设置里开关与调整）。
- 手机：服务启动时会打印带口令的局域网地址，设置里也有。只能改状态，录入走闪念速记。

没有装开机自启。想要的话把 `build/谛听.app` 拖进"系统设置 → 通用 → 登录项"。

## 它读什么、写什么

只读：

| 信源 | 读的东西 |
| --- | --- |
| Claude Code | `~/.claude/projects` 的会话记录、`~/.claude/sessions` 的进程登记 |
| Codex | `~/.codex/sessions` 的会话记录（含 ChatGPT 桌面版里的 Codex 线程） |
| OpenCode | 本地数据库的快照副本 |
| 其他 Agent 信源 | 通过 `src/sources/registry.ts` 注册表接入（Antigravity、Cursor、豆包 / 豆包工作、WorkBuddy / CodeBuddy、Qoder、QwenWork、Kiro、Trae、Coze、StepCode、ZCode、T3 Code、Pi、OpenClaw、纳米Work、Grok Bot、Orca、Gemini、DeepSeek、咕咕等，读不到本地会话的走系统通知旁听；详见 `docs/多Agent接入方案.md`） |
| 微信 | 助手库里整理好的摘要、待办、约定（不碰聊天库） |
| 闪念速记 | 语音闪念 |
| 白泽 | 选题数和发布排期 |
| 飞书 | 你同意并指定的群、日历（默认关，见下） |

只写 `~/谛听/`：一件事一个 Markdown 文件，分 `项目 / 收件箱 / AI建议 / 想法池 / 计划 / 方向 / 回顾 / 对话` 几个文件夹，外加 `设置.json`、`状态.json` 和可以随时删掉重建的 `.cache/`。直接用编辑器改这些文件也行，服务会重新读。

不会碰：各 Agent 的配置、钩子、MCP 注册，系统通知设置，其他应用的数据。

## 内置 AI

只有一个。通过本机的 `claude -p` 调用（默认 sonnet），不给任何工具，不留会话记录，工作目录在 `~/谛听/.ai`，它自己的调用不会出现在队列里。它负责：写续接卡、判断消息和你有没有关系、给速记归类、评估想法、带回顾、回答问题。AI 的建议都要你点了才生效。设置里可以整个关掉，关掉后续接卡按规则摘。

## 飞书

默认什么都不读、什么都不发。

1. 读消息：在设置里点"我同意读取"，填要读的群，再用一个不重要的群实测"读了会不会标已读"。测完之前不会自动读任何群。
2. 发消息（每日汇总、P0 卡住提醒）：设置里打开推送并填自己的 open_id 才会发，只发给你自己。可以先"空跑一次"看会发什么。

## 目录

```
bin/diting                    启动脚本
assets/app-icon/              「踏云 · 翡翠」原图、各尺寸 PNG 和图标导出脚本
src/                          服务：sense（读会话）、queue（排队）、cards（续接卡）、understand（AI 归类）、review、push、appicon、server
src/sources/                  各个信源与通知旁听（注册表在 registry.ts）
web/                          主窗口和速记的 v2 网页界面（v2.css + app/core/wait/inbox/projects/pages.js）；web/legacy/ 是手机端页面
shell/                        Swift 菜单栏壳（含通知旁听 NoticeTap.swift、久坐提醒 BreakGuard.swift）；shell/float/ 是原生悬浮窗
test/                         node --test test/*.test.ts
docs/                         功能说明、架构设计与多 Agent 接入方案
design/mobbin/v2/float.html   原生悬浮窗的动效样板
```

## 许可证

[MIT](LICENSE)
