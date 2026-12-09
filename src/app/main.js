/**
 * main.js —— 前端入口。
 *
 * 导入顺序 = 原 app.js 的源码顺序 = 打包顺序：scripts/build.mjs 读这里的
 * import 列表，按顺序把各模块拼成 dist/app.js（去掉 import / export）。
 * 新增模块时把它加在正确的位置。
 */
import "./state.js";
import "./dom.js";
import "./samples.js";
import "./service-config.js";
import "./account.js";
import "./share.js";
import "./share-view.js";
import "./edit-sheet.js";
import "./daily.js";
import "./network.js";
import "./viewport.js";
import "./welcome.js";
import "./profile.js";
import "./play-record.js";
import "./replay.js";
import "./play.js";
import "./playbook.js";
import "./art.js";
import "./service.js";
import "./console.js";
import "./generation.js";
import "./demo.js";
import "./storage.js";
import "./markup.js";
import "./views.js";
import "./account-view.js";
import "./workbench.js";
import "./export.js";
import "./creator-studio.js";
import "./account-danger.js";
import "./casebook.js";
import "./render.js";
import "./boot.js";
import "./v2-editor.js";
