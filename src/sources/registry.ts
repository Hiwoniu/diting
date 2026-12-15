// 信源注册表：按顺序汇总各信源。每个 Agent 一个文件（src/sources/<id>.ts，默认导出 AgentSource），
// 怎么读、读到什么状态、要盯哪些目录、怎么把人带回那条对话，都写在那个文件里。
// 接一个新 Agent：新增 src/sources/<id>.ts，再在下面 SOURCES 里加一行。设置开关按 id 自动生成，默认开。
// sense.ts / projects.ts / cards.ts 只认这里的描述，不再按 Agent 名字写分支。
import { registerAgentSources } from '../config.ts';
import type { AgentSource } from './types.ts';
import claude from './claude.ts';
import codex from './codex.ts';
import opencode from './opencode.ts';
import cursor from './cursor.ts';
import antigravity from './antigravity.ts';
import doubao from './doubao.ts';
import workbuddy from './workbuddy.ts';
import codebuddy from './codebuddy.ts';
import qoder from './qoder.ts';
import qwenwork from './qwenwork.ts';
import kiro from './kiro.ts';
import trae from './trae.ts';
import doubaowork from './doubaowork.ts';
import coze from './coze.ts';
import stepcode from './stepcode.ts';
import zcode from './zcode.ts';
import t3code from './t3code.ts';
import pi from './pi.ts';
import openclaw from './openclaw.ts';
import namiwork from './namiwork.ts';
import grokbot from './grokbot.ts';
import orca from './orca.ts';
import gemini from './gemini.ts';
import deepseek from './deepseek.ts';
import gugu from './gugu.ts';

export type { AgentSource, ScanCtx, ScanResult, WatchSpec, OpenSpec, LinkSession, NoticeSpec } from './types.ts';

// 信源页按这个顺序列出
export const SOURCES: AgentSource[] = [
  claude, codex, opencode, cursor, antigravity, doubao,
  workbuddy, codebuddy, qoder, qwenwork, kiro, trae, doubaowork, coze,
  stepcode, zcode, t3code, pi, openclaw, namiwork, grokbot, orca, gemini, deepseek, gugu,
];

// 设置里的开关从这里生成（config.ts 不反过来 import 注册表，免得循环引用时信源模块读到还没初始化的 SRC）
registerAgentSources(SOURCES.map((s) => s.id));

const byId = new Map<string, AgentSource>(SOURCES.map((s) => [s.id, s]));
export function sourceOf(agent: string): AgentSource | undefined { return byId.get(agent); }
