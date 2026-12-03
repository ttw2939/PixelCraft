/* PixelCraft Studio · 首页与作品画廊
 * 只读取 storage 中的真实作品索引与第一帧缩略图，不持有像素副本。
 */
(function (PC) {
  'use strict';

  const views = {};
  const el = {};
  const navItems = [];

  const filterState = {
    filter: 'all',   // all | favorite
    sort: 'updated', // updated | name | created
    query: ''
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function cache() {
    views.studio = byId('view-studio');
    views.gallery = byId('view-gallery');
    views.editor = byId('view-editor');
    views.detail = byId('view-detail');
    views.convert = byId('view-convert');

    el.statTotal = byId('stat-total');
    el.statFav = byId('stat-fav');
    el.statRecent = byId('stat-recent');
    el.recentList = byId('studio-recent-list');
    el.studioEmpty = byId('studio-empty');
    el.galleryGrid = byId('gallery-grid');
    el.galleryEmpty = byId('gallery-empty');
    el.galleryTitle = byId('gallery-title');
    el.gallerySubtitle = byId('gallery-subtitle');
    el.search = byId('gallery-search');
    el.filter = byId('gallery-filter');
    el.sort = byId('gallery-sort');
    el.btnStudioNew = byId('btn-studio-new');
    el.btnStudioBrowse = byId('btn-studio-browse');
    el.btnStudioAll = byId('btn-studio-all');
    el.btnGalleryNew = byId('btn-gallery-new');
    el.navNew = byId('nav-new');
    el.navEditor = byId('nav-editor');

    Array.prototype.forEach.call(document.querySelectorAll('.nav-item'), function (btn) {
      navItems.push(btn);
    });
  }

  function formatTime(value) {
    const date = new Date(value || Date.now());
    const pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
      ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  /* ============ 视图切换 ============ */

  function showView(name) {
    const target = name === 'favorites' ? 'gallery' : name;
    const viewKey = target === 'gallery' ? 'gallery' : target;
    const navKey = target === 'detail' ? 'gallery' : name;

    // 离开详情页时停止独立播放器的 rAF，避免后台循环
    if (target !== 'detail' && PC.detail && PC.detail.getCurrentId()) {
      PC.detail.onLeave();
    }

    // 离开图片转换页时通知模块取消未完成任务（Phase 0 无异步任务）
    if (target !== 'convert' && PC.convert && PC.convert.onLeave) {
      PC.convert.onLeave();
    }

    // 离开编辑器时暂停动画，避免 rAF 在不可见页面继续运行
    if (target !== 'editor' && PC.playback && PC.playback.isPlaying()) {
      PC.playback.pause();
    }

    document.body.dataset.view = target;
    el.navEditor.hidden = !PC.state.project;

    Object.keys(views).forEach(function (key) {
      if (views[key]) views[key].hidden = key !== viewKey;
    });

    navItems.forEach(function (btn) {
      const active = btn.dataset.view === navKey;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });

    // 进入图片转换页：确保页面已初始化（init 内部幂等，不会重复绑定）
    if (target === 'convert' && PC.convert && PC.convert.onEnter) {
      PC.convert.onEnter();
    }

    if (target === 'gallery') {
      filterState.filter = name === 'favorites' ? 'favorite' : 'all';
      Array.prototype.forEach.call(el.filter.children, function (btn) {
        btn.classList.toggle('is-active', btn.dataset.filter === filterState.filter);
      });
      renderGallery();
    } else if (target === 'studio') {
      renderStats();
      renderRecent();
    } else if (target === 'editor') {
      const project = PC.state.project;
      if (project) {
        PC.renderer.layout(project.width, project.height);
        PC.renderer.render(PC.state.getFrame());
      }
    }
  }

  function enterEditor() {
    showView('editor');
  }

  /* ============ 首页 ============ */

  function renderStats() {
    const works = PC.storage.listWorks();
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    let favorite = 0;
    let recent = 0;
    works.forEach(function (work) {
      if (work.favorite) favorite += 1;
      if ((work.updatedAt || 0) >= weekAgo) recent += 1;
    });
    el.statTotal.textContent = String(works.length);
    el.statFav.textContent = String(favorite);
    el.statRecent.textContent = String(recent);
  }

  function renderRecent() {
    const works = PC.storage.listWorks().slice(0, 6);
    el.recentList.innerHTML = '';
    el.studioEmpty.hidden = works.length > 0;

    works.forEach(function (work) {
      el.recentList.appendChild(buildCard(work, { compact: true }));
    });
  }

  /* ============ 画廊 ============ */

  function visibleWorks() {
    let works = PC.storage.listWorks();

    if (filterState.filter === 'favorite') {
      works = works.filter(function (work) { return work.favorite; });
    }

    const query = filterState.query.trim().toLowerCase();
    if (query) {
      works = works.filter(function (work) {
        return work.name.toLowerCase().indexOf(query) >= 0;
      });
    }

    if (filterState.sort === 'name') {
      works.sort(function (a, b) { return a.name.localeCompare(b.name, 'zh-Hans-CN'); });
    } else if (filterState.sort === 'created') {
      works.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    } else {
      works.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    }

    return works;
  }

  function renderGallery() {
    const all = PC.storage.listWorks();
    const works = visibleWorks();

    el.galleryTitle.textContent = filterState.filter === 'favorite' ? '收藏夹' : '我的作品';
    el.gallerySubtitle.textContent = works.length === all.length
      ? '共 ' + all.length + ' 件作品'
      : '筛选出 ' + works.length + ' / ' + all.length + ' 件作品';

    el.galleryGrid.innerHTML = '';

    if (!works.length) {
      el.galleryEmpty.hidden = false;
      if (!all.length) {
        el.galleryEmpty.textContent = '还没有作品。点击右上角「新建」，开始你的第一个像素作品。';
      } else if (filterState.query.trim()) {
        el.galleryEmpty.textContent = '没有找到名称包含「' + filterState.query.trim() + '」的作品。';
      } else if (filterState.filter === 'favorite') {
        el.galleryEmpty.textContent = '还没有收藏的作品。点击卡片上的星标即可收藏。';
      } else {
        el.galleryEmpty.textContent = '没有符合条件的作品。';
      }
      return;
    }

    el.galleryEmpty.hidden = true;
    works.forEach(function (work) {
      el.galleryGrid.appendChild(buildCard(work, {}));
    });
  }

  /* ============ 作品卡片 ============ */

  const GALLERY_THUMB_MAX = 128;

  /** 预览尺寸：不放大，且最长边不超过上限，保持宽高比。 */
  function galleryThumbSize(width, height) {
    const scale = Math.min(1, GALLERY_THUMB_MAX / Math.max(width, height));
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale))
    };
  }

  function fillThumb(container, work) {
    const result = PC.storage.loadThumbnail(work.id);
    if (!result.ok) {
      container.classList.add('is-broken');
      return;
    }
    const size = galleryThumbSize(result.width, result.height);
    const canvas = document.createElement('canvas');
    canvas.className = 'thumb-canvas';
    canvas.width = size.width;
    canvas.height = size.height;
    PC.renderer.drawPixelsScaled(canvas, result.pixels, result.width, result.height);
    container.appendChild(canvas);
  }

  function buildCard(work, options) {
    const card = make('article', 'work-card' + (options.compact ? ' is-compact' : ''));
    card.dataset.id = work.id;
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', '打开作品 ' + work.name);

    const thumb = make('div', 'card-thumb');
    fillThumb(thumb, work);
    card.appendChild(thumb);

    const body = make('div', 'card-body');

    const titleRow = make('div', 'card-title-row');
    titleRow.appendChild(make('h3', 'card-name', work.name));

    const fav = make('button', 'fav-btn' + (work.favorite ? ' is-on' : ''), '★');
    fav.type = 'button';
    fav.dataset.act = 'fav';
    fav.setAttribute('aria-label', work.favorite ? '取消收藏' : '收藏作品');
    fav.setAttribute('aria-pressed', work.favorite ? 'true' : 'false');
    titleRow.appendChild(fav);
    body.appendChild(titleRow);

    body.appendChild(make('p', 'card-meta',
      work.width + ' × ' + work.height + ' · ' + work.frames + ' 帧 · ' + (work.fps || 8) + ' FPS'));
    body.appendChild(make('p', 'card-time', '最后修改 ' + formatTime(work.updatedAt)));

    card.appendChild(body);

    if (!options.compact) {
      const foot = make('div', 'card-foot');

      const openBtn = make('button', 'btn btn-sm', '详情');
      openBtn.type = 'button';
      openBtn.dataset.act = 'open';

      const menu = document.createElement('details');
      menu.className = 'card-menu';
      const summary = make('summary', '', '⋯');
      summary.setAttribute('aria-label', '更多操作');
      menu.appendChild(summary);

      const menuList = make('div', 'menu-list');
      [['rename', '重命名'], ['duplicate', '复制'], ['delete', '删除']].forEach(function (item) {
        const btn = make('button', 'menu-item' + (item[0] === 'delete' ? ' is-danger' : ''), item[1]);
        btn.type = 'button';
        btn.dataset.act = item[0];
        menuList.appendChild(btn);
      });
      menu.appendChild(menuList);

      foot.appendChild(openBtn);
      foot.appendChild(menu);
      card.appendChild(foot);
    }

    card.addEventListener('click', function (event) {
      const actionEl = event.target.closest('[data-act]');
      if (actionEl) {
        event.stopPropagation();
        handleAction(actionEl.dataset.act, work, card);
        return;
      }
      if (event.target.closest('summary')) return;
      activateCard(work, !!options.compact);
    });

    card.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.target.closest('[data-act]')) {
        event.preventDefault();
        activateCard(work, !!options.compact);
      }
    });

    return card;
  }

  function openDetail(work) {
    PC.detail.open(work.id);
  }

  function activateCard(work, compact) {
    if (!compact) {
      openDetail(work);
      return;
    }
    const opened = PC.ui.openWorkById(work.id);
    if (opened) enterEditor();
  }

  function handleAction(action, work, card) {
    if (action === 'open') {
      openDetail(work);
      return;
    }

    if (action === 'fav') {
      const result = PC.storage.setFavorite(work.id, !work.favorite);
      if (!result.ok) {
        PC.ui.notify(result.error, 'error');
        return;
      }
      work.favorite = result.favorite;
      PC.ui.notify(result.favorite ? '已收藏「' + work.name + '」' : '已取消收藏', 'success');
      renderStats();
      renderRecent();
      renderGallery();
      return;
    }

    if (action === 'rename') {
      const next = window.prompt('重命名作品', work.name);
      if (next === null) return;
      const result = PC.storage.renameWork(work.id, next);
      if (!result.ok) {
        PC.ui.notify(result.error, 'error');
        return;
      }
      // 当前作品正在编辑器中打开时，同步内存中的名称，避免下次保存把旧名字写回
      if (PC.state.project && PC.state.project.id === work.id) {
        PC.state.project.name = result.name;
        PC.state.emit();
      }
      PC.ui.notify('已重命名为「' + result.name + '」', 'success');
      refresh();
      return;
    }

    if (action === 'duplicate') {
      const result = PC.storage.duplicateWork(work.id);
      if (!result.ok) {
        PC.ui.notify(result.error, 'error');
        return;
      }
      PC.ui.notify('已复制为「' + result.name + '」', 'success');
      refresh();
      return;
    }

    if (action === 'delete') {
      const current = PC.state.project;
      const isCurrent = !!(current && current.id === work.id);
      const message = isCurrent
        ? '「' + work.name + '」正在编辑器中打开。删除后将清空当前编辑器并返回作品库，确定删除？'
        : '确定删除作品「' + work.name + '」？删除后无法恢复。';
      if (!window.confirm(message)) return;

      const result = PC.storage.deleteWork(work.id);
      if (!result.ok) {
        PC.ui.notify(result.error, 'error');
        return;
      }

      if (isCurrent) {
        PC.ui.closeProject();
        showView('gallery');
      }

      // 若详情页正停留在被删作品上，回到画廊并停止预览循环
      if (PC.detail && PC.detail.getCurrentId() === work.id) {
        showView('gallery');
      }

      PC.ui.notify('已删除「' + work.name + '」', 'success');
      refresh();
      return;
    }

    if (card) {
      const menu = card.querySelector('.card-menu');
      if (menu) menu.open = false;
    }
  }

  /* ============ 事件绑定 ============ */

  function bind() {
    navItems.forEach(function (btn) {
      btn.addEventListener('click', function () {
        showView(btn.dataset.view);
      });
    });

    el.btnStudioNew.addEventListener('click', function () { PC.ui.openModal(); });
    el.btnGalleryNew.addEventListener('click', function () { PC.ui.openModal(); });
    el.navNew.addEventListener('click', function () { PC.ui.openModal(); });
    el.btnStudioBrowse.addEventListener('click', function () { showView('gallery'); });
    el.btnStudioAll.addEventListener('click', function () { showView('gallery'); });

    el.search.addEventListener('input', function () {
      filterState.query = el.search.value;
      renderGallery();
    });

    el.filter.addEventListener('click', function (event) {
      const target = event.target.closest('[data-filter]');
      if (!target) return;
      filterState.filter = target.dataset.filter;
      Array.prototype.forEach.call(el.filter.children, function (btn) {
        btn.classList.toggle('is-active', btn === target);
      });
      const favorites = filterState.filter === 'favorite';
      navItems.forEach(function (btn) {
        const active = btn.dataset.view === (favorites ? 'favorites' : 'gallery');
        btn.classList.toggle('is-active', active);
        if (active) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
      });
      renderGallery();
    });

    el.sort.addEventListener('change', function () {
      filterState.sort = el.sort.value;
      renderGallery();
    });
  }

  function refresh() {
    renderStats();
    renderRecent();
    el.navEditor.hidden = !PC.state.project;
    const currentView = document.body.dataset.view;
    if (currentView === 'gallery') {
      renderGallery();
    }
  }

  function init() {
    cache();
    bind();
    showView('studio');
    refresh();
  }

  PC.studio = {
    init: init,
    refresh: refresh,
    showView: showView,
    enterEditor: enterEditor
  };
})(window.PC = window.PC || {});
