// StepCode（阶跃星辰，com.stepfun.stepcode）：桌面应用，内核是 Pi 的分支（step-harness，会话格式版本同为 3）。
// 会话记录在 ~/.stepcode/agent/sessions/--<工作目录>--/<时间>_<会话号>.jsonl，和 Pi 一模一样，解析直接用 pi.ts。
// （~/.stepcode/agent/index/session-search.v1.db 是它给这些文件建的搜索索引，用不上。）只读。
import os from 'node:os';
import path from 'node:path';
import type { AgentSource } from './types.ts';
import { makePiScanner } from './pi.ts';

// STEP_CODING_AGENT_SESSION_DIR 是 StepCode 自己认的环境变量；测试用 DITING_STEPCODE_SESSIONS 指到样例目录
export const stepcodeSessionsDir = () =>
  process.env.DITING_STEPCODE_SESSIONS || process.env.STEP_CODING_AGENT_SESSION_DIR || path.join(os.homedir(), '.stepcode', 'agent', 'sessions');
// 桌面应用本体，或它起的本机服务（Resources/server）
export const STEPCODE_PROC = /StepCode\.app\/Contents\/(MacOS\/StepCode(\s|$)|Resources\/server\/)/;

// 桌面应用：会话一直列在左侧栏，关了程序也还在，所以"等你"不看进程在不在
const sc = makePiScanner({ agent: 'stepcode', agentLabel: 'StepCode', dir: stepcodeSessionsDir, cache: 'scan-stepcode.json', proc: STEPCODE_PROC, needProc: false });

const source: AgentSource = {
  id: 'stepcode', name: 'StepCode',
  reads: () => '读会话记录文件和进程',
  scan: sc.scanCtx,
  watch: sc.watch,
  afterScan: sc.save,
  // Info.plist 里没有注册链接协议，只能把程序调到前面
  open: { app: () => 'StepCode' },
  notice: { bundles: ['com.stepfun.stepcode'], names: ['StepCode', '阶跃 StepCode'] },
};
export default source;
