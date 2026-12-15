// 信源的类型。单独放一个文件：各信源文件和注册表都要用，放进 registry.ts 会形成循环引用。
import type { Settings } from '../config.ts';
import type { Session } from '../types.ts';
import type { Procs } from './agents.ts';

export type ScanCtx = { settings: Settings; procs: Procs; budgetBytes: number };
// tag：信源页上那句"已接上 · …"；pending：还没读完、留给下一轮的文件数
export type ScanResult = { sessions: Session[]; ok: boolean; tag: string; note?: string; pending?: number };
// 盯住一个目录，有变化就提前收一轮。filter 按变化的文件名筛
export type WatchSpec = { dir: string; recursive?: boolean; filter?: (file: string) => boolean };

// "去对话"要用的东西。全部可选：都没有就只能给提示，让人自己切回去
export type OpenSpec = {
  // 续接命令的尾巴（会话号已经转义过），前面会拼上 cd 到工作目录
  resume?: (sid: string) => string;
  // 要调到前面的程序（open -a 的名字）
  app?: (se: Session) => string;
  // 给人看的程序名，默认就是 app
  appName?: string;
  // 能直接跳到那条对话的链接。desktopId 由调用方传进来（Claude 桌面版的编号对应表在 projects.ts）
  link?: (se: LinkSession, desktopId: (cliId: string) => string) => string;
  // 没有链接、但能借辅助功能在左侧栏按下那条对话。rows：左侧栏每条是一行（"标题 相对时间"）而不是链接
  ax?: (se: Session) => { bundle: string; project: string; rows?: boolean };
  // Electron 程序开着调试端口：直接让它的页面切到那条对话（见 cdp.ts），比 ax 快，失败了再走 ax
  cdp?: (se: Session) => { portFile: string; route: string; page: RegExp };
};
export type LinkSession = { agent: string; agentLabel: string; id: string; entrypoint?: string };

// 旁听系统通知时认哪些应用：bundles 是包标识，names 是通知里显示的应用名。
// only：本地读不到会话（C 档），全靠通知合成会话。
// also：这个应用的通知还能对哪些别的信源的会话（比如豆包"任务"模式的会话归 doubaowork 读，通知却是豆包主程序发的）
export type NoticeSpec = { bundles: string[]; names: string[]; only?: boolean; also?: string[] };

export type AgentSource = {
  // 信源编号，同时是设置里 sources 的开关键
  id: string;
  name: string;
  reads: (s: Settings) => string;
  scan: (ctx: ScanCtx) => ScanResult | Promise<ScanResult>;
  watch?: () => WatchSpec[];
  // 每轮扫描收尾时调用（比如把解析缓存写盘）
  afterScan?: () => void;
  open?: OpenSpec;
  // 只读得到标题和时间、读不到正文：续接卡照实写，不交给内置 AI 去猜
  bodyless?: boolean;
  // 会话列表读得全（不靠通知补），但读不到正文和停下的原因：续接卡同样照实写，不交给 AI 猜
  summaryOnly?: boolean;
  notice?: NoticeSpec;
};
