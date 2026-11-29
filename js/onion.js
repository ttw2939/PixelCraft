/* PixelCraft · onion
 * 洋葱皮设置（开关 + 透明度）。只保存偏好，不持有任何像素数据。
 * 渲染由 renderer 根据本模块状态叠加，导出路径完全不经过这里。
 */
(function (PC) {
  'use strict';

  const MIN_OPACITY = 0.05;
  const MAX_OPACITY = 0.8;

  let enabled = false;
  let opacity = 0.25; // 默认 25%

  function rerender() {
    if (PC.renderer && PC.state) PC.renderer.render(PC.state.getFrame());
    if (PC.ui && PC.ui.refresh) PC.ui.refresh();
  }

  function isEnabled() {
    return enabled;
  }

  function getOpacity() {
    return opacity;
  }

  function setEnabled(next) {
    const value = !!next;
    if (value === enabled) return;
    enabled = value;
    rerender();
  }

  function setOpacity(value) {
    const next = Number(value);
    if (!Number.isFinite(next)) return;
    const clamped = Math.min(MAX_OPACITY, Math.max(MIN_OPACITY, next));
    if (clamped === opacity) return;
    opacity = clamped;
    rerender();
  }

  function toggle() {
    setEnabled(!enabled);
  }

  PC.onion = {
    isEnabled: isEnabled,
    getOpacity: getOpacity,
    setEnabled: setEnabled,
    setOpacity: setOpacity,
    toggle: toggle
  };
})(window.PC = window.PC || {});
