// 信号格：没手动设优先级的事，按"这件事有多卡你"自动算一个档位。
// 先看内容（卡住等你 / 出错 / 跑完等验收 / 只是告诉你），再看时间：卡住的越等越急，跑完的越放越淡。
// 档位沿用优先级的写法：P1 = 3 格，P2 = 2 格，P3 = 1 格，'' = 0 格。红色感叹号（P0）只留给手动设的和已过期的待办。
import { MIN, DAY } from './util.ts';

// Agent 跑完顺口一问（"需要我再改别的吗？"）：不回它也不耽误事
const OFFER = /(需要我|要不要我|要我(再|帮|继续|顺便)|我可以(再|帮|继续|顺便)|是否需要我|还有(什么|别的|其他)|随时|如需|如果(你|您)(还|需要|想)|any(thing)? else|let me know|want me to|shall i|should i also)/i;
// 真要你拿主意：选方案、确认、授权、给信息
const ASK = /(选哪|哪个|哪种|哪一|哪条|还是|确认一?下|你确认|同意|批准|授权|允许|你(希望|想|打算|倾向|觉得|要)|怎么(处理|定|选)|可以吗|行吗|是否(继续|要|同意|可以)|which|prefer|confirm|approve|should we|do you want)/i;
// 没有问号、但在等你动手：装好告诉我 / 需要你先登录 / 等你授权
const NEED_ACTION = /((装|弄|配|改|登录|授权|重启|运行|跑)(好|完)(了|之?后)?.{0,6}(告诉我|跟我说|说一声|我(再|就|会)?(继续|接着))|(需要|得|要)(你|您)(先|手动|自己|来)|等(你|您)(的)?(确认|授权|批准|回复|操作|决定)|请(你|您)?(先)?(确认|授权|批准|登录|安装|提供|选择|回复))/;
// 句末附了几条选项（1. 2. / A. B. / 方案一 方案二）
const OPTION_LINE = /^\s*(\d+[.、)）]|[A-DＡ-Ｄ][.、)）:：]|方案[一二三四1-4]|选项\s*[一二三四1-4A-D])/;

/** 从 Agent 最后说的话判断：不回答它是不是就干不下去 */
export function blockedByText(text: string): boolean {
  const plain = String(text || '').replace(/[#*`>|_]/g, ' ');
  const tail = plain.slice(-600);
  const sentences = tail.split(/(?<=[。！？!?\n])/).map((x) => x.trim()).filter(Boolean);
  let q = '';
  for (let i = sentences.length - 1; i >= 0; i--) if (/[？?]/.test(sentences[i])) { q = sentences[i]; break; }
  const options = tail.split('\n').filter((l) => OPTION_LINE.test(l)).length >= 2;
  if (q && OFFER.test(q)) return false;
  if (q && ASK.test(q)) return true;
  if (NEED_ACTION.test(tail.slice(-300))) return true;
  return options && (!!q || /(选|定|确认|回复|告诉我)/.test(tail.slice(-120)));
}

export type Urgency = { prio: string; hot: boolean };
const WAIT_HOT = 30 * MIN;
const CHK_FADE = DAY;

/**
 * 一条会话在等你时的自动档位。
 * why：续接卡上的"为什么在等"；blocked：不回它就干不下去；waitedMs：停下多久了；
 * superseded：同项目里在它之后你又开了新会话，说明你已经顾上了
 */
export function sessionUrgency(o: { why: string; blocked: boolean; waitedMs: number; superseded: boolean }): Urgency {
  const w = o.why || '';
  let prio = '';
  let hot = false;
  if (/只是告诉你|只是知会/.test(w)) prio = '';
  else if (/出错|打断/.test(w)) prio = 'P2';
  else if (/问题|回话|决定/.test(w) && o.blocked) { prio = 'P1'; hot = o.waitedMs > WAIT_HOT; }
  else prio = o.waitedMs > CHK_FADE ? '' : 'P3'; // 跑完等验收（含"顺口一问"）：放一天就淡掉
  if (o.superseded && (prio === 'P1' || prio === 'P2')) { prio = 'P3'; hot = false; }
  return { prio, hot };
}

/** 自己的待办：过期 = 紧急，今天到期 = 高，今天要做 / 要回复 = 中 */
export function itemUrgency(o: { due: string; today: string; reply: boolean; isToday: boolean }): Urgency {
  if (o.due && o.due < o.today) return { prio: 'P0', hot: false };
  if (o.due && o.due === o.today) return { prio: 'P1', hot: false };
  if (o.reply || o.isToday) return { prio: 'P2', hot: false };
  return { prio: 'P3', hot: false };
}
