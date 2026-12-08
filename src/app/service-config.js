/**
 * service-config.js —— 生成服务常量、本地存储键与页面级状态
 */
import { appState } from "./state.js";

/* ─────────────────────────────────────────────────────────────────────
   生成服务接入
   ─────────────────────────────────────────────────────────────────────
   三件事必须说清：
   1. 模型 Key 不在这里。前端只调用同源的 /api/generate，Key 在服务端环境变量。
   2. 服务端没配置时页面进入「演示模式」：表单照常可用，生成回退到预设样例，
      并明确告诉用户这是演示，不假装调用过模型。
   3. 生成要有加载/成功/空/超时/错误状态，可取消可重试，且用户填的参数不丢。
   ───────────────────────────────────────────────────────────────────── */

export const GENERATE_TIMEOUT_MS = 320000; // 略大于服务端上游超时（默认 300s）
export const HISTORY_KEY = "qilu-history";
export const SAVED_KEY = "qilu-saved-cases";
/** 首次访问引导：看过就记一笔，不再打扰 */
export const WELCOME_KEY = "qilu-welcomed";
export const HISTORY_LIMIT = 30;

/** ready=null 未探测 / true 已接入 / false 演示模式 */
appState.serviceState = { ready: null, model: "", imageQueueLength: 0 };
/** 预览双视角：creator（创作者档案） | player（玩家探索防剧透） */
appState.previewPerspective = "creator";
/** 档案库子视图：cases（副本档案库） | vault（世界观资产库） */
appState.casebookTab = "cases";
/** 工作台参数锁：随机时保留已锁定的维度/风格/类型 */
export const lockedParams = new Set();
appState.caseAuditorMod = null;
export async function ensureCaseAuditor() {
  if (!appState.caseAuditorMod) appState.caseAuditorMod = await import("/case-auditor.mjs");
  return appState.caseAuditorMod;
}
appState.inflight = null;
// 用户可能切到别的页面等结果；记住"上一次在后台生成完的标题"
appState.lastFinishedTitle = "";
appState.lastFinishedShown = false;
