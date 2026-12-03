/* PixelCraft · storage
 * 作品持久化（LocalStorage）：像素数据以 base64 保存，避免数组展开成巨大的 JSON 数字。
 * 只保存作品本身（尺寸 / FPS / 帧 / 当前帧索引 / 名称），不含播放状态与撤销历史。
 */
(function (PC) {
  'use strict';

  const VERSION = 1;
  const INDEX_KEY = 'pixelcraft:index:v1';
  const PROJECT_PREFIX = 'pixelcraft:project:';
  const MAX_FRAMES = 300;
  const MAX_NAME = 40;

  /** 尺寸上限以 state 为单一来源；保留兜底值，避免加载顺序变化时失效。 */
  function sizeLimits() {
    if (PC.state && PC.state.limits) return PC.state.limits;
    return { min: 8, max: 512, maxPixels: 262144 };
  }

  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function base64ToBytes(text) {
    const binary = atob(text);
    const bytes = new Uint8ClampedArray(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function safeGet(key) {
    try {
      return localStorage.getItem(key);
    } catch (err) {
      return null;
    }
  }

  function quotaMessage(err) {
    const name = err && err.name ? err.name : '';
    const code = err ? err.code : 0;
    if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22 || code === 1014) {
      return '保存失败：浏览器本地存储空间不足。请减少帧数或改用更小画布，或删除不再需要的作品后重试。';
    }
    return '保存失败：' + ((err && err.message) || '未知错误') + '。';
  }

  function parseIndexList(parsed) {
    return parsed.filter(function (item) {
      return item && typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        Number.isInteger(item.width) && Number.isInteger(item.height) &&
        Number.isInteger(item.frames);
    }).map(function (item) {
      // 兼容旧条目：缺少 favorite / createdAt 时补默认值（只在内存中，不回写）
      const updatedAt = Number.isFinite(item.updatedAt) ? item.updatedAt : 0;
      return {
        id: item.id,
        name: item.name,
        width: item.width,
        height: item.height,
        fps: Number.isInteger(item.fps) ? item.fps : 8,
        frames: item.frames,
        updatedAt: updatedAt,
        createdAt: Number.isFinite(item.createdAt) ? item.createdAt : updatedAt,
        favorite: !!item.favorite
      };
    });
  }

  function readIndex() {
    const raw = safeGet(INDEX_KEY);
    if (!raw) return [];
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    return parseIndexList(parsed);
  }

  /**
   * 保存前严格读取索引：读取失败或内容损坏时返回错误，
   * 避免把已有索引覆盖成空列表，导致其他作品从列表消失。
   */
  function readIndexForWrite(action) {
    const label = action || '保存';
    let raw;
    try {
      raw = localStorage.getItem(INDEX_KEY);
    } catch (err) {
      return { ok: false, error: label + '失败：无法读取本地作品索引。为避免覆盖已有作品，本次' + label + '已取消。' };
    }
    if (!raw) return { ok: true, list: [] };

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { ok: false, error: label + '失败：本地作品索引已损坏。为避免覆盖已有作品，本次' + label + '已取消。' };
    }
    if (!Array.isArray(parsed)) {
      return { ok: false, error: label + '失败：本地作品索引格式异常。为避免覆盖已有作品，本次' + label + '已取消。' };
    }
    return { ok: true, list: parseIndexList(parsed) };
  }

  function writeIndex(list) {
    localStorage.setItem(INDEX_KEY, JSON.stringify(list));
  }

  function newWorkId() {
    return 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function listWorks() {
    return readIndex().sort(function (a, b) {
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }

  function saveWork(project) {
    if (!project) return { ok: false, error: '当前没有可保存的作品。' };

    // 先确认索引可读，避免后续写入失败时把已有索引覆盖成空列表。
    const indexState = readIndexForWrite();
    if (!indexState.ok) return { ok: false, error: indexState.error };

    const projectKey = PROJECT_PREFIX + project.id;
    let previous;
    try {
      previous = localStorage.getItem(projectKey);
    } catch (err) {
      return { ok: false, error: '保存失败：无法读取原作品数据。为避免覆盖已有作品，本次保存已取消。' };
    }

    let encodedFrames;
    let record;
    try {
      encodedFrames = project.frames.map(function (frame) {
        return bytesToBase64(frame.pixels);
      });

      record = {
        version: VERSION,
        id: project.id,
        name: project.name || '未命名作品',
        width: project.width,
        height: project.height,
        fps: project.fps,
        currentIndex: project.currentIndex,
        updatedAt: Date.now(),
        frames: encodedFrames
      };
    } catch (err) {
      return { ok: false, error: '保存失败：像素数据编码失败（' + ((err && err.message) || '未知错误') + '）。' };
    }

    try {
      localStorage.setItem(projectKey, JSON.stringify(record));
    } catch (err) {
      // setItem 失败时旧值通常保持不变；仍尝试恢复一次，最大限度保护上次成功保存的数据。
      try {
        if (previous === null) localStorage.removeItem(projectKey);
        else localStorage.setItem(projectKey, previous);
      } catch (restoreErr) { /* 旧数据可能仍在，忽略恢复失败 */ }
      return { ok: false, error: quotaMessage(err) };
    }

    const existing = indexState.list.filter(function (item) {
      return item.id === project.id;
    })[0];

    const index = indexState.list.filter(function (item) {
      return item.id !== project.id;
    });
    index.unshift({
      id: record.id,
      name: record.name,
      width: record.width,
      height: record.height,
      fps: record.fps,
      frames: encodedFrames.length,
      updatedAt: record.updatedAt,
      createdAt: existing ? existing.createdAt : record.updatedAt,
      favorite: existing ? existing.favorite : false
    });

    try {
      writeIndex(index);
    } catch (err) {
      // 索引写不进去就回滚作品数据，避免出现"数据已更新、索引仍旧"的不一致。
      let rollbackOk = true;
      try {
        if (previous === null) localStorage.removeItem(projectKey);
        else localStorage.setItem(projectKey, previous);
      } catch (rollbackErr) {
        rollbackOk = false;
      }
      const message = quotaMessage(err);
      return {
        ok: false,
        error: rollbackOk
          ? message
          : message + ' 恢复上次成功保存的数据时再次失败，请勿刷新页面，建议先导出当前作品备份。'
      };
    }

    return { ok: true };
  }

  /** 校验并还原为运行时作品对象；结构不合法返回 null。 */
  function normalize(data) {
    if (!data || typeof data !== 'object') return null;
    if (!Number.isInteger(data.width) || !Number.isInteger(data.height)) return null;
    const limits = sizeLimits();
    if (data.width < limits.min || data.width > limits.max) return null;
    if (data.height < limits.min || data.height > limits.max) return null;
    if (data.width * data.height > limits.maxPixels) return null;
    if (!Array.isArray(data.frames) || !data.frames.length || data.frames.length > MAX_FRAMES) return null;

    const expected = data.width * data.height * 4;
    const frames = [];

    for (let i = 0; i < data.frames.length; i++) {
      const encoded = data.frames[i];
      if (typeof encoded !== 'string') return null;
      let pixels;
      try {
        pixels = base64ToBytes(encoded);
      } catch (err) {
        return null;
      }
      if (pixels.length !== expected) return null;
      frames.push({ id: 'f_' + Date.now() + '_' + i, pixels: pixels });
    }

    const name = typeof data.name === 'string' && data.name.trim()
      ? data.name.trim().slice(0, MAX_NAME)
      : '未命名作品';
    const fps = Number.isInteger(data.fps) && data.fps >= 1 && data.fps <= 24 ? data.fps : 8;
    const rawIndex = Number.isInteger(data.currentIndex) ? data.currentIndex : 0;
    const currentIndex = Math.min(Math.max(0, rawIndex), frames.length - 1);

    return {
      id: typeof data.id === 'string' && data.id ? data.id : 'p_' + Date.now(),
      name: name,
      width: data.width,
      height: data.height,
      fps: fps,
      frames: frames,
      currentIndex: currentIndex
    };
  }

  function loadWork(id) {
    if (!id) return { ok: false, error: '作品不存在。' };
    const raw = safeGet(PROJECT_PREFIX + id);
    if (!raw) return { ok: false, error: '作品数据不存在，可能已被删除。' };

    let data;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      return { ok: false, error: '作品数据已损坏，无法打开。' };
    }

    const project = normalize(data);
    if (!project) return { ok: false, error: '作品数据格式不正确，无法打开。' };
    return { ok: true, project: project };
  }

  function deleteWork(id) {
    if (!id) return { ok: false, error: '作品不存在。' };

    const indexState = readIndexForWrite('删除');
    if (!indexState.ok) return { ok: false, error: indexState.error };

    const index = indexState.list.filter(function (item) {
      return item.id !== id;
    });
    try {
      // 先写索引再删数据：索引写失败时原作品完全不受影响；
      // 数据删除失败只会留下不可见的残留记录，不影响其他作品。
      writeIndex(index);
    } catch (err) {
      return { ok: false, error: '删除失败：' + ((err && err.message) || '未知错误') + '。' };
    }

    try {
      localStorage.removeItem(PROJECT_PREFIX + id);
    } catch (err) { /* 数据残留但已从列表移除，不影响其他作品 */ }
    return { ok: true };
  }

  function readProjectRaw(id) {
    const raw = safeGet(PROJECT_PREFIX + id);
    if (!raw) return { ok: false, error: '作品数据不存在，可能已被删除。' };
    let data;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      return { ok: false, error: '作品数据已损坏，无法操作。' };
    }
    if (!data || typeof data !== 'object' ||
        !Number.isInteger(data.width) || !Number.isInteger(data.height) ||
        !Array.isArray(data.frames) || !data.frames.length) {
      return { ok: false, error: '作品数据不完整，无法操作。' };
    }
    return { ok: true, data: data, raw: raw };
  }

  /** 收藏状态只改索引，不触碰像素数据。 */
  function setFavorite(id, value) {
    const indexState = readIndexForWrite('收藏');
    if (!indexState.ok) return { ok: false, error: indexState.error };
    const index = indexState.list;
    const item = index.filter(function (w) { return w.id === id; })[0];
    if (!item) return { ok: false, error: '作品不存在。' };
    item.favorite = !!value;
    try {
      writeIndex(index);
    } catch (err) {
      return { ok: false, error: quotaMessage(err) };
    }
    return { ok: true, favorite: item.favorite };
  }

  /** 重命名：只改写项目记录里的 name 与 updatedAt，帧数据原样保留。 */
  function renameWork(id, name) {
    const next = String(name == null ? '' : name).trim().slice(0, MAX_NAME);
    if (!next) return { ok: false, error: '作品名称不能为空。' };

    const current = readProjectRaw(id);
    if (!current.ok) return current;

    const indexState = readIndexForWrite('重命名');
    if (!indexState.ok) return { ok: false, error: indexState.error };

    const data = current.data;
    const updatedAt = Date.now();
    data.name = next;
    data.updatedAt = updatedAt;

    const key = PROJECT_PREFIX + id;
    try {
      localStorage.setItem(key, JSON.stringify(data));
    } catch (err) {
      return { ok: false, error: quotaMessage(err) };
    }

    const index = indexState.list;
    const item = index.filter(function (w) { return w.id === id; })[0];
    if (item) {
      item.name = next;
      item.updatedAt = updatedAt;
      try {
        writeIndex(index);
      } catch (err) {
        try { localStorage.setItem(key, current.raw); } catch (rollbackErr) { /* 保持原数据 */ }
        return { ok: false, error: quotaMessage(err) };
      }
    }
    return { ok: true, name: next };
  }

  /** 复制作品：深复制项目记录（帧字符串不可变，天然互不影响），收藏状态不继承。 */
  function duplicateWork(id) {
    const current = readProjectRaw(id);
    if (!current.ok) return { ok: false, error: current.error };

    const indexState = readIndexForWrite('复制');
    if (!indexState.ok) return { ok: false, error: indexState.error };

    const data = current.data;
    const newId = newWorkId();
    const now = Date.now();
    const base = String(data.name || '未命名作品').slice(0, MAX_NAME - 3);
    const record = Object.assign({}, data, {
      id: newId,
      name: (base + ' 副本').slice(0, MAX_NAME),
      version: VERSION,
      updatedAt: now,
      currentIndex: 0
    });

    const key = PROJECT_PREFIX + newId;
    try {
      localStorage.setItem(key, JSON.stringify(record));
    } catch (err) {
      return { ok: false, error: quotaMessage(err) };
    }

    const index = indexState.list;
    index.unshift({
      id: newId,
      name: record.name,
      width: record.width,
      height: record.height,
      fps: Number.isInteger(record.fps) ? record.fps : 8,
      frames: record.frames.length,
      updatedAt: now,
      createdAt: now,
      favorite: false
    });

    try {
      writeIndex(index);
    } catch (err) {
      try { localStorage.removeItem(key); } catch (rollbackErr) { /* 忽略 */ }
      return { ok: false, error: quotaMessage(err) };
    }

    return { ok: true, id: newId, name: record.name };
  }

  /** 只解码第一帧用于缩略图，避免为列表加载全部帧。 */
  function loadThumbnail(id) {
    const current = readProjectRaw(id);
    if (!current.ok) return { ok: false };
    const data = current.data;
    const expected = data.width * data.height * 4;
    if (typeof data.frames[0] !== 'string') return { ok: false };
    let pixels;
    try {
      pixels = base64ToBytes(data.frames[0]);
    } catch (err) {
      return { ok: false };
    }
    if (pixels.length !== expected) return { ok: false };
    return { ok: true, width: data.width, height: data.height, pixels: pixels };
  }

  PC.storage = {
    listWorks: listWorks,
    saveWork: saveWork,
    loadWork: loadWork,
    deleteWork: deleteWork,
    setFavorite: setFavorite,
    renameWork: renameWork,
    duplicateWork: duplicateWork,
    loadThumbnail: loadThumbnail
  };
})(window.PC = window.PC || {});
