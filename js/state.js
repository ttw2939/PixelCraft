/* PixelCraft · state
 * 单一数据源：当前作品（尺寸 + 帧数组）、当前工具、当前颜色。
 * 只做数据操作，不接触 DOM；变更通过 on/emit 通知界面。
 */
(function (PC) {
  'use strict';

  // 正方形预设目录；横向/纵向矩形与自定义尺寸在新建弹窗中维护。
  const PRESETS = [16, 32, 64, 96, 128, 256, 512];
  const MIN_SIZE = 8;
  const MAX_SIZE = 512;
  const MAX_PIXELS = 262144;

  let project = null;
  let tool = 'pen';
  let color = '#000000';
  let dirty = false;
  const listeners = [];

  let frameSeq = 0;

  function uid(prefix) {
    return prefix + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function nextFrameId() {
    frameSeq += 1;
    return 'f_' + Date.now() + '_' + frameSeq;
  }

  function createFrame(width, height) {
    return {
      id: nextFrameId(),
      pixels: new Uint8ClampedArray(width * height * 4)
    };
  }

  function emit() {
    for (let i = 0; i < listeners.length; i++) {
      listeners[i](api);
    }
  }

  function on(fn) {
    if (typeof fn === 'function') listeners.push(fn);
  }

  /**
   * 校验画布尺寸。合法返回空字符串，非法返回给用户看的提示。
   * @returns {string}
   */
  function validateSize(width, height) {
    if (!Number.isInteger(width) || !Number.isInteger(height)) {
      return '宽度和高度必须为整数。';
    }
    if (width < MIN_SIZE || width > MAX_SIZE) {
      return '宽度需在 ' + MIN_SIZE + '～' + MAX_SIZE + ' 像素之间。';
    }
    if (height < MIN_SIZE || height > MAX_SIZE) {
      return '高度需在 ' + MIN_SIZE + '～' + MAX_SIZE + ' 像素之间。';
    }
    if (width * height > MAX_PIXELS) {
      return '总像素数 ' + (width * height) + ' 超过上限 ' + MAX_PIXELS + '，请减小宽或高。';
    }
    return '';
  }

  /**
   * 新建作品。尺寸只在此处写入，创建后不再提供修改入口。
   * @param {number} width 8 ~ 512
   * @param {number} [height] 省略时创建正方形画布
   */
  function create(width, height) {
    if (height === undefined) height = width;
    if (validateSize(width, height)) return null;
    project = {
      id: uid('p_'),
      name: '未命名作品',
      width: width,
      height: height,
      fps: 8,
      frames: [createFrame(width, height)],
      currentIndex: 0
    };
    dirty = false;
    emit();
    return project;
  }

  function setName(next) {
    if (!project) return;
    const name = String(next == null ? '' : next).trim().slice(0, 40) || '未命名作品';
    if (name === project.name) return;
    project.name = name;
    dirty = true;
    emit();
  }

  function markDirty() {
    if (project) dirty = true;
  }

  function markSaved() {
    dirty = false;
    emit();
  }

  /** 从已保存数据载入作品（数据结构由 storage 校验过）。 */
  function load(data) {
    if (!data) return null;
    project = data;
    dirty = false;
    emit();
    return project;
  }

  /** 解除编辑器与当前作品的关联（例如当前作品被删除后）。 */
  function reset() {
    project = null;
    dirty = false;
    emit();
  }

  function getFrame() {
    if (!project) return null;
    return project.frames[project.currentIndex];
  }

  /** 在当前帧之后插入空白帧并切换过去。 */
  function addFrame() {
    if (!project) return null;
    const frame = createFrame(project.width, project.height);
    project.frames.splice(project.currentIndex + 1, 0, frame);
    project.currentIndex += 1;
    emit();
    return frame;
  }

  /** 复制当前帧（深拷贝像素），插入到当前帧之后并切换过去。 */
  function duplicateFrame() {
    if (!project) return null;
    const source = getFrame();
    if (!source) return null;
    const copy = {
      id: nextFrameId(),
      pixels: source.pixels.slice()
    };
    project.frames.splice(project.currentIndex + 1, 0, copy);
    project.currentIndex += 1;
    emit();
    return copy;
  }

  /** 删除当前帧，至少保留一帧。 */
  function deleteFrame() {
    if (!project || project.frames.length <= 1) return false;
    project.frames.splice(project.currentIndex, 1);
    if (project.currentIndex >= project.frames.length) {
      project.currentIndex = project.frames.length - 1;
    }
    emit();
    return true;
  }

  /** 切换当前帧。返回是否真的发生了切换。 */
  function setCurrent(index) {
    if (!project) return false;
    if (!Number.isInteger(index) || index < 0 || index >= project.frames.length) return false;
    if (index === project.currentIndex) return false;
    project.currentIndex = index;
    emit();
    return true;
  }

  function clearFrame() {
    const frame = getFrame();
    if (!frame) return;
    frame.pixels.fill(0);
    emit();
  }

  /** 设置播放帧率，取值 1～24，非法值忽略。 */
  function setFps(value) {
    if (!project) return;
    const next = Math.round(Number(value));
    if (!Number.isFinite(next)) return;
    const clamped = Math.min(24, Math.max(1, next));
    if (clamped === project.fps) return;
    project.fps = clamped;
    dirty = true;
    emit();
  }

  function setTool(next) {
    if (next !== 'pen' && next !== 'eraser') return;
    if (next === tool) return;
    tool = next;
    emit();
  }

  function setColor(next) {
    if (typeof next !== 'string' || !/^#[0-9a-f]{6}$/i.test(next)) return;
    const normalized = next.toLowerCase();
    if (normalized === color) return;
    color = normalized;
    emit();
  }

  const api = {
    get project() { return project; },
    get tool() { return tool; },
    get color() { return color; },
    get dirty() { return dirty; },
    get presets() { return PRESETS.slice(); },
    get limits() {
      return { min: MIN_SIZE, max: MAX_SIZE, maxPixels: MAX_PIXELS };
    },
    on: on,
    emit: emit,
    validateSize: validateSize,
    create: create,
    setName: setName,
    markDirty: markDirty,
    markSaved: markSaved,
    load: load,
    reset: reset,
    getFrame: getFrame,
    addFrame: addFrame,
    duplicateFrame: duplicateFrame,
    deleteFrame: deleteFrame,
    setCurrent: setCurrent,
    clearFrame: clearFrame,
    setFps: setFps,
    setTool: setTool,
    setColor: setColor
  };

  PC.state = api;
})(window.PC = window.PC || {});
