/* PixelCraft · main
 * 启动装配：按依赖顺序初始化各模块，首次进入先选择画布尺寸。
 */
(function (PC) {
  'use strict';

  function boot() {
    const canvas = document.getElementById('paint-canvas');
    const frame = document.getElementById('canvas-frame');
    const stage = document.querySelector('.stage');
    const viewport = document.getElementById('canvas-viewport');
    const grid = document.getElementById('canvas-grid');
    if (!canvas || !frame) return;

    PC.renderer.init(canvas, frame, stage, viewport, grid);
    PC.tools.attach(canvas);
    PC.ui.init();
    if (PC.detail) PC.detail.init();

    // 默认进入 Studio 首页；没有 studio 模块时退回原来的"先选尺寸"流程
    if (PC.studio) {
      PC.studio.init();
    } else {
      PC.ui.openModal();
    }

    // 图片转换页：按既有顺序在 studio 之后初始化 DOM 与占位交互。
    // init 内部幂等，重复调用不会重复绑定事件。
    if (PC.convert) PC.convert.init();

    // 有未保存修改时离开页面给出浏览器原生提示，减少误刷新导致的作品丢失
    window.addEventListener('beforeunload', function (event) {
      if (PC.state.project && PC.state.dirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    });

    // 窗口尺寸变化后重新适配画布显示比例（不改动像素数据）
    let resizeTimer = 0;
    window.addEventListener('resize', function () {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(function () {
        const project = PC.state.project;
        if (!project) return;
        PC.renderer.resize();
        PC.renderer.render(PC.state.getFrame());
      }, 120);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window.PC = window.PC || {});
