// @ts-check
/**
 * state.js —— 页面级可变状态。
 *
 * 拆模块前这些是 app.js 顶层的 `let`，被多个功能区读写。ES 模块的导入绑定是只读的，
 * 所以统一挂在一个对象上：读写都写成 `appState.xxx`，任何模块都能改。
 *
 * 字段（初始值在各自的功能模块里赋）：
 *   - account
 *   - accountOverviewData
 *   - activeNpcChat
 *   - caseAuditorMod
 *   - casebookTab
 *   - challengeDay
 *   - cloudCases
 *   - creatorExportMod
 *   - currentCaseKey
 *   - currentRecord
 *   - currentSettings
 *   - dailyDayTimer
 *   - dailyRenderedDay
 *   - dailyStatsCache
 *   - illustrateBusy
 *   - illustrateToken
 *   - inflight
 *   - lastFinishedShown
 *   - lastFinishedTitle
 *   - offlineBanner
 *   - pendingSeries
 *   - playArtMap
 *   - playBest
 *   - playEngine
 *   - playHistory
 *   - playRun
 *   - playStats
 *   - playWorldMemory
 *   - playbookData
 *   - previewPerspective
 *   - replayState
 *   - serviceState
 *   - sharePopularity
 *   - sharedToken
 *   - toastTimer
 *   - unlockedTitles
 *   - wasOffline
 */

/** @type {Record<string, any>} */
export const appState = {};
