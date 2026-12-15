import { clip, dayKey } from './util.ts';

export type DayAgg = { cost: number; agentMs: number; turns: number; waitMs: number; waitN: number };

// 一个会话文件读出来的聚合信息。只保留写续接卡和统计需要的东西，不保留全文。
export type Agg = {
  sessionIds: string[];
  cwd: string;
  branch: string;
  entrypoint: string;
  model: string;
  title: string;
  firstTs: number;
  lastTs: number;
  firstPrompt: string;
  lastPrompt: string;
  lastPromptTs: number;
  prompts: number;
  promptTs: number[];       // 人发话的时间点，用来算"切换次数"
  turnStartTs: number;      // 当前这一轮从什么时候开始
  turnEndTs: number;        // 当前这一轮 Agent 最后一次动作的时间
  lastTexts: string[];      // 这一轮里 Agent 最后说的几段话
  pendingTool: string;      // 发出去还没有结果的工具调用
  pendingToolTs: number;
  lastStop: string;         // end_turn / tool_use / interrupted …
  interrupted: boolean;
  tools: number;
  files: string[];          // 这一轮改过的文件
  cost: number;
  tokens: number;
  byDay: Record<string, DayAgg>;
  units: Record<string, Record<string, number>>; // 按天、按模型累计的用量（折算成输入 token 当量）
  unpriced: boolean;        // 有用量但不知道单价
  // 对话记录（只给搜索和预览用）：你说的每句话、Agent 每一轮最后说的那段，各自截短，最多 LOG_MAX 条
  log: LogLine[];
};
export type LogLine = { r: 'u' | 'a'; t: string; ts: number };
export const LOG_MAX = 400;
function logPush(agg: Agg, line: LogLine) {
  agg.log.push(line);
  if (agg.log.length > LOG_MAX) agg.log.splice(1, 1); // 留住第一句（会话从哪开始的）
}

export function emptyAgg(): Agg {
  return {
    sessionIds: [], cwd: '', branch: '', entrypoint: '', model: '', title: '',
    firstTs: 0, lastTs: 0, firstPrompt: '', lastPrompt: '', lastPromptTs: 0, prompts: 0, promptTs: [],
    turnStartTs: 0, turnEndTs: 0, lastTexts: [], pendingTool: '', pendingToolTs: 0, lastStop: '', interrupted: false,
    tools: 0, files: [], cost: 0, tokens: 0, byDay: {}, units: {}, unpriced: false, log: [],
  };
}

function bucket(agg: Agg, ts: number): DayAgg {
  return (agg.byDay[dayKey(ts || Date.now())] ||= { cost: 0, agentMs: 0, turns: 0, waitMs: 0, waitN: 0 });
}

// 一条新的提示到达：结束上一轮（记下 Agent 跑了多久、它等了人多久），开始新一轮。
export function noteHumanPrompt(agg: Agg, ts: number, text: string, human = true) {
  if (agg.turnStartTs && ts) {
    const end = agg.turnEndTs || agg.turnStartTs;
    const b = bucket(agg, agg.turnStartTs);
    b.agentMs += Math.max(0, end - agg.turnStartTs);
    b.turns++;
    if (human && ts > end) { const w = bucket(agg, ts); w.waitMs += ts - end; w.waitN++; }
  }
  if (ts) { agg.firstTs ||= ts; agg.lastTs = Math.max(agg.lastTs, ts); }
  agg.turnStartTs = ts; agg.turnEndTs = 0;
  agg.prompts++;
  if (!agg.firstPrompt) agg.firstPrompt = clip(text, 600);
  agg.lastPrompt = clip(text, 2000);
  agg.lastPromptTs = ts;
  if (text) logPush(agg, { r: 'u', t: clip(text, 500), ts });
  if (human && ts) { agg.promptTs.push(ts); if (agg.promptTs.length > 400) agg.promptTs.shift(); }
  agg.lastTexts = []; agg.pendingTool = ''; agg.pendingToolTs = 0; agg.lastStop = ''; agg.interrupted = false; agg.files = [];
}

export function noteAgentActivity(agg: Agg, ts: number, texts: string[], tool: string, stop: string) {
  if (ts) { agg.turnEndTs = Math.max(agg.turnEndTs, ts); agg.lastTs = Math.max(agg.lastTs, ts); }
  for (const t of texts) { agg.lastTexts.push(clip(t, 1500)); if (agg.lastTexts.length > 3) agg.lastTexts.shift(); }
  // 一轮里 Agent 会说好几段，只留最后一段（通常是结论）
  const last = texts.filter(Boolean).at(-1);
  if (last) {
    const prev = agg.log.at(-1);
    if (prev && prev.r === 'a') { prev.t = clip(last, 800); prev.ts = ts || prev.ts; }
    else logPush(agg, { r: 'a', t: clip(last, 800), ts });
  }
  if (tool) { agg.pendingTool = tool; agg.pendingToolTs = ts; }
  if (stop) agg.lastStop = stop;
}

export type Session = {
  key: string;
  id: string;
  agent: string;            // 信源编号，对应 sources/registry.ts 里的 id
  agentLabel: string;
  file: string;
  cwd: string;
  title: string;
  state: 'running' | 'waiting' | 'closed';
  hint: string;
  since: number;
  lastTs: number;
  pid?: number;
  entrypoint?: string;
  subagents?: number;
  partial?: boolean;
  origin?: string;
  agg: Agg;
  // 归并后填上
  projectId?: string;
  worktree?: string;
  // 显示用的标题：会话本身没有像样的标题（只是第一句话截断）时，由 titles.ts 概括一个。跳转、找对话仍用 title
  nice?: string;
};
