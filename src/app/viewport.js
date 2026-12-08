/**
 * viewport.js —— 软键盘 / 视口状态
 */

/* ─────────────────────────────────────────── 移动端输入态 ───────────── */

/**
 * 软键盘弹起时给 body 打标记。
 *
 * 手机上主按钮是吸底的（sticky bottom:0），键盘一弹起来它会浮到键盘上方，
 * 正好压住正在输入的那个框。用 visualViewport 的高度差判断键盘是否打开。
 */
export function bindKeyboardState() {
  const vv = window.visualViewport;
  if (!vv) return;
  let baseHeight = vv.height;

  const update = () => {
    // 键盘打开时可视高度会明显小于"正常"高度
    const shrunk = vv.height < baseHeight - 120;
    document.body.dataset.keyboard = shrunk ? "open" : "closed";
  };

  vv.addEventListener("resize", () => {
    // 只在明显变小后才更新基准，避免键盘收起时基准被改小
    if (vv.height > baseHeight) baseHeight = vv.height;
    update();
  });
  vv.addEventListener("scroll", update);
  update();
}
