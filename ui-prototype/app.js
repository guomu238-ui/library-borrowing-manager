(function (global) {
  'use strict';

  function resolveDataMode(loc) {
    if (global.LibraryLoginView) return global.LibraryLoginView.resolveMode(loc || global.location);
    var targetLoc = loc || (global && global.location) || null;
    var search = (targetLoc && targetLoc.search) || '';
    var explicit = '';
    if (typeof global.URLSearchParams === 'function') {
      explicit = (new global.URLSearchParams(search)).get('mode') || '';
    } else {
      var m = /[?&]mode=([^&#]+)/.exec(search);
      explicit = m ? decodeURIComponent(m[1]) : '';
    }
    if (explicit === 'demo') return 'demo';
    if (explicit === 'real') return 'real';
    if (targetLoc && (targetLoc.protocol === 'http:' || targetLoc.protocol === 'https:')) {
      var host = String(targetLoc.hostname || '').toLowerCase();
      return ['', '127.0.0.1', 'localhost', '[::1]', '::1'].indexOf(host) >= 0 ? 'real' : 'demo';
    }
    return 'demo';
  }

  // 模式选择先于依赖检查执行：真实模式下即便 HTTP 适配器缺失，也绝不切回演示模式。
  var DATA_MODE = resolveDataMode(global.location);
  var IS_REAL_MODE = DATA_MODE === 'real';
  var workspaceActive = false;
  var loginGate = null;
  var demoView = null;
  var demoPreview = null;
  var api = global.LibraryDataAccess || null;
  var httpApi = global.LibraryHttpDataAccess || null;

  var INIT_ERROR = null;
  if (IS_REAL_MODE && !httpApi) {
    INIT_ERROR = {
      code: 'HttpAdapterMissing',
      message: '本机 HTTP 数据适配器（http-data-access.js）未能加载或初始化失败，无法连接本机真实数据服务。',
      isInitError: true
    };
  } else if (!IS_REAL_MODE && !api) {
    INIT_ERROR = {
      code: 'DemoDataMissing',
      message: '演示数据模块（mock-data.js / data-access.js）未能加载或初始化失败，无法展示演示数据。',
      isInitError: true
    };
  }

  var PAGE_META = {
    books: {
      title: '图书与馆藏',
      subtitle: IS_REAL_MODE
        ? '本机 library.txt 真实书目检索、分类维护、资料编辑与实体馆藏上下架'
        : '浏览全馆书目、分类统计、馆藏数量汇总与单册入库／位置明细'
    },
    readers: {
      title: '读者',
      subtitle: IS_REAL_MODE
        ? '本机 library.txt 真实读者检索、姓名与联系维护、停用启用及历史查询'
        : '按姓名或编号查找读者，核对手机号、邮箱、借阅资格与历史记录'
    },
    circulation: {
      title: '借还办理',
      subtitle: IS_REAL_MODE
        ? '本机 library.txt 真实借书、还书与续借办理（30 天借期与规则校验实时写盘）'
        : '在浏览器演示沙盒中体验借出、归还与续借，确认后保存试玩进度'
    },
    fees: {
      title: '费用',
      subtitle: IS_REAL_MODE
        ? '本机 library.txt 真实逾期费用明细、全库欠费名单与全额缴费登记（不支持部分缴费/退款）'
        : '查看读者累计应收／已缴／未结清费用、逐笔明细与不可修改缴费历史'
    },
    statistics: {
      title: '统计',
      subtitle: IS_REAL_MODE
        ? '本机 library.txt 真实在借与逾期总览、逾期联系名单与书籍借阅排行榜（同一实时快照）'
        : '在借与逾期总览、逾期联系与欠费名单、书籍借阅排行榜'
    },
    history: {
      title: '历史查询',
      subtitle: IS_REAL_MODE
        ? '只读查阅读者、书籍与馆藏副本的全生命周期借阅、续借事件与缴费分摊（含正常已还 0 元记录）'
        : '浏览演示读者、书籍与馆藏的完整借阅、续借及缴费流水'
    },
    backup: {
      title: '备份恢复',
      subtitle: IS_REAL_MODE
        ? '基于 SHA-256 校验的手动备份、自动恢复前保护与受控覆盖恢复'
        : '导出浏览器演示快照，或重置初始演示数据；与本机正式备份独立'
    }
  };

  var state = {
    page: 'books',
    detailOpen: true,
    detailEntity: IS_REAL_MODE ? null : { type: 'book', id: 1 },
    bookCategoryId: 0,
    bookKeyword: '',
    readerKeyword: '',
    readerFilter: 'all',
    selectedReaderId: 101,
    circulationTab: 'borrow',
    borrowReaderId: null,
    borrowReaderQuery: '',
    borrowBookId: 1,
    borrowBookQuery: '',
    borrowCopyId: 102,
    returnLookupType: 'copy',
    returnQueryInput: '104',
    returnSelectedLoanId: 1002,
    returnLookupError: '',
    renewReaderId: 104,
    renewReaderQuery: '',
    feeReaderId: 105,
    feeReaderQuery: '',
    statsSection: 'overview',
    overviewTab: 'allActive',
    rankingScope: 'AllTime',
    rankingTopOnly: true,
    simulateEmptyStats: false
  };

  var realState = {
    localDate: '',
    lastRefreshedAt: '',
    initError: IS_REAL_MODE ? INIT_ERROR : null,
    booksDirty: false,
    booksLoading: false,
    booksError: IS_REAL_MODE ? INIT_ERROR : null,
    categoriesData: null,
    booksData: null,
    coversMap: {},
    booksSeq: 0,
    booksAbort: null,
    detailLoading: false,
    detailError: null,
    detailData: null,
    detailSeq: 0,
    detailAbort: null
  };

  function resolveBookWithCover(book, isReal) {
    if (!book) return book;
    if (!isReal) return book;
    var mapCover = realState.coversMap && realState.coversMap[String(book.id)];
    var effective = book.customCover || mapCover || null;
    if (!effective) return book;
    return {
      id: book.id,
      categoryId: book.categoryId,
      categoryLabel: book.categoryLabel,
      title: book.title,
      author: book.author,
      isbn: book.isbn,
      availability: book.availability,
      stockState: book.stockState,
      stockBadge: book.stockBadge,
      summaryText: book.summaryText,
      copies: book.copies,
      customCover: effective
    };
  }

  function formatCurrentTimeHms() {
    var now = new Date();
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());
  }

  function trimSpaces(str) {
    return String(str || '').replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
  }

  function abortControllerSafe(ctrl) {
    if (ctrl && typeof ctrl.abort === 'function') {
      try {
        ctrl.abort();
      } catch (_ignore) {}
    }
  }

  function clearRealBookDetailState() {
    abortControllerSafe(realState.detailAbort);
    realState.detailAbort = null;
    realState.detailSeq += 1;
    realState.detailLoading = false;
    realState.detailError = null;
    realState.detailData = null;
    if (state.detailEntity && state.detailEntity.type === 'book') {
      state.detailEntity = null;
    }
  }

  function loadRealBookDetail(bookId) {
    if (!workspaceActive || !IS_REAL_MODE) return;
    if (!httpApi) {
      realState.detailLoading = false;
      realState.detailError = realState.initError || {
        code: 'HttpAdapterMissing',
        message: '本机 HTTP 数据适配器（http-data-access.js）未能加载。',
        isInitError: true
      };
      realState.detailData = null;
      render();
      return;
    }
    abortControllerSafe(realState.detailAbort);
    realState.detailAbort = typeof global.AbortController === 'function' ? new global.AbortController() : null;
    var signal = realState.detailAbort ? realState.detailAbort.signal : undefined;
    var seq = ++realState.detailSeq;

    realState.detailLoading = true;
    realState.detailError = null;
    realState.detailData = null;
    render();

    httpApi.getBookDetail(bookId, realState.localDate, { signal: signal }).then(
      function (detail) {
        if (seq !== realState.detailSeq) return;
        realState.detailLoading = false;
        realState.detailError = null;
        realState.detailData = detail;
        render();
      },
      function (err) {
        if (err && err.aborted) return;
        if (seq !== realState.detailSeq) return;
        realState.detailLoading = false;
        realState.detailError = err || { code: 'RequestFailed', message: '读取书籍详情失败。' };
        realState.detailData = null;
        render();
      }
    );
  }

  function loadRealBooksData(options) {
    if (!workspaceActive || !IS_REAL_MODE) return;
    if (!httpApi) {
      realState.booksLoading = false;
      realState.booksError = realState.initError || {
        code: 'HttpAdapterMissing',
        message: '本机 HTTP 数据适配器（http-data-access.js）未能加载或初始化失败，无法连接本机真实数据服务。',
        isInitError: true
      };
      render();
      return;
    }
    var opts = options || {};
    if (opts.clearDetail) {
      clearRealBookDetailState();
    }

    abortControllerSafe(realState.booksAbort);
    realState.booksAbort = typeof global.AbortController === 'function' ? new global.AbortController() : null;
    var signal = realState.booksAbort ? realState.booksAbort.signal : undefined;
    var seq = ++realState.booksSeq;

    realState.booksLoading = true;
    realState.booksError = null;
    render();

    var healthPromise = httpApi.getHealth({ signal: signal }).then(
      function (h) {
        if (seq === realState.booksSeq && h && h.localDate) {
          realState.localDate = h.localDate;
        }
        return h;
      },
      function () {
        return null;
      }
    );

    var catPromise = httpApi.listCategories({ signal: signal }).then(
      function (data) { return { ok: true, data: data }; },
      function (err) { return { ok: false, error: err }; }
    );

    var booksPromise = httpApi.listBooks({
      categoryId: state.bookCategoryId,
      keyword: state.bookKeyword
    }, { signal: signal }).then(
      function (data) { return { ok: true, data: data }; },
      function (err) { return { ok: false, error: err }; }
    );

    var coversPromise = typeof httpApi.listCovers === 'function'
      ? httpApi.listCovers({ signal: signal }).then(
          function (map) { return map; },
          function () { return null; }
        )
      : Promise.resolve(null);

    return Promise.all([healthPromise, catPromise, booksPromise, coversPromise]).then(function (results) {
      if (seq !== realState.booksSeq) return { ok: false, superseded: true };
      var catRes = results[1];
      var booksRes = results[2];
      if (results[3] && typeof results[3] === 'object') {
        realState.coversMap = results[3];
      }

      if ((catRes.error && catRes.error.aborted) || (booksRes.error && booksRes.error.aborted)) {
        return { ok: false, aborted: true };
      }

      realState.booksLoading = false;

      if (catRes.ok) {
        realState.categoriesData = catRes.data;
      }

      if (booksRes.ok) {
        realState.booksData = booksRes.data;
        realState.booksError = null;
        realState.lastRefreshedAt = formatCurrentTimeHms();
        if (!catRes.ok && catRes.error) {
          realState.booksError = catRes.error;
        }
      } else {
        realState.booksError = booksRes.error || catRes.error || { code: 'RequestFailed', message: '读取书目失败。' };
        if (realState.booksError.code !== 'CategoryNotFound') {
          realState.booksData = null;
          if (!catRes.ok) {
            realState.categoriesData = null;
          }
        }
      }

      if (opts.refreshDetailIfOpen && state.detailEntity && state.detailEntity.type === 'book') {
        loadRealBookDetail(state.detailEntity.id);
      } else {
        render();
      }
      return { ok: !realState.booksError, error: realState.booksError };
    });
  }

  var lastFocusedBeforeModal = null;
  var activeReaderPicker = null;
  var activeBookPicker = null;
  var activeWriteBookPicker = null;
  var lastFocusedBeforeWriteModal = null;

  var writeModal = {
    open: false,
    type: 'addBook', // 'addBook' | 'addCopy' | 'editCover'
    step: 'form',    // 'form' | 'confirm' | 'submitting' | 'success' | 'ambiguous'
    requestSeq: 0,
    editCover: {
      book: null,
      mode: 'auto',
      presetId: 'systems',
      imageDataUrl: '',
      existingUrl: '',
      imageMetaText: '',
      processing: false,
      topError: ''
    },
    addBook: {
      title: '',
      author: '',
      isbn: '',
      categoryId: 1,
      isFirstLibraryMode: false,
      confirmFirstLibrary: false,
      fieldErrors: {},
      topError: '',
      result: null,
      refreshWarning: ''
    },
    addCopy: {
      selectedBook: null,
      queryText: '',
      receivedOn: '',
      location: '',
      fieldErrors: {},
      topError: '',
      result: null,
      refreshWarning: ''
    }
  };

  var dom = {
    appShell: document.getElementById('app-shell'),
    nav: document.getElementById('main-nav'),
    pageTitle: document.getElementById('page-title'),
    pageSubtitle: document.getElementById('page-subtitle'),
    protoBanner: document.getElementById('proto-banner'),
    demoDatePill: document.getElementById('demo-date-pill'),
    staleGenerationBanner: document.getElementById('stale-generation-banner'),
    staleGenerationText: document.getElementById('stale-generation-text'),
    toggleDetailBtn: document.getElementById('toggle-detail-btn'),
    contentPane: document.getElementById('content-pane'),
    detailPane: document.getElementById('detail-pane'),
    detailKicker: document.getElementById('detail-kicker'),
    detailTitle: document.getElementById('detail-title'),
    detailBody: document.getElementById('detail-body'),
    closeDetailBtn: document.getElementById('close-detail-btn'),
    modalBackdrop: document.getElementById('preview-modal-backdrop'),
    modalDialog: document.getElementById('preview-modal'),
    modalPreviewGrid: document.getElementById('modal-preview-grid'),
    modalTitle: document.getElementById('modal-title'),
    modalSlipList: document.getElementById('modal-slip-list'),
    modalQrSlot: document.getElementById('modal-qr-slot'),
    modalNote: document.getElementById('modal-note'),
    modalCloseBtn: document.getElementById('modal-close-btn'),
    modalCancelBtn: document.getElementById('modal-cancel-btn'),
    modalSubmitBtn: document.getElementById('modal-submit-btn'),
    writeModalBackdrop: document.getElementById('write-modal-backdrop'),
    writeModalDialog: document.getElementById('write-modal'),
    writeModalKicker: document.getElementById('write-modal-kicker'),
    writeModalTitle: document.getElementById('write-modal-title'),
    writeModalBody: document.getElementById('write-modal-body'),
    writeModalFooter: document.getElementById('write-modal-footer'),
    writeModalCloseBtn: document.getElementById('write-modal-close-btn'),
    liveAnnouncer: document.getElementById('live-announcer')
  };

  function esc(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function announce(msg) {
    if (dom.liveAnnouncer) {
      dom.liveAnnouncer.textContent = msg;
    }
  }

  function badgeHtml(tone, text) {
    var cls = 'badge-neutral';
    if (tone === 'ok') cls = 'badge-ok';
    else if (tone === 'warn') cls = 'badge-warn';
    else if (tone === 'danger') cls = 'badge-danger';
    return '<span class="badge ' + cls + '">' + esc(text) + '</span>';
  }

  function isEligibilityDeterminable(eligibility) {
    if (!eligibility) return false;
    if (eligibility.evaluationValid === false) return false;
    if (eligibility.status === 'InvalidDate' || eligibility.status === 'ReaderNotFound') return false;
    return (
      typeof eligibility.overdueCount === 'number' &&
      !isNaN(eligibility.overdueCount) &&
      typeof eligibility.unpaidFineCents === 'number' &&
      !isNaN(eligibility.unpaidFineCents)
    );
  }

  function eligibilityCalloutClass(eligibility, invalidTone) {
    if (!isEligibilityDeterminable(eligibility)) {
      return invalidTone || 'callout-warn';
    }
    if (
      eligibility.status === 'ReaderDisabled' ||
      eligibility.overdueCount > 0 ||
      eligibility.unpaidFineCents > 0
    ) {
      return 'callout-danger';
    }
    if (eligibility.canBorrow && eligibility.status === 'Ok') {
      return 'callout-ok';
    }
    return 'callout-warn';
  }

  function eligibilityBadge(eligibility) {
    if (!isEligibilityDeterminable(eligibility)) {
      return badgeHtml('warn', '暂无法判定');
    }
    switch (eligibility.status) {
      case 'Ok':
        return badgeHtml('ok', '可正常借阅（' + eligibility.activeCount + '/' + eligibility.maxActiveLoans + ' 册）');
      case 'LimitReached':
        return badgeHtml('warn', '已借满上限（' + eligibility.activeCount + '/' + eligibility.maxActiveLoans + ' 册）');
      case 'HasUnpaidFine':
        return badgeHtml('danger', '有未结清欠费（¥' + (eligibility.unpaidFineCents / 100).toFixed(2) + '）');
      case 'HasOverdue':
        return badgeHtml('danger', '逾期冻结（' + eligibility.overdueCount + ' 册未还，费用已结清）');
      case 'HasOverdueAndUnpaidFine':
        return badgeHtml('danger', '逾期冻结且欠费（' + eligibility.overdueCount + ' 册逾期 / ' + api.formatYuan(eligibility.unpaidFineCents) + '）');
      case 'ReaderDisabled':
        return badgeHtml('danger', '已停用（不可借/续借）');
      default:
        return badgeHtml('neutral', '状态待核对');
    }
  }

  function loanStateBadge(loan) {
    if (loan.displayState === 'Returned') {
      return badgeHtml('neutral', '已归还（' + loan.returnedOn + '）');
    }
    if (loan.displayState === 'Overdue') {
      return badgeHtml('danger', loan.dueHintText || '已逾期');
    }
    if (loan.daysDelta === 0) {
      return badgeHtml('warn', '今天应还');
    }
    return badgeHtml('ok', loan.dueHintText || '在借正常');
  }

  function syncTopBar() {
    var info = PAGE_META[state.page] || PAGE_META.books;
    dom.pageTitle.textContent = info.title;
    dom.pageSubtitle.textContent = info.subtitle;

    if (IS_REAL_MODE) {
      var initBroken = Boolean(realState.initError || (realState.booksError && realState.booksError.isInitError) ||
        (readersModule && readersModule.isInitBroken()));
      var offline = initBroken || (realState.booksError && realState.booksError.isNetworkError) ||
        (realState.detailError && realState.detailError.isNetworkError) ||
        (readersModule && readersModule.hasNetworkError()) ||
        (statisticsModule && statisticsModule.hasNetworkError());
      dom.protoBanner.classList.toggle('is-real', !offline);
      dom.protoBanner.classList.toggle('is-offline', Boolean(offline));
      if (initBroken) {
        dom.protoBanner.textContent = '本机真实数据 · 初始化失败';
      } else {
        dom.protoBanner.textContent = offline
          ? '本机真实数据 · 服务未连接'
          : '本机真实数据 · 图书/读者/借还/费用/统计与管理完善可用';
      }
      if (dom.staleGenerationBanner && httpApi && typeof httpApi.isGenerationStale === 'function') {
        var isStale = httpApi.isGenerationStale();
        dom.staleGenerationBanner.hidden = !isStale;
        if (dom.staleGenerationBanner.style) {
          dom.staleGenerationBanner.style.display = isStale ? 'flex' : 'none';
        }
      }

      if (initBroken) {
        dom.demoDatePill.textContent = '真实模式未就绪（适配器缺失）';
      } else if (realState.localDate) {
        dom.demoDatePill.textContent = '服务器日期：' + realState.localDate +
          (realState.lastRefreshedAt ? (' · 刷新于 ' + realState.lastRefreshedAt) : '');
      } else if (realState.booksLoading || (readersModule && readersModule.isLoading())) {
        dom.demoDatePill.textContent = '服务器日期：读取中...';
      } else if (offline) {
        dom.demoDatePill.textContent = '本机服务未连接';
      } else {
        dom.demoDatePill.textContent = '本机工作台（待加载）';
      }
      if (global.document) {
        global.document.title = '图书借阅管理 · 本机管理员工作台';
      }
    } else if (INIT_ERROR) {
      dom.protoBanner.classList.remove('is-real');
      dom.protoBanner.classList.add('is-offline');
      dom.protoBanner.textContent = '演示数据 · 初始化失败';
      dom.demoDatePill.textContent = '演示模式未就绪';
      if (global.document) {
        global.document.title = '图书借阅管理 · 初始化失败';
      }
    } else {
      var meta = api.getMeta();
      dom.protoBanner.classList.remove('is-real', 'is-offline');
      dom.protoBanner.textContent = '界面原型 · 演示数据';
      dom.demoDatePill.textContent = '统计基准日：' + meta.asOf;
      if (global.document) {
        global.document.title = '图书借阅管理 · 管理员工作台（界面原型）';
      }
    }

    var navButtons = dom.nav.querySelectorAll('.nav-item');
    navButtons.forEach(function (btn) {
      var active = btn.getAttribute('data-page') === state.page;
      btn.classList.toggle('is-active', active);
      if (active) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    });
  }

  function syncDetailPane() {
    dom.toggleDetailBtn.setAttribute('aria-expanded', state.detailOpen ? 'true' : 'false');
    dom.toggleDetailBtn.textContent = state.detailOpen ? '收起详情面板' : '展开详情面板';

    if (!state.detailOpen) {
      dom.detailPane.hidden = true;
      return;
    }

    dom.detailPane.hidden = false;
    if (!state.detailEntity) {
      dom.detailKicker.textContent = IS_REAL_MODE ? '本机真实详情' : '统一详情面板';
      dom.detailTitle.textContent = '未选择条目';
      dom.detailBody.innerHTML = IS_REAL_MODE
        ? '<p class="empty-hint">请从左侧真实书籍或读者列表中点击任意条目，在此查看详细资料与关联记录。</p>'
        : '<p class="empty-hint">点击左侧列表中的书籍或读者条目，在此查看详细副本、联系方式、借阅与关联状态。</p>';
      return;
    }

    if (state.detailEntity.type === 'book') {
      renderBookDetailPanel(state.detailEntity.id);
    } else if (state.detailEntity.type === 'reader') {
      if (IS_REAL_MODE) {
        if (readersModule) {
          readersModule.renderDetailPanel(state.detailEntity.id);
        } else {
          dom.detailKicker.textContent = '读者详情';
          dom.detailTitle.textContent = '模块未加载';
          dom.detailBody.innerHTML = '<div class="callout callout-danger"><strong>ReadersViewMissing</strong><br>读者模块（readers-view.js）未加载成功。</div>';
        }
      } else {
        renderReaderDetailPanel(state.detailEntity.id);
      }
    }
  }

  function renderBookDetailContent(book, isReal) {
    dom.detailKicker.textContent = '书籍详情 · 编号 #' + book.id;
    dom.detailTitle.textContent = '《' + book.title + '》';

    var copiesHtml = '';
    if (book.copies.length === 0) {
      copiesHtml =
        '<div class="callout callout-warn">' +
          '<strong>本馆暂未收藏</strong><br>' +
          '当前尚无实体馆藏副本，入库新册后将在此展示每册编号、入库日期及存放位置。' +
        '</div>';
    } else {
      copiesHtml = book.copies.map(function (c) {
        var borrowMeta = c.onLoan
          ? '<div class="cell-sub">当前借阅：借阅 #' + esc(c.activeLoanId) + ' · 读者 #' + esc(c.borrowerId) + ' ' + esc(c.borrowerName) + '（应还 ' + esc(c.dueOn) + '）' + (c.isOverdue ? ' · <strong style="color:var(--danger-text)">已逾期</strong>' : '') + '</div>'
          : (c.withdrawn ? '<div class="cell-sub">当前状态：已下架，保留编号与完整借阅历史</div>' : '');
        var actionArea = isReal
          ? '<div class="detail-actions" style="margin-top:8px;">' +
              (c.withdrawn
                ? '<button type="button" class="btn btn-primary btn-sm" data-real-toggle-copy-status="' + esc(c.id) + '" data-real-copy-book="' + esc(book.id) + '">恢复上架</button>'
                : (c.onLoan
                    ? '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-return-loan="' + esc(c.activeLoanId || 0) + '" data-real-jump-return-copy="' + esc(c.id) + '">去还书</button>'
                    : '<button type="button" class="btn btn-primary btn-sm" data-real-jump-borrow-book="' + esc(book.id) + '" data-real-jump-borrow-copy="' + esc(c.id) + '">去借出此册</button>')) +
              (!c.withdrawn
                ? '<button type="button" class="btn btn-danger btn-sm" data-real-toggle-copy-status="' + esc(c.id) + '" data-real-copy-book="' + esc(book.id) + '">下架</button>'
                : '') +
              '<button type="button" class="btn btn-secondary btn-sm" data-real-edit-copy="' + esc(c.id) + '" data-real-copy-book="' + esc(book.id) + '">改入库/位置</button>' +
              '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-copy-history="' + esc(c.id) + '">副本历史</button>' +
            '</div>'
          : '<div class="detail-actions" style="margin-top:8px;">' +
              (c.onLoan
                ? '<button type="button" class="btn btn-secondary btn-sm" data-jump-return-loan="' + esc(c.activeLoanId) + '" data-jump-return-copy="' + esc(c.id) + '">去还书预览</button>'
                : '<button type="button" class="btn btn-primary btn-sm" data-jump-borrow-book="' + esc(book.id) + '" data-jump-borrow-copy="' + esc(c.id) + '">预填借出此册</button>') +
            '</div>';

        return (
          '<div class="detail-card">' +
            '<div class="detail-card-head">' +
              '<span class="mono"><strong>馆藏 #' + esc(c.id) + '</strong></span>' +
              badgeHtml(c.withdrawn ? 'neutral' : (c.onLoan ? 'warn' : 'ok'), c.statusText) +
            '</div>' +
            '<div class="kv-grid">' +
              '<span class="kv-label">入库日期</span><span class="kv-value mono">' + esc(c.receivedOnText) + '</span>' +
              '<span class="kv-label">存放位置</span><span class="kv-value">' + esc(c.locationText) + '</span>' +
            '</div>' +
            borrowMeta +
            actionArea +
          '</div>'
        );
      }).join('');
    }

    var displayBook = resolveBookWithCover(book, isReal);
    var bookHeaderActions = isReal
      ? '<div class="detail-actions" style="margin-top:10px;">' +
          '<button type="button" class="btn btn-primary btn-sm" data-open-add-copy-for="' + esc(book.id) + '">+ 增加馆藏</button>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-real-edit-book="' + esc(book.id) + '">编辑书籍资料</button>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-open-edit-cover="' + esc(book.id) + '">修改封面 / 图片</button>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-book-history="' + esc(book.id) + '">查看书籍完整历史</button>' +
        '</div>'
      : '<div class="detail-actions" style="margin-top:10px;">' +
          '<button class="btn btn-secondary btn-sm" type="button" data-demo-edit-book="' + esc(book.id) + '">编辑演示书籍</button>' +
          '<button class="btn btn-secondary btn-sm" type="button" data-open-edit-cover="' + esc(book.id) + '">修改封面 / 图片</button>' +
        '</div>';

    dom.detailBody.innerHTML =
      (global.LibraryBookCovers ? global.LibraryBookCovers.render(displayBook, 'lg') : '') +
      '<div class="detail-card">' +
        '<div class="detail-card-head">' +
          badgeHtml(book.stockBadge.tone, book.stockBadge.text) +
          (book.categoryLabel ? badgeHtml('neutral', '分类：' + book.categoryLabel) : '') +
        '</div>' +
        '<div class="kv-grid">' +
          '<span class="kv-label">书籍编号</span><span class="kv-value mono">#' + esc(book.id) + '</span>' +
          '<span class="kv-label">作者</span><span class="kv-value">' + esc(book.author) + '</span>' +
          '<span class="kv-label">ISBN</span><span class="kv-value mono">' + esc(book.isbn) + '</span>' +
          '<span class="kv-label">馆藏汇总</span><span class="kv-value">' + esc(book.summaryText) + '</span>' +
        '</div>' +
        bookHeaderActions +
      '</div>' +
      '<div>' +
        '<h4 class="detail-section-title">各册实体馆藏明细（共 ' + esc(book.copies.length) + ' 册）</h4>' +
        copiesHtml +
      '</div>';
  }

  function renderBookDetailPanel(bookId) {
    if (IS_REAL_MODE) {
      dom.detailKicker.textContent = '书籍详情 · 编号 #' + bookId;
      if (realState.detailLoading) {
        dom.detailTitle.textContent = '正在加载详情...';
        dom.detailBody.innerHTML = '<div class="callout">正在向本机只读服务请求书籍 #' + esc(bookId) + ' 的馆藏明细...</div>';
        return;
      }
      if (realState.detailError) {
        dom.detailTitle.textContent = '详情读取失败';
        dom.detailBody.innerHTML =
          '<div class="callout callout-danger">' +
            '<strong>' + esc(realState.detailError.code || 'Error') + '</strong><br>' +
            esc(realState.detailError.message || '无法读取书籍详情。') +
          '</div>' +
          '<div class="detail-actions" style="margin-top:10px;">' +
            '<button type="button" class="btn btn-secondary btn-sm" id="retry-book-detail-btn" data-book-id="' + esc(bookId) + '">重试读取详情</button>' +
          '</div>';
        return;
      }
      if (!realState.detailData || realState.detailData.id !== bookId) {
        dom.detailTitle.textContent = '等待选择';
        dom.detailBody.innerHTML = '<p class="empty-hint">请点击左侧书籍列表重新加载该书详情。</p>';
        return;
      }
      renderBookDetailContent(realState.detailData, true);
      return;
    }

    var book = api.getBookDetail(bookId);
    if (!book) {
      dom.detailKicker.textContent = '书籍详情';
      dom.detailTitle.textContent = '未找到书籍';
      dom.detailBody.innerHTML = '<p class="empty-hint">所选书籍不存在。</p>';
      return;
    }
    renderBookDetailContent(book, false);
  }

  function renderReaderDetailPanel(readerId) {
    var detail = api.getReaderDetail(readerId);
    if (!detail) {
      dom.detailKicker.textContent = '读者详情';
      dom.detailTitle.textContent = '未找到读者';
      dom.detailBody.innerHTML = '<p class="empty-hint">所选读者不存在。</p>';
      return;
    }

    dom.detailKicker.textContent = '读者详情 · 编号 #' + detail.id;
    dom.detailTitle.textContent = detail.name;

    var contactPhoneHtml = detail.contact.hasPhone
      ? '<span class="mono">' + esc(detail.contact.phoneText) + '</span>'
      : badgeHtml('warn', detail.contact.phoneText);
    var contactEmailHtml = detail.contact.hasEmail
      ? '<span class="mono">' + esc(detail.contact.emailText) + '</span>'
      : '<span style="color:var(--ink-muted)">' + esc(detail.contact.emailText) + '</span>';

    var activeHtml = detail.activeLoans.length === 0
      ? '<p class="empty-hint">当前无未归还借阅记录。</p>'
      : detail.activeLoans.map(function (loan) {
          var renewBtn = loan.renewal && loan.renewal.eligible
            ? '<button type="button" class="btn btn-primary btn-sm" data-preview-renew="' + esc(loan.id) + '">续借预览</button>'
            : '<button type="button" class="btn btn-secondary btn-sm" disabled title="' + esc(loan.renewal ? loan.renewal.reasonText : '') + '">不可续借</button>';
          var renewNote = loan.renewal ? '<div class="cell-sub">' + esc(loan.renewal.reasonText) + '</div>' : '';

          return (
            '<div class="detail-card">' +
              '<div class="detail-card-head">' +
                '<span class="mono"><strong>借阅 #' + esc(loan.id) + '</strong> · 馆藏 #' + esc(loan.copyId) + '</span>' +
                loanStateBadge(loan) +
              '</div>' +
              '<div style="font-weight:600;">《' + esc(loan.bookTitle) + '》</div>' +
              '<div class="cell-sub mono">借出 ' + esc(loan.borrowedOn) + ' · 应还 ' + esc(loan.dueOn) + ' · 续借 ' + esc(loan.renewalCount) + '/2 次</div>' +
              renewNote +
              '<div class="detail-actions" style="margin-top:8px;">' +
                '<button type="button" class="btn btn-secondary btn-sm" data-preview-return="' + esc(loan.id) + '">还书预览</button>' +
                renewBtn +
              '</div>' +
            '</div>'
          );
        }).join('');

    var historyRows = detail.allLoans.map(function (loan) {
      var exemptLabel = !loan.fineApplicable ? ' · <span style="color:var(--ink-secondary)">启用前已归还，不追收</span>' : '';
      return (
        '<div class="detail-card">' +
          '<div class="detail-card-head">' +
            '<span class="mono">#' + esc(loan.id) + '（馆藏 #' + esc(loan.copyId) + '）</span>' +
            loanStateBadge(loan) +
          '</div>' +
          '<div style="font-weight:600;">《' + esc(loan.bookTitle) + '》</div>' +
          '<div class="cell-sub mono">借出 ' + esc(loan.borrowedOn) + ' · 应还 ' + esc(loan.dueOn) + ' · 续借 ' + esc(loan.renewalCount) + ' 次' + exemptLabel + '</div>' +
        '</div>'
      );
    }).join('');

    var rDetEligOk = isEligibilityDeterminable(detail.eligibility);
    var rDetUnpaidText = rDetEligOk ? api.formatYuan(detail.fees.totalUnpaidCents) : '暂无法判定';
    var rDetCalloutTone = eligibilityCalloutClass(detail.eligibility, 'callout-warn');

    dom.detailBody.innerHTML =
      '<div class="detail-card">' +
        '<div class="detail-card-head">' +
          '<span class="mono">读者编号 #' + esc(detail.id) + '</span>' +
          eligibilityBadge(detail.eligibility) +
        '</div>' +
        '<div class="kv-grid">' +
          '<span class="kv-label">手机号</span><span class="kv-value">' + contactPhoneHtml + '</span>' +
          '<span class="kv-label">邮箱</span><span class="kv-value">' + contactEmailHtml + '</span>' +
          (detail.contact.hasLegacy ? '<span class="kv-label">旧资料</span><span class="kv-value">' + esc(detail.contact.legacyText) + '</span>' : '') +
          '<span class="kv-label">在借／上限</span><span class="kv-value mono">' + esc(detail.eligibility.activeCount) + ' / ' + esc(detail.eligibility.maxActiveLoans) + ' 册</span>' +
          '<span class="kv-label">未结清欠费</span><span class="kv-value mono">' + esc(rDetUnpaidText) + '</span>' +
        '</div>' +
        '<div class="callout ' + rDetCalloutTone + '" style="margin-top:10px;font-size:12.5px;">' +
          esc(detail.eligibility.reasonText) +
        '</div>' +
        '<div class="detail-actions" style="margin-top:10px;">' +
          '<button type="button" class="btn btn-secondary btn-sm" data-jump-fees="' + esc(detail.id) + '">查看费用明细</button>' +
          '<button type="button" class="btn btn-primary btn-sm" data-jump-borrow-reader="' + esc(detail.id) + '">去借还办理</button>' +
        '</div>' +
      '</div>' +
      '<div>' +
        '<h4 class="detail-section-title">当前未归还借阅（' + esc(detail.activeLoans.length) + ' 笔）</h4>' +
        activeHtml +
      '</div>' +
      '<div>' +
        '<h4 class="detail-section-title">全部借阅历史（共 ' + esc(detail.allLoans.length) + ' 笔）</h4>' +
        (historyRows || '<p class="empty-hint">暂无历史记录。</p>') +
      '</div>';
  }

  // ==================== 页面 1：图书与馆藏 ====================
  function buildBooksViewHtml(catInfo, listRes, options) {
    var opts = options || {};
    var pillsHtml =
      '<button type="button" class="chip-btn ' + (state.bookCategoryId === 0 ? 'is-active' : '') + '" data-book-cat="0">' +
        '全部 <span class="chip-count">(' + esc(catInfo.catalog.bookCount) + ')</span>' +
      '</button>' +
      catInfo.categories.map(function (c) {
        var active = state.bookCategoryId === c.id ? 'is-active' : '';
        return (
          '<button type="button" class="chip-btn ' + active + '" data-book-cat="' + esc(c.id) + '">' +
            esc(c.name) + ' <span class="chip-count">(' + esc(c.bookCount) + ')</span>' +
          '</button>'
        );
      }).join('');

    var rowsHtml = '';
    if (opts.scopeError) {
      rowsHtml =
        '<div class="callout callout-warn">' +
          '<strong>' + esc(opts.scopeError.code || 'CategoryNotFound') + '</strong>：' +
          esc(opts.scopeError.message || '当前所选分类不存在或已变更。') +
          '<div style="margin-top:10px;">' +
            '<button type="button" class="btn btn-secondary btn-sm" id="reset-book-filters-btn">切回全馆全部书籍</button>' +
          '</div>' +
        '</div>';
    } else if (!listRes || listRes.items.length === 0) {
      var isEmptyLib = listRes && listRes.scopeCategoryId === 0 && !listRes.keyword && listRes.scopeSummary.bookCount === 0;
      rowsHtml = isEmptyLib
        ? '<div class="empty-box"><img class="empty-illustration" src="assets/empty-shelf.svg" alt="等待好书的书架">' +
            '<p style="margin:0 0 8px;font-weight:600;">当前数据文件中暂无书籍记录</p>' +
            '<p style="margin:0;font-size:12.5px;">可点击上方「新增书籍」开始整理本馆书目。</p>' +
          '</div>'
        : '<div class="empty-box"><img class="empty-illustration" src="assets/empty-shelf.svg" alt="等待好书的书架">' +
            '<p style="margin:0 0 10px;font-weight:600;">未找到匹配的书籍记录</p>' +
            '<p style="margin:0 0 14px;font-size:12.5px;">当前范围「' + esc(listRes ? listRes.scopeName : '全部') + '」' +
              (listRes && listRes.keyword ? ('，关键词「' + esc(listRes.keyword) + '」') : '（该分类下暂无书籍）') +
            '</p>' +
            '<button type="button" class="btn btn-secondary btn-sm" id="reset-book-filters-btn">查看全馆全部书籍</button>' +
          '</div>';
    } else {
      rowsHtml =
        '<div class="table-wrap">' +
          '<table class="data-table">' +
            '<thead>' +
              '<tr>' +
                '<th class="cover-cell">封面</th>' +
                '<th style="width:58px;">编号</th>' +
                '<th>书名 ／ 作者 ／ ISBN</th>' +
                '<th style="width:76px;">分类</th>' +
                '<th>馆藏汇总与可借状态</th>' +
                '<th style="width:88px;">操作</th>' +
              '</tr>' +
            '</thead>' +
            '<tbody>' +
              listRes.items.map(function (b) {
                var isSelected = state.detailOpen && state.detailEntity && state.detailEntity.type === 'book' && state.detailEntity.id === b.id;
                var displayRowBook = resolveBookWithCover(b, IS_REAL_MODE);
                return (
                  '<tr class="is-clickable ' + (isSelected ? 'is-selected' : '') + '">' +
                    '<td class="cover-cell">' + (global.LibraryBookCovers ? global.LibraryBookCovers.render(displayRowBook, 'sm') : '') + '</td>' +
                    '<td class="mono nowrap">#' + esc(b.id) + '</td>' +
                    '<td class="wrap-anywhere">' +
                      '<button type="button" class="cell-title-btn wrap-anywhere" data-select-book="' + esc(b.id) + '">《' + esc(b.title) + '》</button>' +
                      '<div class="cell-sub wrap-anywhere">' + esc(b.author) + ' · <span class="mono">' + esc(b.isbn) + '</span></div>' +
                    '</td>' +
                    '<td class="nowrap">' + (b.categoryLabel ? badgeHtml('neutral', b.categoryLabel) : '<span style="color:var(--ink-muted)">—</span>') + '</td>' +
                    '<td>' +
                      '<div>' + badgeHtml(b.stockBadge.tone, b.stockBadge.text) + '</div>' +
                      '<div class="cell-sub mono" style="font-size:12px;">' + esc(b.summaryText) + '</div>' +
                    '</td>' +
                    '<td class="nowrap">' +
                      '<div class="cell-actions">' +
                        '<button type="button" class="btn btn-secondary btn-sm" data-select-book="' + esc(b.id) + '">馆藏详情</button>' +
                      '</div>' +
                    '</td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>';
    }

    var scopeName = listRes ? listRes.scopeName : '待确认';
    var summary = listRes ? listRes.scopeSummary : null;
    var hasAnyBook = catInfo && catInfo.catalog && catInfo.catalog.bookCount > 0;
    var realActionBtns = opts.showRealActions
      ? '<button type="button" class="btn btn-primary btn-sm" id="open-add-book-btn">+ 新增书籍</button>' +
        '<button type="button" class="btn btn-secondary btn-sm" id="open-add-copy-btn"' +
          (hasAnyBook ? '' : ' disabled title="请先新增至少一种书籍再入库馆藏"') + '>+ 增加馆藏</button>' +
        '<button type="button" class="btn btn-secondary btn-sm" id="open-category-manager-btn">分类维护</button>'
      : '';
    var refreshBtn = opts.showRefresh
      ? '<button type="button" class="btn btn-secondary btn-sm" id="refresh-books-btn">' + (opts.loading ? '刷新中...' : '刷新') + '</button>'
      : '';
    var loadingBanner = opts.loading
      ? '<div class="callout" style="margin-bottom:12px;">正在从本机服务同步最新 library.txt 馆藏数据...</div>'
      : '';

    return (
      loadingBanner +
      '<div class="kpi-grid">' +
        '<div class="kpi-box"><div class="kpi-label">当前范围书籍种数（' + esc(scopeName) + '）</div><div class="kpi-value">' + (summary ? esc(summary.bookCount) + ' 种' : '—') + '</div></div>' +
        '<div class="kpi-box"><div class="kpi-label">范围内馆藏总册数</div><div class="kpi-value">' + (summary ? esc(summary.copyCount) + ' 册' : '—') + '</div></div>' +
        '<div class="kpi-box"><div class="kpi-label">当前已借出</div><div class="kpi-value">' + (summary ? esc(summary.borrowedCount) + ' 册' : '—') + '</div></div>' +
        '<div class="kpi-box is-highlight"><div class="kpi-label">当前可借册数</div><div class="kpi-value is-ok">' + (summary ? esc(summary.availableCount) + ' 册' : '—') + '</div></div>' +
      '</div>' +
      '<div class="panel-card">' +
        '<div class="section-header">' +
          '<h3 class="section-title">分类筛选与书目检索</h3>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
            '<span class="section-meta">' +
              (listRes
                ? ('范围：<strong>' + esc(listRes.scopeName) + '</strong> · 显示 ' + esc(listRes.items.length) + ' / ' + esc(listRes.scopeSummary.bookCount) + ' 种')
                : '分类有效，当前范围需重新选择') +
            '</span>' +
            realActionBtns +
            refreshBtn +
          '</div>' +
        '</div>' +
        '<div class="chip-group" style="margin-bottom:12px;" role="group" aria-label="书籍分类切换">' + pillsHtml + '</div>' +
        '<form class="search-form" id="book-search-form">' +
          '<label for="book-search-input" class="sr-only">按书名或作者查找</label>' +
          '<input id="book-search-input" class="text-input" type="search" value="' + esc(state.bookKeyword) + '" placeholder="输入书名或作者关键词（支持纯数字书名及英文大小写匹配）">' +
          '<button type="submit" class="btn btn-primary">查找</button>' +
          (state.bookKeyword ? '<button type="button" class="btn btn-secondary" id="clear-book-search-btn">清除搜索</button>' : '') +
        '</form>' +
        '<div style="margin-top:12px;">' + rowsHtml + '</div>' +
      '</div>'
    );
  }

  function renderRealBooksPage() {
    if (realState.booksError && realState.booksError.code !== 'CategoryNotFound') {
      var err = realState.booksError;
      var kpiDash =
        '<div class="kpi-grid">' +
          '<div class="kpi-box"><div class="kpi-label">当前范围书籍种数</div><div class="kpi-value">—</div></div>' +
          '<div class="kpi-box"><div class="kpi-label">范围内馆藏总册数</div><div class="kpi-value">—</div></div>' +
          '<div class="kpi-box"><div class="kpi-label">当前已借出</div><div class="kpi-value">—</div></div>' +
          '<div class="kpi-box"><div class="kpi-label">当前可借册数</div><div class="kpi-value">—</div></div>' +
        '</div>';
      var isFileMissing = err.code === 'FileNotFound';
      var firstCreateAction = isFileMissing
        ? '<div style="margin-top:12px;display:flex;gap:10px;flex-wrap:wrap;align-items:center;">' +
            '<button type="button" class="btn btn-primary" id="open-first-book-btn">在当前配置位置创建书库并添加第一本书</button>' +
            '<span class="field-hint">仅对后台启动时配置的数据文件路径生效，确认后才原子建库并保存。</span>' +
          '</div>'
        : '';
      var corruptHint = err.code === 'InvalidDataFile'
        ? '<p style="margin:10px 0 0;font-size:12.5px;color:var(--danger-text);font-weight:600;">数据文件损坏或未通过校验时，系统不会按空库覆盖原文件；请修复数据文件后再点击重试。</p>'
        : '';

      dom.contentPane.innerHTML =
        kpiDash +
        '<div class="panel-card">' +
          '<div class="section-header">' +
            '<h3 class="section-title">' + (err.isInitError ? '本机真实工作台初始化失败' : '本机真实数据加载失败') + '</h3>' +
            '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
              '<button type="button" class="btn btn-primary btn-sm" id="reload-page-btn">重新加载页面</button>' +
              (err.isInitError ? '' : '<button type="button" class="btn btn-secondary btn-sm" id="refresh-books-btn">重试请求</button>') +
            '</div>' +
          '</div>' +
          '<div class="callout callout-danger">' +
            '<strong>' + esc(err.code || 'LoadError') + '</strong>' +
            (err.httpStatus ? ('（HTTP ' + esc(err.httpStatus) + '）') : '') + '<br>' +
            esc(err.message || '无法从本机服务获取图书数据。') +
          '</div>' +
          firstCreateAction +
          corruptHint +
          '<p style="margin:12px 0 0;font-size:12.5px;color:var(--ink-secondary);">' +
            '为避免误导，真实数据模式下初始化或接口失败时不会回退为演示数据。若只想查看静态原型示例，可访问 <code>?mode=demo</code>。' +
          '</p>' +
        '</div>';
      return;
    }

    if (!realState.categoriesData || (!realState.booksData && !realState.booksError)) {
      dom.contentPane.innerHTML =
        '<div class="panel-card">' +
          '<div class="section-header">' +
            '<h3 class="section-title">正在读取本机真实书目</h3>' +
            '<button type="button" class="btn btn-secondary btn-sm" id="refresh-books-btn">刷新</button>' +
          '</div>' +
          '<div class="callout">正在连接本机 HTTP 服务并加载 library.txt 馆藏数据...</div>' +
        '</div>';
      return;
    }

    var scopeErr = (realState.booksError && realState.booksError.code === 'CategoryNotFound')
      ? realState.booksError
      : null;

    dom.contentPane.innerHTML = buildBooksViewHtml(
      realState.categoriesData,
      scopeErr ? null : realState.booksData,
      {
        showRefresh: true,
        showRealActions: true,
        loading: realState.booksLoading,
        scopeError: scopeErr
      }
    );
  }

  function renderPendingIntegrationPage(pageId) {
    var meta = PAGE_META[pageId] || { title: '功能模块' };
    dom.contentPane.innerHTML =
      '<div class="panel-card">' +
        '<div class="section-header">' +
          '<h3 class="section-title">' + esc(meta.title) + ' · 待接入</h3>' +
          badgeHtml('neutral', 'Phase 12G 暂未接入真实读写') +
        '</div>' +
        '<div class="callout callout-warn" style="margin-bottom:14px;">' +
          '<strong>当前处于「本机真实数据 · 图书／读者／借还／费用可用，统计待接入」模式</strong><br>' +
          '当前已在「图书与馆藏」「读者」「借还办理」「费用」栏目接入真实读写与持久保存。为防止真假数据混用或误操作写盘，「' + esc(meta.title) + '」暂不展示演示数据，所有业务写按钮保持停用。' +
        '</div>' +
        '<p style="margin:0 0 14px;font-size:13px;color:var(--ink-secondary);">' +
          '• 需要管理真实书目与实体馆藏，请切回「图书与馆藏」；需要维护读者请切往「读者」；需要办理借还或核对缴费，请切往「借还办理」或「费用」。<br>' +
          '• 需要查看完整统计或榜单，请继续使用命令行程序 <code>library_app.exe</code>（后续阶段接入网页工作台）。<br>' +
          '• 若仅需演示全套交互原型页面，请在地址栏加上 <code>?mode=demo</code> 访问。' +
        '</p>' +
        '<div style="display:flex;gap:10px;flex-wrap:wrap;">' +
          '<button type="button" class="btn btn-primary" data-jump-books-page="true">返回图书与馆藏</button>' +
          '<button type="button" class="btn btn-secondary" id="jump-real-readers-btn">前往读者名录</button>' +
          '<a class="btn btn-secondary" href="?mode=demo" style="text-decoration:none;">进入演示数据模式</a>' +
        '</div>' +
      '</div>';
  }

  function renderBooksPage() {
    if (IS_REAL_MODE) {
      renderRealBooksPage();
      return;
    }

    var catInfo = api.listCategories();
    var listRes = api.listBooks({
      categoryId: state.bookCategoryId,
      keyword: state.bookKeyword
    });

    dom.contentPane.innerHTML = buildBooksViewHtml(catInfo, listRes, {
      showRefresh: false,
      loading: false,
      scopeError: null
    });
  }

  // ==================== 页面 2：读者 ====================
  function renderReadersPage() {
    var res = api.findReaders({
      keyword: state.readerKeyword,
      filterMode: state.readerFilter
    });

    var filterPills = [
      { id: 'all', label: '全部读者' },
      { id: 'missingPhone', label: '手机号待补齐（旧资料兼容）' },
      { id: 'restricted', label: '当前借阅受限' }
    ].map(function (f) {
      return '<button type="button" class="chip-btn ' + (state.readerFilter === f.id ? 'is-active' : '') + '" data-reader-filter="' + esc(f.id) + '">' + esc(f.label) + '</button>';
    }).join('');

    var bodyHtml = '';
    if (res.items.length === 0) {
      bodyHtml =
        '<div class="empty-box">' +
          '<p style="margin:0 0 10px;font-weight:600;">未找到符合条件的读者</p>' +
          '<p style="margin:0 0 14px;font-size:12.5px;">同名读者均以独立编号区分；可清除关键词后查看全部演示读者。</p>' +
          '<button type="button" class="btn btn-secondary btn-sm" id="reset-reader-search-btn">重置查找条件</button>' +
        '</div>';
    } else {
      bodyHtml =
        '<div class="table-wrap">' +
          '<table class="data-table">' +
            '<thead>' +
              '<tr>' +
                '<th style="width:118px;">编号与姓名</th>' +
                '<th>联系方式（手机必填 ／ 邮箱选填）</th>' +
                '<th>借阅资格与说明</th>' +
                '<th style="width:116px;">操作</th>' +
              '</tr>' +
            '</thead>' +
            '<tbody>' +
              res.items.map(function (r) {
                var isSelected = state.detailOpen && state.detailEntity && state.detailEntity.type === 'reader' && state.detailEntity.id === r.id;
                var phoneView = r.contact.hasPhone
                  ? '<span class="mono nowrap">' + esc(r.contact.phoneText) + '</span>'
                  : badgeHtml('warn', r.contact.phoneText);
                var emailView = r.contact.hasEmail
                  ? '<span class="mono wrap-anywhere">' + esc(r.contact.emailText) + '</span>'
                  : '<span style="color:var(--ink-muted)">邮箱：未填写</span>';
                var legacyView = r.contact.hasLegacy
                  ? '<div class="cell-sub wrap-anywhere">' + esc(r.contact.legacyText) + '</div>'
                  : '';

                return (
                  '<tr class="is-clickable ' + (isSelected ? 'is-selected' : '') + '">' +
                    '<td class="nowrap">' +
                      '<span class="mono" style="color:var(--ink-secondary);margin-right:4px;">#' + esc(r.id) + '</span>' +
                      '<button type="button" class="cell-title-btn nowrap" data-select-reader="' + esc(r.id) + '">' + esc(r.name) + '</button>' +
                      '<div class="cell-sub mono nowrap">在借 ' + esc(r.eligibility.activeCount) + ' / ' + esc(r.eligibility.maxActiveLoans) + ' 册</div>' +
                    '</td>' +
                    '<td class="wrap-anywhere">' +
                      '<div>' + phoneView + '</div>' +
                      '<div class="cell-sub wrap-anywhere">' + emailView + '</div>' +
                      legacyView +
                    '</td>' +
                    '<td class="wrap-anywhere">' +
                      '<div>' + eligibilityBadge(r.eligibility) + '</div>' +
                      '<div class="cell-sub wrap-anywhere">' + esc(r.eligibility.reasonText) + '</div>' +
                    '</td>' +
                    '<td class="nowrap">' +
                      '<div class="cell-actions">' +
                        '<button type="button" class="btn btn-secondary btn-sm" data-select-reader="' + esc(r.id) + '">详情</button>' +
                        '<button type="button" class="btn btn-ghost btn-sm" data-jump-fees="' + esc(r.id) + '">费用</button>' +
                      '</div>' +
                    '</td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>';
    }

    dom.contentPane.innerHTML =
      '<div class="panel-card">' +
        '<div class="section-header">' +
          '<h3 class="section-title">读者检索与资料核对（共 ' + esc(res.totalReaders) + ' 位）</h3>' +
          '<span class="section-meta">同名读者分别列示独立编号；旧缺手机号读者可正常借还、续借与缴费</span>' +
        '</div>' +
        '<div class="chip-group" style="margin-bottom:12px;">' + filterPills + '</div>' +
        '<form class="search-form" id="reader-search-form">' +
          '<label for="reader-search-input" class="sr-only">按读者姓名或编号查找</label>' +
          '<input id="reader-search-input" class="text-input" type="search" value="' + esc(state.readerKeyword) + '" placeholder="输入读者编号（如 101）或姓名关键词（如 林清音）">' +
          '<button type="submit" class="btn btn-primary">查找</button>' +
          (state.readerKeyword ? '<button type="button" class="btn btn-secondary" id="clear-reader-search-btn">清除</button>' : '') +
        '</form>' +
        '<div style="margin-top:12px;">' + bodyHtml + '</div>' +
      '</div>';
  }

  // ==================== 页面 3：借还办理 ====================
  function destroyPickers() {
    if (activeReaderPicker && typeof activeReaderPicker.destroy === 'function') {
      activeReaderPicker.destroy();
    }
    activeReaderPicker = null;
    if (activeBookPicker && typeof activeBookPicker.destroy === 'function') {
      activeBookPicker.destroy();
    }
    activeBookPicker = null;
  }

  function renderCirculationPage() {
    destroyPickers();
    var tabsHtml = [
      { id: 'borrow', label: '借出办理预览' },
      { id: 'return', label: '归还办理预览' },
      { id: 'renew', label: '续借办理预览' }
    ].map(function (t) {
      return '<button type="button" class="subtab-btn ' + (state.circulationTab === t.id ? 'is-active' : '') + '" data-circ-tab="' + esc(t.id) + '">' + esc(t.label) + '</button>';
    }).join('');

    var tabContent = '';
    if (state.circulationTab === 'borrow') {
      tabContent = renderBorrowTab();
    } else if (state.circulationTab === 'return') {
      tabContent = renderReturnTab();
    } else {
      tabContent = renderRenewTab();
    }

    dom.contentPane.innerHTML =
      '<div class="panel-card">' +
        '<div class="subtab-bar" role="tablist" aria-label="借还业务分支">' + tabsHtml + '</div>' +
        tabContent +
      '</div>';

    if (state.circulationTab === 'borrow') {
      var pickerMount = document.getElementById('borrow-reader-picker-mount');
      if (pickerMount && global.LibraryReaderPicker) {
        activeReaderPicker = global.LibraryReaderPicker.create({
          mountEl: pickerMount,
          dataAccess: api,
          mode: 'borrow',
          initialReaderId: state.borrowReaderId,
          initialQuery: state.borrowReaderQuery,
          onQueryChange: function (text) {
            state.borrowReaderQuery = text;
          },
          onSelectionChange: function (nextReaderId) {
            if (state.borrowReaderId === nextReaderId) {
              return;
            }
            state.borrowReaderId = nextReaderId;
            updateBorrowDownstreamDom();
          }
        });
      }
      var bookMount = document.getElementById('borrow-book-picker-mount');
      if (bookMount && global.LibraryBookPicker) {
        activeBookPicker = global.LibraryBookPicker.create({
          mountEl: bookMount,
          dataAccess: api,
          initialBookId: state.borrowBookId,
          initialQuery: state.borrowBookQuery,
          onQueryChange: function (text) {
            state.borrowBookQuery = text;
          },
          onSelectionChange: function (nextBookId) {
            if (state.borrowBookId === nextBookId) {
              return;
            }
            state.borrowBookId = nextBookId;
            if (!nextBookId) {
              state.borrowCopyId = 0;
            }
            var ctrl = buildBookCopySelectControls();
            var copySel = document.getElementById('borrow-copy-select');
            if (copySel) {
              copySel.innerHTML = ctrl.copyOptions;
              copySel.disabled = ctrl.copiesEmpty;
            }
            updateBorrowDownstreamDom();
          }
        });
      }
    } else if (state.circulationTab === 'renew') {
      var renewMount = document.getElementById('renew-reader-picker-mount');
      if (renewMount && global.LibraryReaderPicker) {
        activeReaderPicker = global.LibraryReaderPicker.create({
          mountEl: renewMount,
          dataAccess: api,
          mode: 'renew',
          inputId: 'renew-reader-search-input',
          listId: 'renew-reader-picker-listbox',
          labelText: '搜索并明确选择需要办理续借的读者（支持中文／英文姓名或读者编号）',
          emptySelectText: '请输入读者姓名或编号搜索，点击或按 ↑↓ 后回车选中读者查看可续借记录。',
          initialReaderId: state.renewReaderId,
          initialQuery: state.renewReaderQuery,
          onQueryChange: function (text) {
            state.renewReaderQuery = text;
          },
          onSelectionChange: function (nextReaderId) {
            if (state.renewReaderId === nextReaderId) {
              return;
            }
            state.renewReaderId = nextReaderId;
            updateRenewDownstreamDom();
          }
        });
      }
    }
  }

  function buildBorrowDownstreamHtml() {
    var readerDetail = state.borrowReaderId ? api.getReaderDetail(state.borrowReaderId) : null;
    var borrowEligValid = readerDetail ? isEligibilityDeterminable(readerDetail.eligibility) : false;
    var borrowCalloutTone = readerDetail ? eligibilityCalloutClass(readerDetail.eligibility, 'callout-danger') : 'callout-warn';
    var eligibilityBanner = readerDetail
      ? '<div class="callout ' + borrowCalloutTone + '" style="margin-top:12px;">' +
          '<strong>已选读者资格（#' + esc(readerDetail.id) + ' ' + esc(readerDetail.name) + ' · ' + esc(readerDetail.contact.phoneText) + '）：</strong>' +
          (borrowEligValid
            ? ('在借 ' + esc(readerDetail.eligibility.activeCount) + ' / ' + esc(readerDetail.eligibility.maxActiveLoans) + ' 册，' +
               '逾期 ' + esc(readerDetail.eligibility.overdueCount) + ' 册，' +
               '未结清 ' + esc(api.formatYuan(readerDetail.eligibility.unpaidFineCents)) + '。')
            : '资格与费用暂无法判定。') +
          esc(readerDetail.eligibility.reasonText) +
        '</div>'
      : '<div class="callout callout-warn" style="margin-top:12px;">' +
          '<strong>尚未确认读者：</strong>请在上方搜索读者姓名或编号后，点击或按键盘上下键 + Enter 明确选中一名读者（输入文字不算选中）。' +
        '</div>';

    var preview = api.previewBorrow(state.borrowReaderId, state.borrowCopyId);
    var previewHtml = preview.ok
      ? '<div class="preview-box">' +
          '<div class="section-header" style="margin-bottom:8px;">' +
            '<strong>将确认提交的信息预览</strong>' +
            badgeHtml('ok', '预检通过，可打开确认预览') +
          '</div>' +
          '<dl class="slip-list">' +
            preview.fields.map(function (f) { return '<dt>' + esc(f.label) + '</dt><dd>' + esc(f.value) + '</dd>'; }).join('') +
          '</dl>' +
          '<div style="margin-top:12px;display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;">' +
            '<button type="button" class="btn btn-primary" id="open-borrow-preview-btn">打开借书确认预览</button>' +
          '</div>' +
        '</div>'
      : '<div class="preview-box">' +
          '<div class="callout ' + (state.borrowReaderId ? 'callout-danger' : 'callout-warn') + '" style="margin-bottom:10px;"><strong>暂不能办理借书：</strong>' + esc(preview.reason) + '</div>' +
          '<div style="display:flex;justify-content:flex-end;">' +
            '<button type="button" class="btn btn-primary" disabled title="' + esc(preview.reason) + '">打开借书确认预览（当前不可借）</button>' +
          '</div>' +
        '</div>';

    return eligibilityBanner + previewHtml;
  }

  function updateBorrowDownstreamDom() {
    var slot = document.getElementById('borrow-downstream-slot');
    if (slot) {
      slot.innerHTML = buildBorrowDownstreamHtml();
    }
  }

  function buildBookCopySelectControls() {
    if (!state.borrowBookId) {
      state.borrowCopyId = 0;
      return {
        copyOptions: '<option value="0">请先在上方搜索并选择具体书籍</option>',
        copiesEmpty: true
      };
    }

    var chosenBookDetail = api.getBookDetail(state.borrowBookId);
    var copies = chosenBookDetail ? chosenBookDetail.copies : [];

    if (!copies.some(function (c) { return c.id === state.borrowCopyId; })) {
      var avail = copies.find(function (c) { return !c.onLoan; });
      state.borrowCopyId = avail ? avail.id : (copies[0] ? copies[0].id : 0);
    }

    var copyOptions = copies.length === 0
      ? '<option value="0">该书暂无实体馆藏（本馆暂未收藏）</option>'
      : copies.map(function (c) {
          return '<option value="' + esc(c.id) + '" ' + (c.id === state.borrowCopyId ? 'selected' : '') + '>馆藏 #' + esc(c.id) + ' · ' + esc(c.statusText) + ' · ' + esc(c.locationText) + '</option>';
        }).join('');

    return { copyOptions: copyOptions, copiesEmpty: copies.length === 0 };
  }

  function renderBorrowTab() {
    var ctrl = buildBookCopySelectControls();
    return (
      '<div class="form-grid-2">' +
        '<div class="field-group" id="borrow-reader-picker-mount"></div>' +
        '<div id="borrow-book-copy-slot">' +
          '<div class="field-group" id="borrow-book-picker-mount"></div>' +
          '<div class="field-group" style="margin-top:12px;">' +
            '<label class="field-label" for="borrow-copy-select">3. 选择具体实体馆藏副本</label>' +
            '<select id="borrow-copy-select" class="select-input" ' + (ctrl.copiesEmpty ? 'disabled' : '') + '>' + ctrl.copyOptions + '</select>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div id="borrow-downstream-slot">' + buildBorrowDownstreamHtml() + '</div>'
    );
  }

  function renderReturnTab() {
    var activeLoans = api.getOverview('allActive').allActiveLoans;
    var preview = api.previewReturn(state.returnSelectedLoanId);
    var isLoanMode = state.returnLookupType === 'loan';

    var modeSwitchHtml =
      '<div class="chip-group" style="margin-bottom:10px;" role="radiogroup" aria-label="选择还书定位编号类型">' +
        '<span class="field-label" style="margin-right:4px;">编号类型：</span>' +
        '<button type="button" class="chip-btn ' + (!isLoanMode ? 'is-active' : '') + '" data-return-mode="copy" role="radio" aria-checked="' + (!isLoanMode ? 'true' : 'false') + '">按馆藏编号（默认）</button>' +
        '<button type="button" class="chip-btn ' + (isLoanMode ? 'is-active' : '') + '" data-return-mode="loan" role="radio" aria-checked="' + (isLoanMode ? 'true' : 'false') + '">按借阅编号</button>' +
      '</div>';

    var quickRows = activeLoans.map(function (loan) {
      var selected = loan.id === state.returnSelectedLoanId ? 'is-selected' : '';
      return (
        '<tr class="is-clickable ' + selected + '">' +
          '<td class="mono nowrap">#' + esc(loan.id) + '</td>' +
          '<td class="mono nowrap">#' + esc(loan.copyId) + '</td>' +
          '<td class="wrap-anywhere">《' + esc(loan.bookTitle) + '》</td>' +
          '<td class="nowrap">#' + esc(loan.readerId) + ' ' + esc(loan.readerName) + '</td>' +
          '<td class="mono nowrap">' + esc(loan.dueOn) + '</td>' +
          '<td>' + loanStateBadge(loan) + '</td>' +
          '<td class="nowrap"><button type="button" class="btn btn-secondary btn-sm" data-pick-return-loan="' + esc(loan.id) + '" data-pick-return-copy="' + esc(loan.copyId) + '">选中预览</button></td>' +
        '</tr>'
      );
    }).join('');

    var previewBlock = state.returnLookupError
      ? '<div class="preview-box"><div class="callout callout-danger">' + esc(state.returnLookupError) + '</div></div>'
      : (preview.ok
          ? '<div class="preview-box">' +
              '<div class="section-header" style="margin-bottom:8px;">' +
                '<strong>待归还借阅确认预览</strong>' +
                badgeHtml('ok', (isLoanMode ? '按借阅编号 #' + state.returnSelectedLoanId : '按馆藏编号定位 → 借阅 #' + state.returnSelectedLoanId)) +
              '</div>' +
              '<dl class="slip-list">' +
                preview.fields.map(function (f) { return '<dt>' + esc(f.label) + '</dt><dd>' + esc(f.value) + '</dd>'; }).join('') +
              '</dl>' +
              '<div style="margin-top:12px;display:flex;justify-content:flex-end;">' +
                '<button type="button" class="btn btn-primary" id="open-return-preview-btn">打开还书确认预览</button>' +
              '</div>' +
            '</div>'
          : '<div class="preview-box"><div class="callout callout-warn">' + esc(preview.reason) + '</div></div>');

    return (
      modeSwitchHtml +
      '<form class="search-form" id="return-lookup-form" style="margin-bottom:12px;">' +
        '<label for="return-lookup-input" class="field-label" style="margin-right:4px;">' +
          (isLoanMode ? '输入借阅编号：' : '输入馆藏编号：') +
        '</label>' +
        '<input id="return-lookup-input" class="text-input" type="text" value="' + esc(state.returnQueryInput) + '" placeholder="' + (isLoanMode ? '仅按借阅编号定位（如 1002）' : '仅按馆藏编号定位（如 104）') + '">' +
        '<button type="submit" class="btn btn-primary">' + (isLoanMode ? '按借阅编号定位' : '按馆藏编号定位') + '</button>' +
      '</form>' +
      previewBlock +
      '<div style="margin-top:14px;">' +
        '<h4 class="detail-section-title">全馆当前未归还记录（点击可直接填入还书预览）</h4>' +
        '<div class="table-wrap">' +
          '<table class="data-table">' +
            '<thead><tr><th>借阅 #</th><th>馆藏 #</th><th>书名</th><th>借阅读者</th><th>应还日期</th><th>状态</th><th>操作</th></tr></thead>' +
            '<tbody>' + quickRows + '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>'
    );
  }

  function buildRenewDownstreamHtml() {
    if (!state.renewReaderId) {
      return (
        '<div class="callout callout-warn" style="margin-top:12px;">' +
          '<strong>尚未确认读者：</strong>请在上方搜索姓名（支持中文／英文）或读者编号后，明确点击或按 ↑↓ 后回车选择一位读者，再查看可续借记录（输入文字不算选中）。' +
        '</div>'
      );
    }

    var detail = api.getReaderDetail(state.renewReaderId);
    if (!detail) {
      return '<div class="empty-box" style="margin-top:12px;">未找到该读者记录。</div>';
    }
    var active = detail.activeLoans;

    var loansHtml = active.length === 0
      ? '<div class="empty-box" style="margin-top:12px;">该读者当前没有未归还的借阅记录，无需续借。</div>'
      : '<div class="table-wrap" style="margin-top:12px;">' +
          '<table class="data-table">' +
            '<thead><tr><th>借阅 / 馆藏</th><th>书名</th><th>当前应还</th><th>已续借</th><th>续借资格与原因说明</th><th>操作</th></tr></thead>' +
            '<tbody>' +
              active.map(function (loan) {
                var ok = loan.renewal && loan.renewal.eligible;
                var statusBadge = ok
                  ? badgeHtml('ok', '可续借 +30 天')
                  : badgeHtml('warn', '暂不可续借');
                var actionBtn = ok
                  ? '<button type="button" class="btn btn-primary btn-sm" data-preview-renew="' + esc(loan.id) + '">续借确认预览</button>'
                  : '<button type="button" class="btn btn-secondary btn-sm" disabled title="' + esc(loan.renewal ? loan.renewal.reasonText : '') + '">不可续借</button>';
                return (
                  '<tr>' +
                    '<td class="mono nowrap">#' + esc(loan.id) + ' / 册 #' + esc(loan.copyId) + '</td>' +
                    '<td class="wrap-anywhere">《' + esc(loan.bookTitle) + '》</td>' +
                    '<td class="mono nowrap">' + esc(loan.dueOn) + '<div class="cell-sub nowrap">' + esc(loan.dueHintText) + '</div></td>' +
                    '<td class="mono nowrap">' + esc(loan.renewalCount) + ' / 2 次</td>' +
                    '<td class="wrap-anywhere">' + statusBadge + '<div class="cell-sub wrap-anywhere">' + esc(loan.renewal ? loan.renewal.reasonText : '') + '</div></td>' +
                    '<td class="nowrap">' + actionBtn + '</td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>';

    var renewValid = isEligibilityDeterminable(detail.eligibility);
    var renewCalloutCls = eligibilityCalloutClass(detail.eligibility, 'callout-danger');
    var renewReasonPrefix = renewValid ? '' : '暂无法判定（日期或账务待核对）：';
    return (
      '<div class="callout ' + renewCalloutCls + '" style="margin-top:12px;">' +
        '<strong>当前资格提示：</strong>' + esc(renewReasonPrefix + (detail.eligibility ? detail.eligibility.reasonText : '暂无法判定')) +
      '</div>' +
      loansHtml
    );
  }

  function updateRenewDownstreamDom() {
    var slot = document.getElementById('renew-downstream-slot');
    if (slot) {
      slot.innerHTML = buildRenewDownstreamHtml();
    }
  }

  function renderRenewTab() {
    return (
      '<div class="field-group" id="renew-reader-picker-mount"></div>' +
      '<div id="renew-downstream-slot">' + buildRenewDownstreamHtml() + '</div>'
    );
  }

  // ==================== 页面 4：费用 ====================
  function buildFeesDownstreamHtml() {
    if (!state.feeReaderId) {
      return (
        '<div class="panel-card" style="margin-top:14px;">' +
          '<div class="callout callout-warn">' +
            '<strong>尚未确认读者：</strong>请在上方搜索姓名（支持中文／英文）或读者编号后，明确点击或按 ↑↓ 后回车选择一位读者，再核对账目与缴费确认预览（输入文字不算选中）。' +
          '</div>' +
        '</div>'
      );
    }

    var fees = api.getReaderFees(state.feeReaderId);
    if (!fees) {
      return '<div class="panel-card" style="margin-top:14px;"><div class="empty-box">未找到读者费用记录。</div></div>';
    }

    var settleBarHtml = fees.totalUnpaidCents > 0
      ? '<div class="callout callout-warn" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;">' +
          '<div><strong>当前未结清费用：' + esc(api.formatYuan(fees.totalUnpaidCents)) + '</strong> · 归还与缴费互为独立操作；点击右侧打开人工收款确认预览。</div>' +
          '<button type="button" class="btn btn-primary" id="open-settle-preview-btn">登记全额缴费确认预览</button>' +
        '</div>'
      : '<div class="callout ' + (fees.eligibility.overdueCount > 0 ? 'callout-danger' : 'callout-ok') + '" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;">' +
          '<div><strong>当前无未结清逾期费用（¥0.00）</strong> · ' +
            (fees.eligibility.overdueCount > 0
              ? '但该读者仍有 ' + esc(fees.eligibility.overdueCount) + ' 册逾期图书未归还，暂不能恢复借阅。'
              : '无需创建 0 元缴费记录。') +
          '</div>' +
          '<button type="button" class="btn btn-secondary" disabled title="当前无未结清逾期费用，无需缴费">无需缴费</button>' +
        '</div>';

    var fineItemsHtml = fees.items.length === 0
      ? '<div class="empty-box">该读者暂无计费或关联逾期借阅明细。</div>'
      : '<div class="table-wrap">' +
          '<table class="data-table">' +
            '<thead><tr><th>借阅 #</th><th>书名 ／ 馆藏 #</th><th>应还 ／ 归还</th><th>计费说明</th><th>逾期天数</th><th>应收</th><th>已缴</th><th>未结清</th></tr></thead>' +
            '<tbody>' +
              fees.items.map(function (item) {
                return (
                  '<tr>' +
                    '<td class="mono">#' + esc(item.loanId) + '</td>' +
                    '<td>《' + esc(item.bookTitle) + '》<div class="cell-sub mono">馆藏 #' + esc(item.copyId) + '</div></td>' +
                    '<td class="mono">' + esc(item.dueOn) + '<div class="cell-sub">' + (item.returnedOn ? '还于 ' + esc(item.returnedOn) : '未归还') + '</div></td>' +
                    '<td>' + (!item.fineApplicable ? badgeHtml('neutral', item.feeNote) : esc(item.feeNote)) + '</td>' +
                    '<td class="mono">' + esc(item.overdueDays) + ' 天</td>' +
                    '<td class="mono">' + esc(api.formatYuan(item.accruedCents)) + '</td>' +
                    '<td class="mono">' + esc(api.formatYuan(item.paidCents)) + '</td>' +
                    '<td class="mono" style="font-weight:700;color:' + (item.unpaidCents > 0 ? 'var(--danger-text)' : 'var(--ok-text)') + ';">' + esc(api.formatYuan(item.unpaidCents)) + '</td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>';

    var paymentsHtml = fees.payments.length === 0
      ? '<div class="empty-box">该读者暂无已登记的缴费历史记录。</div>'
      : '<div class="table-wrap">' +
          '<table class="data-table">' +
            '<thead><tr><th>缴费编号</th><th>缴费日期</th><th>实收总额</th><th>分摊到借阅记录明细（只读）</th></tr></thead>' +
            '<tbody>' +
              fees.payments.map(function (p) {
                var allocs = p.allocations.map(function (a) {
                  return '借阅 #' + a.loanId + '（' + api.formatYuan(a.amountCents) + '）';
                }).join('、');
                return (
                  '<tr>' +
                    '<td class="mono">#' + esc(p.id) + '</td>' +
                    '<td class="mono">' + esc(p.paidOn) + '</td>' +
                    '<td class="mono" style="font-weight:700;">' + esc(api.formatYuan(p.totalCents)) + '</td>' +
                    '<td class="mono">' + esc(allocs) + '</td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>';

    return (
      '<div class="panel-card" style="margin-top:14px;">' +
        '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
          eligibilityBadge(fees.eligibility) +
          '<span class="section-meta">' + esc(fees.contact.phoneText) + ' · ' + esc(fees.contact.emailText) + (fees.contact.hasLegacy ? ' · ' + esc(fees.contact.legacyText) : '') + '</span>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-select-reader="' + esc(fees.readerId) + '">在详情面板查看资料</button>' +
        '</div>' +
      '</div>' +
      '<div class="kpi-grid cols-3" style="margin-top:14px;">' +
        '<div class="kpi-box"><div class="kpi-label">累计应收费用</div><div class="kpi-value">' + esc(api.formatYuan(fees.totalAccruedCents)) + '</div></div>' +
        '<div class="kpi-box"><div class="kpi-label">累计已缴金额</div><div class="kpi-value is-ok">' + esc(api.formatYuan(fees.totalPaidCents)) + '</div></div>' +
        '<div class="kpi-box is-highlight"><div class="kpi-label">当前未结清总额</div><div class="kpi-value ' + (fees.totalUnpaidCents > 0 ? 'is-danger' : 'is-ok') + '">' + esc(api.formatYuan(fees.totalUnpaidCents)) + '</div></div>' +
      '</div>' +
      '<div class="panel-card">' +
        settleBarHtml +
        '<h4 class="detail-section-title">逐笔借阅费用明细</h4>' +
        fineItemsHtml +
        '<h4 class="detail-section-title" style="margin-top:16px;">不可修改的缴费历史</h4>' +
        paymentsHtml +
      '</div>'
    );
  }

  function updateFeesDownstreamDom() {
    var slot = document.getElementById('fees-downstream-slot');
    if (slot) {
      slot.innerHTML = buildFeesDownstreamHtml();
    }
  }

  function renderFeesPage() {
    var meta = api.getMeta();
    dom.contentPane.innerHTML =
      '<div class="panel-card">' +
        '<div class="section-header">' +
          '<h3 class="section-title">搜索并核对读者的逾期账目</h3>' +
          '<span class="section-meta">统计日期：' + esc(meta.asOf) + ' · 仅按整数分记账</span>' +
        '</div>' +
        '<div class="field-group" id="fee-reader-picker-mount"></div>' +
      '</div>' +
      '<div id="fees-downstream-slot">' + buildFeesDownstreamHtml() + '</div>';

    if (global.LibraryReaderPicker) {
      var feeMount = document.getElementById('fee-reader-picker-mount');
      if (feeMount) {
        activeReaderPicker = global.LibraryReaderPicker.create({
          mountEl: feeMount,
          dataAccess: api,
          mode: 'fee',
          inputId: 'fee-reader-search-input',
          listId: 'fee-reader-picker-listbox',
          labelText: '搜索读者（支持中文／英文姓名或读者编号，以及先还后缴／先缴后还／同名区分）',
          emptySelectText: '请输入读者姓名或编号搜索，点击或按 ↑↓ 后回车选中读者查看费用明细。',
          initialReaderId: state.feeReaderId,
          initialQuery: state.feeReaderQuery,
          onQueryChange: function (text) {
            state.feeReaderQuery = text;
          },
          onSelectionChange: function (nextReaderId) {
            if (state.feeReaderId === nextReaderId) {
              return;
            }
            state.feeReaderId = nextReaderId;
            updateFeesDownstreamDom();
          }
        });
      }
    }
  }

  // ==================== 页面 5：统计 ====================
  function renderStatisticsPage() {
    var topSwitch = [
      { id: 'overview', label: '在借与逾期总览' },
      { id: 'ranking', label: '书籍借阅排行榜' }
    ].map(function (s) {
      return '<button type="button" class="subtab-btn ' + (state.statsSection === s.id ? 'is-active' : '') + '" data-stats-section="' + esc(s.id) + '">' + esc(s.label) + '</button>';
    }).join('');

    var body = state.statsSection === 'overview' ? renderOverviewSection() : renderRankingSection();

    dom.contentPane.innerHTML =
      '<div class="panel-card">' +
        '<div class="section-header" style="margin-bottom:8px;">' +
          '<div class="subtab-bar" style="border-bottom:none;margin-bottom:0;padding-bottom:0;">' + topSwitch + '</div>' +
          '<button type="button" class="chip-btn ' + (state.simulateEmptyStats ? 'is-active' : '') + '" id="toggle-empty-stats-btn">' +
            (state.simulateEmptyStats ? '退出空名单预览' : '预览空名单态') +
          '</button>' +
        '</div>' +
        body +
      '</div>';
  }

  function renderOverviewSection() {
    var ov = api.getOverview(state.overviewTab);
    var summary = state.simulateEmptyStats
      ? { activeLoanCount: 0, activeReaderCount: 0, overdueLoanCount: 0, overdueReaderCount: 0 }
      : ov.summary;

    var tabBtns = [
      { id: 'allActive', label: '全部未归还' },
      { id: 'overdue', label: '当前逾期' },
      { id: 'contacts', label: '逾期联系名单' },
      { id: 'unpaid', label: '欠费未结清名单' }
    ].map(function (t) {
      return '<button type="button" class="chip-btn ' + (state.overviewTab === t.id ? 'is-active' : '') + '" data-overview-tab="' + esc(t.id) + '">' + esc(t.label) + '</button>';
    }).join('');

    var tableHtml = '';
    if (state.overviewTab === 'allActive' || state.overviewTab === 'overdue') {
      var list = state.simulateEmptyStats ? [] : (state.overviewTab === 'overdue' ? ov.overdueLoans : ov.allActiveLoans);
      tableHtml = list.length === 0
        ? '<div class="empty-box">' + (state.overviewTab === 'overdue' ? '当前全库没有逾期未还借阅记录。' : '当前全库没有未归还借阅记录。') + '</div>'
        : '<div class="table-wrap"><table class="data-table">' +
            '<thead><tr><th>借阅 #</th><th>应还日期</th><th>状态</th><th>书名与馆藏</th><th>借阅读者</th><th>操作</th></tr></thead>' +
            '<tbody>' +
              list.map(function (loan) {
                return (
                  '<tr>' +
                    '<td class="mono">#' + esc(loan.id) + '</td>' +
                    '<td class="mono">' + esc(loan.dueOn) + '</td>' +
                    '<td>' + loanStateBadge(loan) + '</td>' +
                    '<td><button type="button" class="cell-title-btn" data-select-book="' + esc(loan.bookId) + '">《' + esc(loan.bookTitle) + '》</button><div class="cell-sub mono">馆藏 #' + esc(loan.copyId) + '</div></td>' +
                    '<td><button type="button" class="cell-title-btn" data-select-reader="' + esc(loan.readerId) + '">#' + esc(loan.readerId) + ' ' + esc(loan.readerName) + '</button></td>' +
                    '<td><button type="button" class="btn btn-secondary btn-sm" data-jump-return-loan="' + esc(loan.id) + '" data-jump-return-copy="' + esc(loan.copyId) + '">还书预览</button></td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table></div>';
    } else if (state.overviewTab === 'contacts') {
      var contacts = state.simulateEmptyStats ? [] : ov.overdueContacts;
      tableHtml = contacts.length === 0
        ? '<div class="empty-box">当前全库没有逾期未还读者，无需整理逾期联系名单。</div>'
        : '<div class="callout" style="margin-bottom:10px;">只读联系名单（按最早逾期应还日期升序、读者编号去重），仅辅助工作人员自行联系，不自动发送消息。</div>' +
          '<div class="table-wrap"><table class="data-table">' +
            '<thead><tr><th>读者 #</th><th>姓名</th><th>优先手机号 ／ 邮箱 ／ 旧资料</th><th>逾期册数</th><th>最早应还日</th><th>截至今日未结清</th><th>快捷查看</th></tr></thead>' +
            '<tbody>' +
              contacts.map(function (c) {
                var phoneCell = c.contact.hasPhone ? '<span class="mono">' + esc(c.contact.phoneText) + '</span>' : badgeHtml('warn', c.contact.phoneText);
                return (
                  '<tr>' +
                    '<td class="mono">#' + esc(c.readerId) + '</td>' +
                    '<td><button type="button" class="cell-title-btn" data-select-reader="' + esc(c.readerId) + '">' + esc(c.readerName) + '</button></td>' +
                    '<td><div>' + phoneCell + '</div><div class="cell-sub">' + esc(c.contact.emailText) + '</div>' + (c.contact.hasLegacy ? '<div class="cell-sub">' + esc(c.contact.legacyText) + '</div>' : '') + '</td>' +
                    '<td class="mono">' + esc(c.overdueCount) + ' 册</td>' +
                    '<td class="mono">' + esc(c.earliestDueOn) + '</td>' +
                    '<td class="mono">' + esc(api.formatYuan(c.unpaidCents)) + '</td>' +
                    '<td><button type="button" class="btn btn-ghost btn-sm" data-jump-fees="' + esc(c.readerId) + '">费用明细</button></td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table></div>';
    } else {
      var unpaid = state.simulateEmptyStats ? [] : ov.unpaidFines;
      tableHtml = unpaid.length === 0
        ? '<div class="empty-box">当前没有欠费未结清的读者。</div>'
        : '<div class="callout" style="margin-bottom:10px;">按未结清金额降序展示（含已归还全部书籍但仍欠费的读者，如 #103 苏晚晴）。</div>' +
          '<div class="table-wrap"><table class="data-table">' +
            '<thead><tr><th>读者 #</th><th>姓名</th><th>联系方式</th><th>当前未还逾期</th><th>未结清总额</th><th>操作</th></tr></thead>' +
            '<tbody>' +
              unpaid.map(function (u) {
                var overdueTag = u.overdueCount > 0 ? badgeHtml('danger', u.overdueCount + ' 册未还') : badgeHtml('neutral', '已全部归还（仍欠费）');
                return (
                  '<tr>' +
                    '<td class="mono">#' + esc(u.readerId) + '</td>' +
                    '<td><button type="button" class="cell-title-btn" data-select-reader="' + esc(u.readerId) + '">' + esc(u.readerName) + '</button></td>' +
                    '<td><div class="mono">' + esc(u.contact.phoneText) + '</div><div class="cell-sub">' + esc(u.contact.emailText) + '</div></td>' +
                    '<td>' + overdueTag + '</td>' +
                    '<td class="mono" style="font-weight:700;color:var(--danger-text);">' + esc(api.formatYuan(u.unpaidCents)) + '</td>' +
                    '<td><button type="button" class="btn btn-primary btn-sm" data-jump-fees="' + esc(u.readerId) + '">去缴费预览</button></td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table></div>';
    }

    return (
      '<div class="kpi-grid">' +
        '<div class="kpi-box"><div class="kpi-label">全库在借总册数</div><div class="kpi-value">' + esc(summary.activeLoanCount) + ' 册</div></div>' +
        '<div class="kpi-box"><div class="kpi-label">涉及在借读者</div><div class="kpi-value">' + esc(summary.activeReaderCount) + ' 位</div></div>' +
        '<div class="kpi-box"><div class="kpi-label">当前逾期册数</div><div class="kpi-value ' + (summary.overdueLoanCount > 0 ? 'is-danger' : '') + '">' + esc(summary.overdueLoanCount) + ' 册</div></div>' +
        '<div class="kpi-box"><div class="kpi-label">逾期涉及读者</div><div class="kpi-value ' + (summary.overdueReaderCount > 0 ? 'is-danger' : '') + '">' + esc(summary.overdueReaderCount) + ' 位</div></div>' +
      '</div>' +
      '<div class="chip-group" style="margin-bottom:12px;">' + tabBtns + '</div>' +
      tableHtml
    );
  }

  function renderRankingSection() {
    var rk = api.getRanking({
      scope: state.rankingScope,
      topOnly: state.rankingTopOnly
    });
    var rows = state.simulateEmptyStats ? [] : rk.items;
    var rangeText = rk.rangeStart ? (rk.rangeStart + ' 至 ' + rk.rangeEnd) : ('截至 ' + rk.rangeEnd + ' 累计');

    var tableHtml = rows.length === 0
      ? '<div class="empty-box">选定统计范围内暂无成功借阅记录（零借阅书籍不进入排行榜）。</div>'
      : '<div class="table-wrap"><table class="data-table">' +
          '<thead><tr><th style="width:62px;">名次</th><th style="width:68px;">编号</th><th>书名与作者</th><th style="width:94px;">成功借阅次数</th><th style="width:152px;">当前馆藏状态</th></tr></thead>' +
          '<tbody>' +
            rows.map(function (item) {
              return (
                '<tr class="is-clickable">' +
                  '<td class="mono"><strong>#' + esc(item.rank) + '</strong></td>' +
                  '<td class="mono">#' + esc(item.bookId) + '</td>' +
                  '<td><button type="button" class="cell-title-btn" data-select-book="' + esc(item.bookId) + '">《' + esc(item.title) + '》</button><div class="cell-sub">' + esc(item.author) + (item.categoryLabel ? ' · ' + esc(item.categoryLabel) : '') + '</div></td>' +
                  '<td class="mono"><strong>' + esc(item.borrowCount) + ' 次</strong></td>' +
                  '<td>' + badgeHtml(item.stockBadge.tone, item.stockBadge.text) + '<div class="cell-sub mono">共 ' + esc(item.availability.total) + ' 册</div></td>' +
                '</tr>'
              );
            }).join('') +
          '</tbody>' +
        '</table></div>';

    return (
      '<div class="toolbar-row">' +
        '<div class="chip-group">' +
          '<button type="button" class="chip-btn ' + (state.rankingScope === 'AllTime' ? 'is-active' : '') + '" data-rank-scope="AllTime">累计榜</button>' +
          '<button type="button" class="chip-btn ' + (state.rankingScope === 'Last30Days' ? 'is-active' : '') + '" data-rank-scope="Last30Days">最近 30 天榜</button>' +
        '</div>' +
        '<div class="chip-group">' +
          '<button type="button" class="chip-btn ' + (state.rankingTopOnly ? 'is-active' : '') + '" data-rank-limit="top10">仅前 10 项</button>' +
          '<button type="button" class="chip-btn ' + (!state.rankingTopOnly ? 'is-active' : '') + '" data-rank-limit="all">全部结果</button>' +
        '</div>' +
      '</div>' +
      '<div class="callout" style="margin-bottom:12px;">' +
        '<strong>' + esc(rk.scopeLabel) + '</strong>（统计区间：' + esc(rangeText) + '）· ' +
        '入榜书籍 ' + esc(state.simulateEmptyStats ? 0 : rk.matchedBookCount) + ' 种，累计借阅 ' + esc(state.simulateEmptyStats ? 0 : rk.totalBorrowCount) + ' 次（续借不另加次数，归还不减次数，零借阅书不入榜）。' +
      '</div>' +
      tableHtml
    );
  }

  // ==================== 统一确认预览弹窗 ====================
  function clearModalQr() {
    if (dom.modalDialog) dom.modalDialog.classList.remove('has-qr');
    if (dom.modalPreviewGrid) dom.modalPreviewGrid.classList.remove('has-qr');
    if (dom.modalQrSlot) {
      dom.modalQrSlot.innerHTML = '';
      dom.modalQrSlot.hidden = true;
    }
  }

  function openPreviewModal(preview) {
    if (!workspaceActive || !preview) return;
    demoPreview = !IS_REAL_MODE && preview.ok ? preview : null;
    dom.modalSubmitBtn.disabled = !demoPreview;
    dom.modalSubmitBtn.setAttribute('aria-disabled', String(!demoPreview));
    dom.modalSubmitBtn.classList.toggle('is-pending', !demoPreview);
    dom.modalSubmitBtn.title = demoPreview ? '仅修改浏览器演示沙盒' : '当前操作不可用';
    clearModalQr();

    if (!preview.ok) {
      dom.modalTitle.textContent = '无法预览该操作';
      dom.modalSlipList.innerHTML = '<dt>原因说明</dt><dd>' + esc(preview.reason) + '</dd>';
      dom.modalNote.textContent = '请先调整符合规则的对象，再重新预览并确认演示操作。';
      dom.modalSubmitBtn.textContent = '确认办理（不可用）';
    } else {
      dom.modalTitle.textContent = preview.title;
      dom.modalSlipList.innerHTML = preview.fields.map(function (f) {
        return '<dt>' + esc(f.label) + '</dt><dd>' + esc(f.value) + '</dd>';
      }).join('');
      dom.modalNote.textContent = preview.note + '（不写入本机正式文件，不支持真实付款。）';
      dom.modalSubmitBtn.textContent = preview.submitLabel;

      if (preview.actionType === 'settle' && preview.showDemoQr && dom.modalQrSlot) {
        if (dom.modalDialog) dom.modalDialog.classList.add('has-qr');
        if (dom.modalPreviewGrid) dom.modalPreviewGrid.classList.add('has-qr');
        dom.modalQrSlot.innerHTML =
          '<div class="modal-qr-meta">' + esc(preview.readerIdentityText) + '</div>' +
          '<div class="modal-qr-meta mono" style="font-size:15px;color:var(--danger-text);">实收 ' + esc(preview.paymentAmountText) + '</div>' +
          '<img class="modal-qr-img" src="' + esc(preview.demoQrAsset) + '" alt="' + esc(preview.demoQrAlt) + '">' +
          '<p class="modal-qr-caption">' + esc(preview.demoQrCaption) + '</p>';
        dom.modalQrSlot.hidden = false;
      }
    }

    lastFocusedBeforeModal = document.activeElement;
    if (dom.appShell) {
      dom.appShell.setAttribute('aria-hidden', 'true');
      if ('inert' in dom.appShell) {
        dom.appShell.inert = true;
      }
    }
    dom.modalBackdrop.hidden = false;
    dom.modalCancelBtn.focus();
  }

  function closePreviewModal() {
    demoPreview = null;
    if (dom.modalBackdrop.hidden) return;
    dom.modalBackdrop.hidden = true;
    clearModalQr();
    if (dom.appShell) {
      dom.appShell.removeAttribute('aria-hidden');
      if ('inert' in dom.appShell) {
        dom.appShell.inert = false;
      }
    }
    if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === 'function') {
      lastFocusedBeforeModal.focus();
    }
    lastFocusedBeforeModal = null;
  }

  // ==================== 真实模式写入弹窗（新增书籍／增加馆藏） ====================
  function destroyWriteBookPicker() {
    if (activeWriteBookPicker && typeof activeWriteBookPicker.destroy === 'function') {
      activeWriteBookPicker.destroy();
    }
    activeWriteBookPicker = null;
  }

  function getRealCategoryDisplayName(catId) {
    if (catId === 1) {
      return '暂不指定（在全部中显示）';
    }
    if (realState.categoriesData && realState.categoriesData.categories) {
      var hit = realState.categoriesData.categories.find(function (c) { return c.id === catId; });
      if (hit) return hit.name;
    }
    return '分类 #' + catId;
  }

  function buildCategorySelectOptionsHtml(selectedCatId, isFirstLibraryMode) {
    var html = '<option value="1"' + (selectedCatId === 1 ? ' selected' : '') + '>暂不指定（在全部中显示）</option>';
    if (!isFirstLibraryMode && realState.categoriesData && realState.categoriesData.categories) {
      realState.categoriesData.categories.forEach(function (c) {
        html += '<option value="' + esc(c.id) + '"' + (selectedCatId === c.id ? ' selected' : '') + '>' + esc(c.name) + '</option>';
      });
    }
    return html;
  }

  function captureAddBookFormValues() {
    var b = writeModal.addBook;
    var tEl = document.getElementById('write-book-title');
    var aEl = document.getElementById('write-book-author');
    var iEl = document.getElementById('write-book-isbn');
    var cEl = document.getElementById('write-book-category');
    var fEl = document.getElementById('write-create-if-missing');
    if (tEl) b.title = tEl.value;
    if (aEl) b.author = aEl.value;
    if (iEl) b.isbn = iEl.value;
    if (cEl) b.categoryId = parseInt(cEl.value, 10) || 1;
    if (fEl) b.confirmFirstLibrary = Boolean(fEl.checked);
  }

  function captureAddCopyFormValues() {
    var c = writeModal.addCopy;
    var dEl = document.getElementById('write-copy-received-on');
    var lEl = document.getElementById('write-copy-location');
    if (dEl) c.receivedOn = dEl.value;
    if (lEl) c.location = lEl.value;
  }

  function showWriteBackdrop() {
    if (!dom.writeModalBackdrop) return;
    if (dom.writeModalBackdrop.hidden) {
      lastFocusedBeforeWriteModal = document.activeElement;
      if (dom.appShell) {
        dom.appShell.setAttribute('aria-hidden', 'true');
        if ('inert' in dom.appShell) {
          dom.appShell.inert = true;
        }
      }
      dom.writeModalBackdrop.hidden = false;
    }
  }

  function hideWriteBackdrop() {
    if (dom.writeModalBackdrop) {
      dom.writeModalBackdrop.hidden = true;
    }
    if (dom.appShell) {
      dom.appShell.removeAttribute('aria-hidden');
      if ('inert' in dom.appShell) {
        dom.appShell.inert = false;
      }
    }
    if (lastFocusedBeforeWriteModal && typeof lastFocusedBeforeWriteModal.focus === 'function') {
      lastFocusedBeforeWriteModal.focus();
    }
    lastFocusedBeforeWriteModal = null;
  }

  function closeWriteModal(force) {
    if (!writeModal.open) return;
    if (!force && writeModal.step === 'submitting') return;
    destroyWriteBookPicker();
    writeModal.requestSeq += 1;
    writeModal.open = false;
    hideWriteBackdrop();
  }

  function ensureWriteModalExclusive(activeOwner) {
    if (activeOwner !== 'app' && writeModal.open) {
      closeWriteModal(true);
    }
    if (activeOwner !== 'readers' && readersModule && typeof readersModule.isModalOpen === 'function' && readersModule.isModalOpen()) {
      readersModule.closeModal(true);
    }
    if (activeOwner !== 'circulation' && circulationModule && typeof circulationModule.isModalOpen === 'function' && circulationModule.isModalOpen()) {
      circulationModule.closeModal(true);
    }
    if (activeOwner !== 'fees' && feesModule && typeof feesModule.isModalOpen === 'function' && feesModule.isModalOpen()) {
      feesModule.closeModal(true);
    }
    if (activeOwner !== 'management' && managementModule && typeof managementModule.isModalOpen === 'function' && managementModule.isModalOpen()) {
      managementModule.closeModal(true);
    }
    if (activeOwner !== 'backup' && backupModule && typeof backupModule.isModalOpen === 'function' && backupModule.isModalOpen()) {
      backupModule.closeModal(true);
    }
  }

  function findBookForCoverEdit(bookId) {
    if (!IS_REAL_MODE) {
      return api ? api.getBookDetail(bookId) : null;
    }
    if (realState.detailData && realState.detailData.id === bookId) {
      return realState.detailData;
    }
    if (realState.booksData && realState.booksData.items) {
      return realState.booksData.items.find(function (b) { return b.id === bookId; }) || null;
    }
    return null;
  }

  function openEditCoverModal(book) {
    if (!book) return;
    if (!IS_REAL_MODE && demoView && typeof demoView.closeModal === 'function') {
      demoView.closeModal();
    }
    ensureWriteModalExclusive('app');
    destroyWriteBookPicker();
    writeModal.requestSeq += 1;
    var displayBook = resolveBookWithCover(book, IS_REAL_MODE);
    var cur = displayBook.customCover || null;
    writeModal.open = true;
    writeModal.type = 'editCover';
    writeModal.step = 'form';
    writeModal.editCover = {
      book: displayBook,
      mode: (cur && (cur.mode === 'preset' || cur.mode === 'image')) ? cur.mode : 'auto',
      presetId: (cur && cur.mode === 'preset' && cur.presetId) ? cur.presetId : 'systems',
      imageDataUrl: (cur && cur.mode === 'image' && cur.dataUrl) ? cur.dataUrl : '',
      existingUrl: (cur && cur.mode === 'image' && cur.url) ? cur.url : '',
      imageMetaText: '',
      processing: false,
      topError: ''
    };
    showWriteBackdrop();
    renderWriteModal();
    if (dom.writeModalCloseBtn) dom.writeModalCloseBtn.focus();
  }

  function buildCoverPreviewBook(m) {
    var book = m.book || {};
    var customCover = null;
    if (m.mode === 'preset') {
      customCover = { mode: 'preset', presetId: m.presetId };
    } else if (m.mode === 'image') {
      var src = m.imageDataUrl || m.existingUrl || '';
      if (src) {
        customCover = m.imageDataUrl ? { mode: 'image', dataUrl: src } : { mode: 'image', url: src };
      }
    }
    return {
      id: book.id,
      categoryId: book.categoryId,
      title: book.title,
      author: book.author,
      isbn: book.isbn,
      customCover: customCover
    };
  }

  function renderEditCoverModal() {
    var m = writeModal.editCover;
    var book = m.book || {};
    var busy = writeModal.step === 'submitting' || Boolean(m.processing);
    if (dom.writeModalCloseBtn) {
      dom.writeModalCloseBtn.disabled = writeModal.step === 'submitting';
    }
    dom.writeModalKicker.textContent = IS_REAL_MODE
      ? ('本机真实数据 · 书目 #' + (book.id || '') + ' 封面保存至 covers 目录')
      : ('在线演示 · 书目 #' + (book.id || '') + ' 封面保存至浏览器沙盒');
    dom.writeModalTitle.textContent = '修改《' + (book.title || '书籍') + '》封面图片';

    var presets = (global.LibraryBookCovers && global.LibraryBookCovers.PRESETS) || [];
    var previewHtml = global.LibraryBookCovers
      ? global.LibraryBookCovers.render(buildCoverPreviewBook(m), 'lg')
      : '';
    var modeText = m.mode === 'image'
      ? ('自定义上传图片' + (m.imageMetaText ? ' · ' + m.imageMetaText : ''))
      : (m.mode === 'preset'
          ? ('内置主题 · ' + ((global.LibraryBookCovers && global.LibraryBookCovers.getPreset(m.presetId) && global.LibraryBookCovers.getPreset(m.presetId).name) || m.presetId))
          : '自动生成默认封面（按书名/ISBN 确定性配色）');

    var presetsHtml = presets.map(function (p) {
      var active = m.mode === 'preset' && m.presetId === p.id;
      return (
        '<button type="button" class="cover-preset-btn' + (active ? ' is-active' : '') + '" data-cover-preset="' + esc(p.id) + '"' + (busy ? ' disabled' : '') + '>' +
          '<span class="cover-preset-swatch" style="background:' + esc(p.ink) + ';color:' + esc(p.paper) + ';">' + esc(p.label.slice(0, 1)) + '</span>' +
          '<span class="cover-preset-name">' + esc(p.name) + '</span>' +
        '</button>'
      );
    }).join('');

    dom.writeModalBody.innerHTML =
      (m.topError ? '<div class="callout callout-danger" style="margin-bottom:12px;">' + esc(m.topError) + '</div>' : '') +
      '<div class="cover-editor-grid">' +
        '<div class="cover-preview-stage">' +
          previewHtml +
          '<p class="cover-preview-caption">' + esc(modeText) + '</p>' +
          '<button type="button" class="btn btn-ghost btn-sm" id="cover-reset-auto-btn"' + (busy ? ' disabled' : '') + '>恢复默认自动封面</button>' +
        '</div>' +
        '<div class="cover-editor-controls">' +
          '<div class="cover-section-block">' +
            '<p class="field-label" style="margin:0 0 6px;">1. 上传本地书籍图片</p>' +
            '<div class="cover-upload-box">' +
              '<label class="btn btn-secondary btn-sm cover-upload-label" for="cover-upload-input">' +
                (m.processing ? '正在处理图片...' : '选择本地图片（PNG / JPG / WebP）') +
              '</label>' +
              '<input id="cover-upload-input" class="sr-only" type="file" accept="image/png,image/jpeg,image/webp"' + (busy ? ' disabled' : '') + '>' +
              '<span class="field-hint">系统会自动等比缩放到清晰封面尺寸并做安全格式校验（支持 PNG / JPG / WebP，不支持 SVG）。</span>' +
            '</div>' +
          '</div>' +
          '<div class="cover-section-block">' +
            '<p class="field-label" style="margin:0 0 6px;">2. 或挑选内置馆藏主题</p>' +
            '<div class="cover-preset-grid">' + presetsHtml + '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    dom.writeModalFooter.innerHTML =
      '<button type="button" class="btn btn-secondary" id="write-cancel-btn"' + (writeModal.step === 'submitting' ? ' disabled' : '') + '>取消</button>' +
      '<button type="button" class="btn btn-primary" id="cover-save-btn"' + (busy ? ' disabled' : '') + '>' +
        (writeModal.step === 'submitting' ? '正在保存封面...' : '保存封面') +
      '</button>';
  }

  function submitEditCover() {
    var m = writeModal.editCover;
    if (!writeModal.open || writeModal.type !== 'editCover' || !m || !m.book || m.processing) return;
    var bookId = m.book.id;
    m.topError = '';

    if (!IS_REAL_MODE) {
      if (!global.LibraryDemoSandbox) {
        m.topError = '演示沙盒未初始化，无法保存演示封面。';
        renderEditCoverModal();
        return;
      }
      var customCover = { mode: 'auto' };
      if (m.mode === 'preset') {
        customCover = { mode: 'preset', presetId: m.presetId };
      } else if (m.mode === 'image') {
        if (!m.imageDataUrl) {
          closeWriteModal(true);
          return;
        }
        customCover = { mode: 'image', dataUrl: m.imageDataUrl };
      }
      try {
        global.LibraryDemoSandbox.mutate('cover', { bookId: bookId, customCover: customCover });
        closeWriteModal(true);
        render();
        announce('已更新演示书籍 #' + bookId + ' 封面');
      } catch (err) {
        m.topError = (err && err.message) || '保存演示封面失败。';
        renderEditCoverModal();
      }
      return;
    }

    if (!httpApi || typeof httpApi.setBookCover !== 'function') {
      m.topError = 'HTTP 封面保存接口不可用。';
      renderEditCoverModal();
      return;
    }
    if (m.mode === 'image' && !m.imageDataUrl) {
      if (m.existingUrl) {
        closeWriteModal(true);
        return;
      }
      m.topError = '请先选择要上传的本地图片，或改选内置主题/默认封面。';
      renderEditCoverModal();
      return;
    }

    writeModal.step = 'submitting';
    var reqSeq = ++writeModal.requestSeq;
    renderEditCoverModal();

    var payload = m.mode === 'preset'
      ? { mode: 'preset', presetId: m.presetId }
      : (m.mode === 'image' ? { mode: 'image', imageBase64: m.imageDataUrl } : { mode: 'auto' });

    httpApi.setBookCover(bookId, payload).then(
      function (res) {
        if (reqSeq !== writeModal.requestSeq || !writeModal.open || writeModal.type !== 'editCover') return;
        var savedCover = (res && res.cover) || { mode: 'auto' };
        if (savedCover.mode === 'auto') {
          delete realState.coversMap[String(bookId)];
        } else {
          realState.coversMap[String(bookId)] = savedCover;
        }
        if (realState.detailData && realState.detailData.id === bookId) {
          realState.detailData.customCover = savedCover.mode === 'auto' ? null : savedCover;
        }
        closeWriteModal(true);
        render();
        announce('已保存书籍 #' + bookId + ' 封面设置');
      },
      function (err) {
        if (reqSeq !== writeModal.requestSeq || !writeModal.open || writeModal.type !== 'editCover') return;
        writeModal.step = 'form';
        m.topError = (err && err.message) || '保存封面失败，请重试。';
        renderEditCoverModal();
      }
    );
  }

  function openAddBookModal(firstLibraryMode) {
    if (!IS_REAL_MODE || !httpApi) return;
    ensureWriteModalExclusive('app');
    destroyWriteBookPicker();
    writeModal.requestSeq += 1;
    writeModal.open = true;
    writeModal.type = 'addBook';
    writeModal.step = 'form';
    writeModal.addBook = {
      title: '',
      author: '',
      isbn: '',
      categoryId: (state.bookCategoryId >= 2 && !firstLibraryMode) ? state.bookCategoryId : 1,
      isFirstLibraryMode: Boolean(firstLibraryMode),
      confirmFirstLibrary: false,
      fieldErrors: {},
      topError: '',
      result: null,
      refreshWarning: ''
    };
    showWriteBackdrop();
    renderWriteModal();
    var firstInput = document.getElementById('write-book-title');
    if (firstInput) firstInput.focus();
  }

  function openAddCopyModal(preselectedBook) {
    if (!IS_REAL_MODE || !httpApi) return;
    ensureWriteModalExclusive('app');
    destroyWriteBookPicker();
    writeModal.requestSeq += 1;
    writeModal.open = true;
    writeModal.type = 'addCopy';
    writeModal.step = 'form';
    writeModal.addCopy = {
      selectedBook: preselectedBook || null,
      queryText: preselectedBook ? ('#' + preselectedBook.id + ' 《' + preselectedBook.title + '》') : '',
      receivedOn: realState.localDate || '',
      location: '',
      fieldErrors: {},
      topError: '',
      result: null,
      refreshWarning: ''
    };
    showWriteBackdrop();
    renderWriteModal();
    var focusEl = preselectedBook
      ? document.getElementById('write-copy-location')
      : document.getElementById('write-copy-book-search-input');
    if (focusEl) focusEl.focus();
  }

  function mountWriteCopyBookPicker() {
    destroyWriteBookPicker();
    var mountEl = document.getElementById('write-copy-book-picker');
    if (!mountEl || !global.LibraryBookPicker || !httpApi) return;
    var c = writeModal.addCopy;
    activeWriteBookPicker = global.LibraryBookPicker.create({
      mountEl: mountEl,
      inputId: 'write-copy-book-search-input',
      listId: 'write-copy-book-listbox',
      clearBtnId: 'write-copy-book-clear-btn',
      statusId: 'write-copy-book-status',
      labelText: '目标书籍（按书名、作者或正整数书籍编号搜索并选中）',
      placeholder: '输入书名、作者或书籍编号（输入过程会自动清除旧选中）',
      emptySelectText: '请搜索并点击选择要增加实体馆藏的书籍（支持中文输入法组合输入）。',
      initialBookId: c.selectedBook ? c.selectedBook.id : null,
      initialItem: c.selectedBook || null,
      initialQuery: c.queryText || '',
      asyncSearch: function (kw, cb) {
        httpApi.searchBooksForPicker(kw).then(
          function (list) { cb(null, list); },
          function (err) { cb(err, null); }
        );
      },
      onQueryChange: function (q) {
        writeModal.addCopy.queryText = q;
      },
      onSelectionChange: function (bookId, bookItem) {
        writeModal.addCopy.selectedBook = (bookId && bookItem) ? bookItem : null;
        if (writeModal.addCopy.fieldErrors && writeModal.addCopy.fieldErrors.book) {
          delete writeModal.addCopy.fieldErrors.book;
        }
        var inheritedEl = document.getElementById('write-copy-inherited-category');
        if (inheritedEl) {
          var sel = writeModal.addCopy.selectedBook;
          inheritedEl.textContent = sel
            ? (sel.categoryLabel || '暂不指定（仅在全部中显示）')
            : '请先选择目标书籍';
        }
      }
    });
  }

  function renderWriteModal() {
    if (!writeModal.open || !dom.writeModalBody || !dom.writeModalFooter) return;
    destroyWriteBookPicker();

    if (writeModal.type === 'editCover') {
      renderEditCoverModal();
      return;
    }

    var isBook = writeModal.type === 'addBook';
    var step = writeModal.step;
    var busy = step === 'submitting';
    if (dom.writeModalCloseBtn) {
      dom.writeModalCloseBtn.disabled = busy;
    }

    if (isBook) {
      var b = writeModal.addBook;
      dom.writeModalKicker.textContent = b.isFirstLibraryMode
        ? '本机真实数据 · 首次建库并新增'
        : '本机真实数据 · 新增书籍信息';

      if (step === 'form') {
        dom.writeModalTitle.textContent = b.isFirstLibraryMode ? '创建书库并添加第一本书' : '新增书籍信息';
        var errs = b.fieldErrors || {};
        var topErrHtml = b.topError
          ? '<div class="callout callout-danger" style="margin-bottom:12px;">' + esc(b.topError) + '</div>'
          : '';
        var firstLibCheckHtml = b.isFirstLibraryMode
          ? '<label class="write-confirm-check">' +
              '<input type="checkbox" id="write-create-if-missing"' + (b.confirmFirstLibrary ? ' checked' : '') + '>' +
              '<span>我已确认：仅在当前后台已配置的 <code>library.txt</code> 位置创建新书库并保存这第一本书。</span>' +
            '</label>' +
            (errs.createIfMissing ? '<div class="field-error">' + esc(errs.createIfMissing) + '</div>' : '')
          : '';

        dom.writeModalBody.innerHTML =
          topErrHtml +
          '<form class="write-form-stack" id="write-modal-form">' +
            '<div class="field-row">' +
              '<label class="field-label" for="write-book-title">书名（必填）</label>' +
              '<input id="write-book-title" class="text-input' + (errs.title ? ' is-invalid' : '') + '" type="text" value="' + esc(b.title) + '" placeholder="例如：1984 / 深入理解计算机系统">' +
              (errs.title ? '<div class="field-error">' + esc(errs.title) + '</div>' : '') +
            '</div>' +
            '<div class="field-row">' +
              '<label class="field-label" for="write-book-author">作者（必填）</label>' +
              '<input id="write-book-author" class="text-input' + (errs.author ? ' is-invalid' : '') + '" type="text" value="' + esc(b.author) + '" placeholder="例如：George Orwell">' +
              (errs.author ? '<div class="field-error">' + esc(errs.author) + '</div>' : '') +
            '</div>' +
            '<div class="field-row">' +
              '<label class="field-label" for="write-book-isbn">ISBN（必填且全馆唯一）</label>' +
              '<input id="write-book-isbn" class="text-input mono' + (errs.isbn ? ' is-invalid' : '') + '" type="text" value="' + esc(b.isbn) + '" placeholder="例如：978-0-452-28423-4">' +
              '<span class="field-hint">系统会去除首尾普通及全角空格后查重，不限制连字符格式。</span>' +
              (errs.isbn ? '<div class="field-error">' + esc(errs.isbn) + '</div>' : '') +
            '</div>' +
            '<div class="field-row">' +
              '<label class="field-label" for="write-book-category">所属分类（可选）</label>' +
              '<select id="write-book-category" class="select-input' + (errs.categoryId ? ' is-invalid' : '') + '">' +
                buildCategorySelectOptionsHtml(b.categoryId, b.isFirstLibraryMode) +
              '</select>' +
              '<span class="field-hint">新书保存后初始实体馆藏为 0 册（显示“本馆暂未收藏”），可随后点击“增加馆藏”。</span>' +
              (errs.categoryId ? '<div class="field-error">' + esc(errs.categoryId) + '</div>' : '') +
            '</div>' +
            firstLibCheckHtml +
          '</form>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="write-cancel-btn">取消</button>' +
          '<button type="submit" form="write-modal-form" class="btn btn-primary" id="write-next-btn">下一步：核对确认单</button>';
        return;
      }

      if (step === 'confirm' || step === 'submitting') {
        dom.writeModalTitle.textContent = busy ? '正在保存到本机 library.txt...' : '确认新增书籍信息';
        dom.writeModalBody.innerHTML =
          '<dl class="slip-list">' +
            '<dt>书名</dt><dd>' + esc(trimSpaces(b.title)) + '</dd>' +
            '<dt>作者</dt><dd>' + esc(trimSpaces(b.author)) + '</dd>' +
            '<dt>ISBN</dt><dd class="mono">' + esc(trimSpaces(b.isbn)) + '</dd>' +
            '<dt>所属分类</dt><dd>' + esc(getRealCategoryDisplayName(b.categoryId)) + '</dd>' +
            '<dt>初始馆藏</dt><dd>0 册（仅建立书目，不自动创建实体馆藏）</dd>' +
            (b.isFirstLibraryMode ? '<dt>建库操作</dt><dd>在当前后台配置路径新建书库（createIfMissing=1）</dd>' : '') +
          '</dl>' +
          '<div class="modal-notice">书籍编号将由 C++ 后端在原子保存成功后正式分配。确认无误后点击保存。</div>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="write-back-btn"' + (busy ? ' disabled' : '') + '>返回修改</button>' +
          '<button type="button" class="btn btn-primary" id="write-confirm-submit-btn"' + (busy ? ' disabled' : '') + '>' +
            (busy ? '保存中...' : '确认保存') +
          '</button>';
        return;
      }

      if (step === 'ambiguous') {
        dom.writeModalTitle.textContent = '保存结果待核对';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-danger" style="margin-bottom:12px;">' +
            '<strong>' + esc(b.topError || '无法确认本次保存结果，请刷新列表核对。') + '</strong>' +
          '</div>' +
          '<dl class="slip-list">' +
            '<dt>核对书名</dt><dd>' + esc(trimSpaces(b.title)) + '</dd>' +
            '<dt>核对 ISBN</dt><dd class="mono">' + esc(trimSpaces(b.isbn)) + '</dd>' +
          '</dl>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="write-close-done-btn">关闭</button>' +
          '<button type="button" class="btn btn-primary" id="write-reconcile-refresh-btn">刷新书目列表核对</button>';
        return;
      }

      if (step === 'success' && b.result) {
        var sb = b.result.book;
        var warnHtml = b.refreshWarning
          ? '<div class="callout callout-warn" style="margin-top:12px;">' + esc(b.refreshWarning) + '</div>'
          : '';
        dom.writeModalTitle.textContent = '书籍保存成功';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-ok" style="margin-bottom:12px;">' +
            '<strong>已写入本机 library.txt</strong> · 分配真实书籍编号 <span class="mono">#' + esc(b.result.bookId) + '</span>' +
            (b.result.createdLibrary ? '（已完成首次建库）' : '') +
          '</div>' +
          '<dl class="slip-list">' +
            '<dt>书籍编号</dt><dd class="mono">#' + esc(sb.id) + '</dd>' +
            '<dt>书名</dt><dd>《' + esc(sb.title) + '》</dd>' +
            '<dt>作者</dt><dd>' + esc(sb.author) + '</dd>' +
            '<dt>ISBN</dt><dd class="mono">' + esc(sb.isbn) + '</dd>' +
            '<dt>当前状态</dt><dd>' + esc(sb.stockBadge.text) + '（' + esc(sb.summaryText) + '）</dd>' +
          '</dl>' +
          warnHtml;
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="write-close-done-btn">完成并查看书目</button>' +
          '<button type="button" class="btn btn-primary" data-continue-add-copy="' + esc(b.result.bookId) + '">为这本书增加馆藏</button>';
        return;
      }
      return;
    }

    // ---------- 增加馆藏流程 ----------
    var c = writeModal.addCopy;
    dom.writeModalKicker.textContent = '本机真实数据 · 为已有书籍增加一册馆藏';

    if (step === 'form') {
      dom.writeModalTitle.textContent = '增加一册实体馆藏';
      var cErrs = c.fieldErrors || {};
      var cTopErr = c.topError
        ? '<div class="callout callout-danger" style="margin-bottom:12px;">' + esc(c.topError) + '</div>'
        : '';
      var inheritedText = c.selectedBook
        ? (c.selectedBook.categoryLabel || '暂不指定（仅在全部中显示）')
        : '请先选择目标书籍';

      dom.writeModalBody.innerHTML =
        cTopErr +
        '<form class="write-form-stack" id="write-modal-form">' +
          '<div class="field-row">' +
            '<div id="write-copy-book-picker"></div>' +
            (cErrs.book ? '<div class="field-error">' + esc(cErrs.book) + '</div>' : '') +
          '</div>' +
          '<div class="field-row">' +
            '<span class="field-label">所属分类（从目标书籍继承，无需单独选）</span>' +
            '<div class="field-hint" id="write-copy-inherited-category" style="font-weight:600;color:var(--ink);">' + esc(inheritedText) + '</div>' +
          '</div>' +
          '<div class="field-row">' +
            '<label class="field-label" for="write-copy-received-on">入库日期（可选）</label>' +
            '<div class="date-input-row">' +
              '<input id="write-copy-received-on" class="text-input mono' + (cErrs.receivedOn ? ' is-invalid' : '') + '" type="text" value="' + esc(c.receivedOn) + '" placeholder="YYYY-MM-DD（留空表示入库日期未登记）">' +
              '<button type="button" class="btn btn-secondary btn-sm" id="write-clear-copy-date-btn">清空（未登记）</button>' +
            '</div>' +
            '<span class="field-hint">' +
              (realState.localDate ? ('默认带入后台当天 ' + esc(realState.localDate) + '；清空则按“入库日期未登记”保存，后台不会暗中补回当天。') : '填写 YYYY-MM-DD，或留空表示入库日期未登记。') +
            '</span>' +
            (cErrs.receivedOn ? '<div class="field-error">' + esc(cErrs.receivedOn) + '</div>' : '') +
          '</div>' +
          '<div class="field-row">' +
            '<label class="field-label" for="write-copy-location">存放位置（可选）</label>' +
            '<input id="write-copy-location" class="text-input' + (cErrs.location ? ' is-invalid' : '') + '" type="text" value="' + esc(c.location) + '" placeholder="例如：三楼东区-A04架（留空表示存放位置未登记）">' +
            (cErrs.location ? '<div class="field-error">' + esc(cErrs.location) + '</div>' : '') +
          '</div>' +
        '</form>';
      dom.writeModalFooter.innerHTML =
        '<button type="button" class="btn btn-secondary" id="write-cancel-btn">取消</button>' +
        '<button type="submit" form="write-modal-form" class="btn btn-primary" id="write-next-btn">下一步：核对确认单</button>';
      mountWriteCopyBookPicker();
      return;
    }

    if (step === 'confirm' || step === 'submitting') {
      var targetBook = c.selectedBook;
      var dateDisplay = trimSpaces(c.receivedOn) || '入库日期未登记';
      var locDisplay = trimSpaces(c.location) || '存放位置未登记';
      dom.writeModalTitle.textContent = busy ? '正在保存到本机 library.txt...' : '确认增加馆藏副本';
      dom.writeModalBody.innerHTML =
        '<dl class="slip-list">' +
          '<dt>目标书籍</dt><dd>#' + esc(targetBook.id) + ' 《' + esc(targetBook.title) + '》</dd>' +
          '<dt>作者 ／ ISBN</dt><dd>' + esc(targetBook.author) + ' · <span class="mono">' + esc(targetBook.isbn) + '</span></dd>' +
          '<dt>所属分类</dt><dd>' + esc(targetBook.categoryLabel || '暂不指定（仅在全部中显示）') + '</dd>' +
          '<dt>入库日期</dt><dd class="mono">' + esc(dateDisplay) + '</dd>' +
          '<dt>存放位置</dt><dd>' + esc(locDisplay) + '</dd>' +
        '</dl>' +
        '<div class="modal-notice">确认保存后将由 C++ 后端分配独立馆藏编号，并增加该书的可借册数（不影响已有在借记录）。</div>';
      dom.writeModalFooter.innerHTML =
        '<button type="button" class="btn btn-secondary" id="write-back-btn"' + (busy ? ' disabled' : '') + '>返回修改</button>' +
        '<button type="button" class="btn btn-primary" id="write-confirm-submit-btn"' + (busy ? ' disabled' : '') + '>' +
          (busy ? '保存中...' : '确认保存') +
        '</button>';
      return;
    }

    if (step === 'ambiguous') {
      dom.writeModalTitle.textContent = '保存结果待核对';
      dom.writeModalBody.innerHTML =
        '<div class="callout callout-danger" style="margin-bottom:12px;">' +
          '<strong>' + esc(c.topError || '无法确认本次保存结果，请刷新详情核对。') + '</strong>' +
        '</div>' +
        '<dl class="slip-list">' +
          '<dt>目标书籍</dt><dd>#' + esc(c.selectedBook.id) + ' 《' + esc(c.selectedBook.title) + '》</dd>' +
          '<dt>提交日期</dt><dd class="mono">' + esc(trimSpaces(c.receivedOn) || '入库日期未登记') + '</dd>' +
        '</dl>';
      dom.writeModalFooter.innerHTML =
        '<button type="button" class="btn btn-secondary" id="write-close-done-btn">关闭</button>' +
        '<button type="button" class="btn btn-primary" id="write-reconcile-refresh-btn">刷新核对馆藏列表</button>';
      return;
    }

    if (step === 'success' && c.result) {
      var res = c.result;
      var warnCopyHtml = c.refreshWarning
        ? '<div class="callout callout-warn" style="margin-top:12px;">' + esc(c.refreshWarning) + '</div>'
        : '';
      dom.writeModalTitle.textContent = '馆藏入库保存成功';
      dom.writeModalBody.innerHTML =
        '<div class="callout callout-ok" style="margin-bottom:12px;">' +
          '<strong>已写入本机 library.txt</strong> · 分配新馆藏编号 <span class="mono">#' + esc(res.copyId) + '</span>' +
        '</div>' +
        '<dl class="slip-list">' +
          '<dt>所属书籍</dt><dd>#' + esc(res.book.id) + ' 《' + esc(res.book.title) + '》</dd>' +
          '<dt>新馆藏编号</dt><dd class="mono">#' + esc(res.copyId) + '</dd>' +
          '<dt>入库日期</dt><dd class="mono">' + esc(res.copy.receivedOnText) + '</dd>' +
          '<dt>存放位置</dt><dd>' + esc(res.copy.locationText) + '</dd>' +
          '<dt>最新汇总</dt><dd>' + esc(res.book.summaryText) + '</dd>' +
        '</dl>' +
        warnCopyHtml;
      dom.writeModalFooter.innerHTML =
        '<button type="button" class="btn btn-secondary" id="write-close-done-btn">完成并查看详情</button>' +
        '<button type="button" class="btn btn-primary" id="write-add-another-copy-btn">继续为本书再添一册</button>';
    }
  }

  function validateWriteFormAndProceed() {
    if (!writeModal.open || writeModal.step !== 'form') return;

    if (writeModal.type === 'addBook') {
      captureAddBookFormValues();
      var b = writeModal.addBook;
      b.fieldErrors = {};
      b.topError = '';

      if (!trimSpaces(b.title)) {
        b.fieldErrors.title = '书名不能为空（不能只包含空格或全角空格）。';
      }
      if (!trimSpaces(b.author)) {
        b.fieldErrors.author = '作者不能为空（不能只包含空格或全角空格）。';
      }
      if (!trimSpaces(b.isbn)) {
        b.fieldErrors.isbn = 'ISBN 不能为空（不能只包含空格或全角空格）。';
      }
      if (b.categoryId === 0) {
        b.fieldErrors.categoryId = '“全部”（0）仅用于筛选，不能作为书籍归属分类。';
      }
      if (b.isFirstLibraryMode && !b.confirmFirstLibrary) {
        b.fieldErrors.createIfMissing = '请先勾选确认在当前配置位置创建新书库。';
      }

      if (Object.keys(b.fieldErrors).length > 0) {
        renderWriteModal();
        var firstErrId = b.fieldErrors.title ? 'write-book-title'
          : (b.fieldErrors.author ? 'write-book-author'
          : (b.fieldErrors.isbn ? 'write-book-isbn'
          : (b.fieldErrors.categoryId ? 'write-book-category' : 'write-create-if-missing')));
        var errEl = document.getElementById(firstErrId);
        if (errEl) errEl.focus();
        return;
      }

      writeModal.step = 'confirm';
      renderWriteModal();
      var btn = document.getElementById('write-confirm-submit-btn');
      if (btn) btn.focus();
      return;
    }

    captureAddCopyFormValues();
    var c = writeModal.addCopy;
    c.fieldErrors = {};
    c.topError = '';
    if (!c.selectedBook || !(c.selectedBook.id > 0)) {
      c.fieldErrors.book = '请从下拉结果中明确选择一本书籍后再继续。';
      renderWriteModal();
      var pickerInput = document.getElementById('write-copy-book-search-input');
      if (pickerInput) pickerInput.focus();
      return;
    }

    writeModal.step = 'confirm';
    renderWriteModal();
    var submitCopyBtn = document.getElementById('write-confirm-submit-btn');
    if (submitCopyBtn) submitCopyBtn.focus();
  }

  function submitConfirmedWrite() {
    if (!writeModal.open || writeModal.step !== 'confirm' || !httpApi) return;

    writeModal.step = 'submitting';
    var reqSeq = ++writeModal.requestSeq;
    var writeOpts = (typeof global.__LIBRARY_WRITE_TIMEOUT_MS__ === 'number' && global.__LIBRARY_WRITE_TIMEOUT_MS__ > 0)
      ? { timeoutMs: global.__LIBRARY_WRITE_TIMEOUT_MS__ }
      : undefined;
    renderWriteModal();

    if (writeModal.type === 'addBook') {
      var b = writeModal.addBook;
      httpApi.createBook({
        title: b.title,
        author: b.author,
        isbn: b.isbn,
        categoryId: b.categoryId,
        createIfMissing: b.isFirstLibraryMode && b.confirmFirstLibrary
      }, writeOpts).then(
        function (res) {
          if (reqSeq !== writeModal.requestSeq || !writeModal.open || writeModal.type !== 'addBook') return;
          b.result = res;
          b.refreshWarning = '';
          writeModal.step = 'success';

          if (state.bookCategoryId !== 0 && state.bookCategoryId !== res.book.categoryId) {
            state.bookCategoryId = res.book.categoryId === 1 ? 0 : res.book.categoryId;
          }
          state.bookKeyword = '';
          state.detailEntity = { type: 'book', id: res.bookId };
          state.detailOpen = true;
          if (circulationModule) {
            circulationModule.markDirty();
          }
          if (statisticsModule) {
            statisticsModule.markDirty();
          }
          if (historyModule) {
            historyModule.markDirty();
          }
          if (backupModule) {
            backupModule.markDirty();
          }
          renderWriteModal();
          announce('新增书籍成功，书籍编号 ' + res.bookId);

          loadRealBooksData({ clearDetail: false, refreshDetailIfOpen: true }).then(function (r) {
            if (r && !r.ok && !r.superseded && !r.aborted && reqSeq === writeModal.requestSeq && writeModal.open && writeModal.type === 'addBook' && writeModal.step === 'success') {
              b.refreshWarning = '书籍已成功保存到磁盘（编号 #' + res.bookId + '），但后续刷新列表失败：' +
                ((r.error && r.error.message) || '请手动刷新查看') + '。请勿重复提交新增。';
              renderWriteModal();
            }
          });
        },
        function (err) {
          if (reqSeq !== writeModal.requestSeq || !writeModal.open || writeModal.type !== 'addBook') return;
          if (err && err.isAmbiguousOutcome) {
            b.topError = err.message;
            writeModal.step = 'ambiguous';
            renderWriteModal();
            return;
          }
          b.fieldErrors = {};
          b.topError = '';
          var code = err ? err.code : '';
          var msg = (err && err.message) || '保存书籍失败。';
          if (code === 'EmptyTitle' || code === 'InvalidTitle') b.fieldErrors.title = msg;
          else if (code === 'EmptyAuthor' || code === 'InvalidAuthor') b.fieldErrors.author = msg;
          else if (code === 'EmptyIsbn' || code === 'InvalidIsbn' || code === 'DuplicateIsbn') b.fieldErrors.isbn = msg;
          else if (code === 'CategoryNotFound') b.fieldErrors.categoryId = msg;
          else b.topError = (code ? (code + '：') : '') + msg;
          writeModal.step = 'form';
          renderWriteModal();
        }
      );
      return;
    }

    var c = writeModal.addCopy;
    httpApi.createBookCopy(
      c.selectedBook.id,
      {
        receivedOn: c.receivedOn,
        location: c.location
      },
      realState.localDate,
      writeOpts
    ).then(
      function (res) {
        if (reqSeq !== writeModal.requestSeq || !writeModal.open || writeModal.type !== 'addCopy') return;
        c.result = res;
        c.refreshWarning = '';
        writeModal.step = 'success';

        if (state.bookCategoryId !== 0 && state.bookCategoryId !== res.book.categoryId) {
          state.bookCategoryId = 0;
        }
        state.bookKeyword = '';
        state.detailEntity = { type: 'book', id: res.bookId };
        state.detailOpen = true;
        if (circulationModule) {
          circulationModule.markDirty();
        }
        if (statisticsModule) {
          statisticsModule.markDirty();
        }
        if (historyModule) {
          historyModule.markDirty();
        }
        if (backupModule) {
          backupModule.markDirty();
        }
        renderWriteModal();
        announce('新增馆藏成功，馆藏编号 ' + res.copyId);

        loadRealBooksData({ clearDetail: false, refreshDetailIfOpen: true }).then(function (r) {
          if (r && !r.ok && !r.superseded && !r.aborted && reqSeq === writeModal.requestSeq && writeModal.open && writeModal.type === 'addCopy' && writeModal.step === 'success') {
            c.refreshWarning = '馆藏已成功保存到磁盘（编号 #' + res.copyId + '），但后续刷新列表失败：' +
              ((r.error && r.error.message) || '请手动刷新核对') + '。请勿重复提交入库。';
            renderWriteModal();
          }
        });
      },
      function (err) {
        if (reqSeq !== writeModal.requestSeq || !writeModal.open || writeModal.type !== 'addCopy') return;
        if (err && err.isAmbiguousOutcome) {
          c.topError = err.message;
          writeModal.step = 'ambiguous';
          renderWriteModal();
          return;
        }
        c.fieldErrors = {};
        c.topError = '';
        var code = err ? err.code : '';
        var msg = (err && err.message) || '保存馆藏失败。';
        if (code === 'InvalidDate') c.fieldErrors.receivedOn = msg;
        else if (code === 'InvalidLocation') c.fieldErrors.location = msg;
        else if (code === 'BookNotFound') c.fieldErrors.book = msg;
        else c.topError = (code ? (code + '：') : '') + msg;
        writeModal.step = 'form';
        renderWriteModal();
      }
    );
  }

  function getModalFocusables() {
    if (!dom.modalDialog) return [];
    var candidates = dom.modalDialog.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    var list = [];
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      if (el.offsetParent !== null) {
        list.push(el);
      }
    }
    return list;
  }

  var readersModule = (IS_REAL_MODE && global.LibraryReadersView)
    ? global.LibraryReadersView.create({
        dom: dom,
        httpApi: httpApi,
        esc: esc,
        badgeHtml: badgeHtml,
        announce: announce,
        showSharedModal: showWriteBackdrop,
        hideSharedModal: hideWriteBackdrop,
        getInitError: function () { return realState.initError; },
        updateLocalDate: function (localDate) {
          if (localDate) {
            realState.localDate = localDate;
            realState.lastRefreshedAt = formatCurrentTimeHms();
            syncTopBar();
          }
        },
        isDetailOpen: function () { return Boolean(state.detailOpen); },
        isPageActive: function () { return IS_REAL_MODE && state.page === 'readers'; },
        getSelectedReaderId: function () {
          return (state.detailEntity && state.detailEntity.type === 'reader') ? state.detailEntity.id : 0;
        },
        selectReaderEntity: function (readerId) {
          state.detailEntity = { type: 'reader', id: readerId };
          state.detailOpen = true;
        },
        clearSelectedReaderEntity: function () {
          if (state.detailEntity && state.detailEntity.type === 'reader') {
            state.detailEntity = null;
          }
        },
        markCrossPageDirty: function (flags) {
          if (flags && flags.circulation && circulationModule) {
            circulationModule.markDirty();
          }
          if (flags && flags.fees && feesModule) {
            feesModule.markDirty();
          }
          if (flags && flags.statistics && statisticsModule) {
            statisticsModule.markDirty();
          }
          if (historyModule) {
            historyModule.markDirty();
          }
          if (backupModule) {
            backupModule.markDirty();
          }
        },
        onStateChange: function () {
          render();
        }
      })
    : null;

  var circulationModule = (IS_REAL_MODE && global.LibraryCirculationView)
    ? global.LibraryCirculationView.create({
        dom: dom,
        httpApi: httpApi,
        esc: esc,
        badgeHtml: badgeHtml,
        announce: announce,
        showSharedModal: showWriteBackdrop,
        hideSharedModal: hideWriteBackdrop,
        getInitError: function () { return realState.initError; },
        updateLocalDate: function (localDate) {
          if (localDate) {
            realState.localDate = localDate;
            realState.lastRefreshedAt = formatCurrentTimeHms();
            syncTopBar();
          }
        },
        isPageActive: function () { return IS_REAL_MODE && state.page === 'circulation'; },
        markCrossPageDirty: function (flags) {
          if (flags && flags.books) {
            realState.booksDirty = true;
          }
          if (flags && flags.readers && readersModule && typeof readersModule.markDirty === 'function') {
            readersModule.markDirty();
          }
          if (flags && flags.fees && feesModule && typeof feesModule.markDirty === 'function') {
            feesModule.markDirty();
          }
          if (flags && flags.statistics && statisticsModule && typeof statisticsModule.markDirty === 'function') {
            statisticsModule.markDirty();
          }
          if (historyModule && typeof historyModule.markDirty === 'function') {
            historyModule.markDirty();
          }
          if (backupModule && typeof backupModule.markDirty === 'function') {
            backupModule.markDirty();
          }
        },
        onStateChange: function () {
          render();
        }
      })
    : null;

  var feesModule = (IS_REAL_MODE && global.LibraryFeesView)
    ? global.LibraryFeesView.create({
        dom: dom,
        httpApi: httpApi,
        esc: esc,
        badgeHtml: badgeHtml,
        announce: announce,
        showSharedModal: showWriteBackdrop,
        hideSharedModal: hideWriteBackdrop,
        getInitError: function () { return realState.initError; },
        updateLocalDate: function (localDate) {
          if (localDate) {
            realState.localDate = localDate;
            realState.lastRefreshedAt = formatCurrentTimeHms();
            syncTopBar();
          }
        },
        isPageActive: function () { return IS_REAL_MODE && state.page === 'fees'; },
        markCrossPageDirty: function (flags) {
          if (flags && flags.readers && readersModule && typeof readersModule.markDirty === 'function') {
            readersModule.markDirty();
          }
          if (flags && flags.circulation && circulationModule && typeof circulationModule.markDirty === 'function') {
            circulationModule.markDirty();
          }
          if (flags && flags.statistics && statisticsModule && typeof statisticsModule.markDirty === 'function') {
            statisticsModule.markDirty();
          }
          if (historyModule && typeof historyModule.markDirty === 'function') {
            historyModule.markDirty();
          }
          if (backupModule && typeof backupModule.markDirty === 'function') {
            backupModule.markDirty();
          }
        },
        onStateChange: function () {
          render();
        }
      })
    : null;

  var statisticsModule = (IS_REAL_MODE && global.LibraryStatisticsView)
    ? global.LibraryStatisticsView.create({
        dom: dom,
        httpApi: httpApi,
        esc: esc,
        badgeHtml: badgeHtml,
        announce: announce,
        getInitError: function () { return realState.initError; },
        updateLocalDate: function (localDate) {
          if (localDate) {
            realState.localDate = localDate;
            realState.lastRefreshedAt = formatCurrentTimeHms();
            syncTopBar();
          }
        },
        isPageActive: function () { return IS_REAL_MODE && state.page === 'statistics'; },
        onStateChange: function () {
          render();
        }
      })
    : null;

  function performGlobalRestoreReset(res) {
    if (res && res.asOf) {
      realState.localDate = res.asOf;
      realState.lastRefreshedAt = formatCurrentTimeHms();
    }
    if (dom.staleGenerationBanner) {
      dom.staleGenerationBanner.hidden = true;
      if (dom.staleGenerationBanner.style) {
        dom.staleGenerationBanner.style.display = 'none';
      }
    }
    state.bookCategoryId = 0;
    state.bookKeyword = '';
    clearRealBookDetailState();
    realState.booksData = null;
    realState.categoriesData = null;
    realState.booksDirty = true;

    if (readersModule && typeof readersModule.resetForRestore === 'function') readersModule.resetForRestore();
    if (circulationModule && typeof circulationModule.resetForRestore === 'function') circulationModule.resetForRestore();
    if (feesModule && typeof feesModule.resetForRestore === 'function') feesModule.resetForRestore();
    if (statisticsModule && typeof statisticsModule.resetForRestore === 'function') statisticsModule.resetForRestore();
    if (historyModule && typeof historyModule.resetForRestore === 'function') historyModule.resetForRestore();
    if (backupModule && typeof backupModule.resetForRestore === 'function') backupModule.resetForRestore();

    syncTopBar();
    if (state.page === 'books') {
      realState.booksDirty = false;
      return loadRealBooksData({ clearDetail: true }).then(function (r) {
        if (r && !r.ok) {
          return { warning: '恢复成功，但刷新书目失败：' + ((r.error && r.error.message) || '') };
        }
        return { warning: '' };
      });
    }
    render();
    return Promise.resolve({ warning: '' });
  }

  var managementModule = (IS_REAL_MODE && global.LibraryManagementView)
    ? global.LibraryManagementView.create({
        dom: dom,
        httpApi: httpApi,
        esc: esc,
        badgeHtml: badgeHtml,
        announce: announce,
        ensureWriteModalExclusive: ensureWriteModalExclusive,
        getLocalDate: function () { return realState.localDate; },
        getCategories: function () {
          return (realState.categoriesData && realState.categoriesData.categories) ? realState.categoriesData.categories : [];
        },
        onCategoriesSynced: function (catRes) {
          if (catRes) realState.categoriesData = catRes;
        },
        onEntityMutated: function (info) {
          var kind = info && info.kind;
          if (kind === 'categories') {
            if (info.deletedCategoryId && state.bookCategoryId === info.deletedCategoryId) {
              state.bookCategoryId = (info.targetCategoryId && info.targetCategoryId > 1) ? info.targetCategoryId : 0;
            }
          }
          if (kind === 'book' || kind === 'copy' || kind === 'categories') {
            realState.booksDirty = true;
            if (circulationModule) circulationModule.markDirty();
            if (statisticsModule) statisticsModule.markDirty();
            if (historyModule) historyModule.markDirty();
            if (backupModule) backupModule.markDirty();
            if (state.page === 'books') {
              realState.booksDirty = false;
              return loadRealBooksData({ clearDetail: false, refreshDetailIfOpen: true }).then(function (r) {
                if (r && !r.ok && !r.superseded && !r.aborted) {
                  return { warning: '变更已保存，但刷新书目/分类失败：' + ((r.error && r.error.message) || '请手动刷新查看。') };
                }
                return { warning: '' };
              });
            }
          }
          if (kind === 'reader') {
            if (readersModule) readersModule.markDirty();
            if (circulationModule) circulationModule.markDirty();
            if (feesModule) feesModule.markDirty();
            if (statisticsModule) statisticsModule.markDirty();
            if (historyModule) historyModule.markDirty();
            if (backupModule) backupModule.markDirty();
            if (state.page === 'readers' && readersModule) {
              return Promise.resolve(readersModule.loadReaders({ clearDetail: false, refreshDetailIfOpen: true })).then(function (r) {
                if (r && !r.ok && !r.superseded && !r.aborted) {
                  return { warning: '变更已保存，但刷新读者列表失败：' + ((r.error && r.error.message) || '请手动刷新查看。') };
                }
                return { warning: '' };
              });
            }
          }
          return Promise.resolve({ warning: '' });
        }
      })
    : null;

  var historyModule = (IS_REAL_MODE && global.LibraryHistoryView)
    ? global.LibraryHistoryView.create({
        dom: dom,
        httpApi: httpApi,
        esc: esc,
        badgeHtml: badgeHtml,
        announce: announce,
        getInitError: function () { return realState.initError; },
        updateLocalDate: function (localDate) {
          if (localDate) {
            realState.localDate = localDate;
            realState.lastRefreshedAt = formatCurrentTimeHms();
            syncTopBar();
          }
        },
        isPageActive: function () { return IS_REAL_MODE && state.page === 'history'; },
        onStateChange: function () {
          render();
        }
      })
    : null;

  var backupModule = (IS_REAL_MODE && global.LibraryBackupView)
    ? global.LibraryBackupView.create({
        dom: dom,
        httpApi: httpApi,
        esc: esc,
        badgeHtml: badgeHtml,
        announce: announce,
        ensureWriteModalExclusive: ensureWriteModalExclusive,
        getInitError: function () { return realState.initError; },
        updateLocalDate: function (localDate) {
          if (localDate) {
            realState.localDate = localDate;
            realState.lastRefreshedAt = formatCurrentTimeHms();
            syncTopBar();
          }
        },
        isPageActive: function () { return IS_REAL_MODE && state.page === 'backup'; },
        onGlobalRestoreComplete: performGlobalRestoreReset,
        onStateChange: function () {
          render();
        }
      })
    : null;

  if (IS_REAL_MODE && httpApi && typeof httpApi.setStaleGenerationListener === 'function') {
    httpApi.setStaleGenerationListener(function (info) {
      if (dom.staleGenerationText) {
        dom.staleGenerationText.textContent =
          '检测到后台数据代已变更（当前页面旧代 ' + (info && info.expectedGeneration ? info.expectedGeneration : '?') +
          '，服务最新代 ' + (info && info.serverGeneration ? info.serverGeneration : '?') +
          '），已拦截旧页面写入。请手动刷新后再重新核对操作。';
      }
      if (dom.staleGenerationBanner) {
        dom.staleGenerationBanner.hidden = false;
        if (dom.staleGenerationBanner.style) {
          dom.staleGenerationBanner.style.display = 'flex';
        }
      }
      announce('检测到数据代已变化，旧页面写入已拦截，请手动刷新');
    });
  }

  function renderReadersModuleMissingError() {
    dom.contentPane.innerHTML =
      '<div class="panel-card">' +
        '<div class="section-header">' +
          '<h3 class="section-title">本机读者模块初始化失败</h3>' +
          '<button type="button" class="btn btn-primary btn-sm" id="reload-page-btn">重新加载页面</button>' +
        '</div>' +
        '<div class="callout callout-danger">' +
          '<strong>ReadersViewMissing</strong><br>' +
          '前端读者模块（readers-view.js）未能加载成功，无法展示本机真实读者，请检查静态资源或重新加载。' +
        '</div>' +
      '</div>';
  }

  function renderCirculationModuleMissingError() {
    dom.contentPane.innerHTML =
      '<div class="panel-card">' +
        '<div class="section-header">' +
          '<h3 class="section-title">本机借还模块初始化失败</h3>' +
          '<button type="button" class="btn btn-primary btn-sm" id="reload-page-btn">重新加载页面</button>' +
        '</div>' +
        '<div class="callout callout-danger">' +
          '<strong>CirculationViewMissing</strong><br>' +
          '前端借还模块（circulation-view.js）未能加载成功，无法办理真实借还操作，请检查静态资源或重新加载。' +
        '</div>' +
      '</div>';
  }

  function renderFeesModuleMissingError() {
    dom.contentPane.innerHTML =
      '<div class="panel-card">' +
        '<div class="section-header">' +
          '<h3 class="section-title">本机费用模块初始化失败</h3>' +
          '<button type="button" class="btn btn-primary btn-sm" id="reload-page-btn">重新加载页面</button>' +
        '</div>' +
        '<div class="callout callout-danger">' +
          '<strong>FeesViewMissing</strong><br>' +
          '前端费用模块（fees-view.js）未能加载成功，无法办理真实费用查询与缴费登记，请检查静态资源或重新加载。' +
        '</div>' +
      '</div>';
  }

  function renderStatisticsModuleMissingError() {
    dom.contentPane.innerHTML =
      '<div class="panel-card">' +
        '<div class="section-header">' +
          '<h3 class="section-title">本机统计模块初始化失败</h3>' +
          '<button type="button" class="btn btn-primary btn-sm" id="reload-page-btn">重新加载页面</button>' +
        '</div>' +
        '<div class="callout callout-danger">' +
          '<strong>StatisticsViewMissing</strong><br>' +
          '前端统计模块（statistics-view.js）未能加载成功，无法展示本机真实统计，请检查静态资源或重新加载。' +
        '</div>' +
      '</div>';
  }

  function renderRenderMissingModule(title, code, fileName) {
    dom.contentPane.innerHTML =
      '<div class="panel-card">' +
        '<div class="section-header">' +
          '<h3 class="section-title">' + esc(title) + '</h3>' +
          '<button type="button" class="btn btn-primary btn-sm" id="reload-page-btn">重新加载页面</button>' +
        '</div>' +
        '<div class="callout callout-danger">' +
          '<strong>' + esc(code) + '</strong><br>' +
          esc(fileName) + ' 未能加载成功，请检查静态资源或重新加载。' +
        '</div>' +
      '</div>';
  }

  // ==================== 整体渲染与事件委托 ====================
  function render() {
    if (!workspaceActive) return;
    syncTopBar();
    destroyPickers();
    if (circulationModule) {
      circulationModule.destroyPickers();
    }
    if (feesModule) {
      feesModule.destroyPickers();
    }
    if (historyModule && typeof historyModule.destroyPickers === 'function') {
      historyModule.destroyPickers();
    }
    if (IS_REAL_MODE) {
      if (state.page === 'books') {
        renderBooksPage();
      } else if (state.page === 'readers') {
        if (readersModule) {
          readersModule.renderPage();
        } else {
          renderReadersModuleMissingError();
        }
      } else if (state.page === 'circulation') {
        if (circulationModule) {
          circulationModule.renderPage();
        } else {
          renderCirculationModuleMissingError();
        }
      } else if (state.page === 'fees') {
        if (feesModule) {
          feesModule.renderPage();
        } else {
          renderFeesModuleMissingError();
        }
      } else if (state.page === 'statistics') {
        if (statisticsModule) {
          statisticsModule.renderPage();
        } else {
          renderStatisticsModuleMissingError();
        }
      } else if (state.page === 'history') {
        if (historyModule) {
          historyModule.renderPage();
        } else {
          renderRenderMissingModule('本机历史查询模块初始化失败', 'HistoryViewMissing', 'history-view.js');
        }
      } else if (state.page === 'backup') {
        if (backupModule) {
          backupModule.renderPage();
        } else {
          renderRenderMissingModule('本机备份恢复模块初始化失败', 'BackupViewMissing', 'backup-view.js');
        }
      } else {
        renderPendingIntegrationPage(state.page);
      }
      syncDetailPane();
      return;
    }

    if (INIT_ERROR) {
      dom.contentPane.innerHTML =
        '<div class="panel-card">' +
          '<div class="section-header">' +
            '<h3 class="section-title">演示模式初始化失败</h3>' +
            '<button type="button" class="btn btn-primary btn-sm" id="reload-page-btn">重新加载页面</button>' +
          '</div>' +
          '<div class="callout callout-danger">' +
            '<strong>' + esc(INIT_ERROR.code || 'InitError') + '</strong><br>' +
            esc(INIT_ERROR.message || '演示数据依赖未加载成功。') +
          '</div>' +
        '</div>';
      dom.detailPane.hidden = true;
      return;
    }

    if (state.page === 'books') renderBooksPage();
    else if (state.page === 'readers') renderReadersPage();
    else if (state.page === 'circulation') renderCirculationPage();
    else if (state.page === 'fees') renderFeesPage();
    else if (state.page === 'statistics') renderStatisticsPage();
    else if (demoView && (state.page === 'history' || state.page === 'backup')) demoView.renderPage(state.page);
    else renderPendingIntegrationPage(state.page);
    if (demoView && (state.page === 'books' || state.page === 'readers')) dom.contentPane.innerHTML = demoView.toolbar(state.page) + dom.contentPane.innerHTML;
    syncDetailPane();
  }

  function switchPage(pageId) {
    if (!workspaceActive) return;
    var prevPage = state.page;
    state.page = pageId;
    if (IS_REAL_MODE) {
      if (prevPage === 'readers' && pageId !== 'readers' && readersModule) {
        readersModule.cancelPendingRequests();
      }
      if (prevPage === 'circulation' && pageId !== 'circulation' && circulationModule) {
        circulationModule.cancelPendingRequests();
      }
      if (prevPage === 'fees' && pageId !== 'fees' && feesModule) {
        feesModule.cancelPendingRequests();
      }
      if (prevPage === 'statistics' && pageId !== 'statistics' && statisticsModule) {
        statisticsModule.cancelPendingRequests();
      }
      if (prevPage === 'history' && pageId !== 'history' && historyModule) {
        historyModule.cancelPendingRequests();
      }
      if (prevPage === 'backup' && pageId !== 'backup' && backupModule) {
        backupModule.cancelPendingRequests();
      }
      if (prevPage === 'books' && pageId !== 'books') {
        abortControllerSafe(realState.detailAbort);
        realState.detailAbort = null;
        realState.detailSeq += 1;
        realState.detailLoading = false;
      }

      if (pageId === 'books') {
        if (state.detailEntity && state.detailEntity.type !== 'book') {
          state.detailEntity = null;
        }
        state.detailOpen = true;
        render();
        if (realState.booksDirty && !realState.booksLoading) {
          realState.booksDirty = false;
          loadRealBooksData({ clearDetail: false, refreshDetailIfOpen: true });
        } else if (!realState.booksData && !realState.booksLoading) {
          loadRealBooksData({ clearDetail: false });
        }
      } else if (pageId === 'readers') {
        if (state.detailEntity && state.detailEntity.type !== 'reader') {
          state.detailEntity = null;
        }
        state.detailOpen = true;
        render();
        if (readersModule) {
          if (!readersModule.hasData() && !readersModule.isLoading()) {
            readersModule.loadReaders({ clearDetail: false });
          } else if (typeof readersModule.syncIfDirty === 'function') {
            readersModule.syncIfDirty();
          }
        }
      } else if (pageId === 'circulation') {
        state.detailEntity = null;
        state.detailOpen = false;
        render();
        if (circulationModule) {
          circulationModule.syncIfDirty();
        }
      } else if (pageId === 'fees') {
        state.detailEntity = null;
        state.detailOpen = false;
        render();
        if (feesModule) {
          feesModule.loadHealth();
          feesModule.syncIfDirty();
        }
      } else if (pageId === 'statistics') {
        state.detailEntity = null;
        state.detailOpen = false;
        render();
        if (statisticsModule) {
          if (!statisticsModule.hasData() && !statisticsModule.isLoading()) {
            statisticsModule.loadStatistics();
          } else {
            statisticsModule.syncIfDirty();
          }
        }
      } else if (pageId === 'history') {
        state.detailEntity = null;
        state.detailOpen = false;
        render();
        if (historyModule) {
          historyModule.syncIfDirty();
        }
      } else if (pageId === 'backup') {
        state.detailEntity = null;
        state.detailOpen = false;
        render();
        if (backupModule) {
          if (!backupModule.hasData()) {
            backupModule.loadBackups();
          } else {
            backupModule.syncIfDirty();
          }
        }
      } else {
        state.detailEntity = null;
        state.detailOpen = false;
        render();
      }
      announce('已切换到' + (PAGE_META[pageId] ? PAGE_META[pageId].title : ''));
      return;
    }

    if (pageId === 'books') {
      if (!state.detailEntity || state.detailEntity.type !== 'book') {
        state.detailEntity = { type: 'book', id: 1 };
      }
      state.detailOpen = true;
    } else if (pageId === 'readers') {
      if (!state.detailEntity || state.detailEntity.type !== 'reader') {
        state.detailEntity = { type: 'reader', id: state.selectedReaderId || 101 };
      }
      state.detailOpen = true;
    } else {
      // 借还／费用／统计页优先给足宽表展示空间，随时可点击任意行或右上角按钮呼出详情面板
      state.detailOpen = false;
    }
    render();
    announce('已切换到' + (PAGE_META[pageId] ? PAGE_META[pageId].title : ''));
  }

  dom.nav.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-page]');
    if (!btn) return;
    switchPage(btn.getAttribute('data-page'));
  });

  dom.toggleDetailBtn.addEventListener('click', function () {
    if (!workspaceActive) return;
    state.detailOpen = !state.detailOpen;
    if (!IS_REAL_MODE && state.detailOpen && !state.detailEntity) {
      state.detailEntity = { type: 'book', id: 1 };
    }
    render();
  });

  dom.closeDetailBtn.addEventListener('click', function () {
    if (!workspaceActive) return;
    state.detailOpen = false;
    render();
  });

  dom.modalCloseBtn.addEventListener('click', closePreviewModal);
  dom.modalCancelBtn.addEventListener('click', closePreviewModal);
  dom.modalBackdrop.addEventListener('click', function (e) {
    if (e.target === dom.modalBackdrop) {
      closePreviewModal();
    }
  });

  if (dom.writeModalCloseBtn) {
    dom.writeModalCloseBtn.addEventListener('click', function () {
      if (backupModule && backupModule.isModalOpen()) {
        backupModule.closeModal(false);
        return;
      }
      if (managementModule && managementModule.isModalOpen()) {
        managementModule.closeModal(false);
        return;
      }
      if (feesModule && feesModule.isModalOpen()) {
        feesModule.closeModal(false);
        return;
      }
      if (circulationModule && circulationModule.isModalOpen()) {
        circulationModule.closeModal(false);
        return;
      }
      if (readersModule && readersModule.isModalOpen()) {
        readersModule.closeModal(false);
        return;
      }
      closeWriteModal(false);
    });
  }
  if (dom.writeModalBackdrop) {
    dom.writeModalBackdrop.addEventListener('click', function (e) {
      if (e.target === dom.writeModalBackdrop) {
        if (backupModule && backupModule.isModalOpen()) {
          backupModule.closeModal(false);
          return;
        }
        if (managementModule && managementModule.isModalOpen()) {
          managementModule.closeModal(false);
          return;
        }
        if (feesModule && feesModule.isModalOpen()) {
          feesModule.closeModal(false);
          return;
        }
        if (circulationModule && circulationModule.isModalOpen()) {
          circulationModule.closeModal(false);
          return;
        }
        if (readersModule && readersModule.isModalOpen()) {
          readersModule.closeModal(false);
          return;
        }
        closeWriteModal(false);
      }
    });
  }

  document.addEventListener('keydown', function (e) {
    if (!workspaceActive) return;
    if (!IS_REAL_MODE && demoView && demoView.handleKeyDown(e)) return;
    if (!dom.modalBackdrop.hidden && e.key === 'Tab') {
      var focusables = getModalFocusables();
      if (focusables.length === 0) {
        e.preventDefault();
        if (dom.modalDialog) dom.modalDialog.focus();
        return;
      }
      var first = focusables[0];
      var last = focusables[focusables.length - 1];
      var inside = dom.modalDialog && dom.modalDialog.contains(document.activeElement);
      if (e.shiftKey) {
        if (!inside || document.activeElement === first) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (!inside || document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
      return;
    }

    if (e.key === 'Escape') {
      if (backupModule && backupModule.isModalOpen()) {
        backupModule.closeModal(false);
      } else if (managementModule && managementModule.isModalOpen()) {
        managementModule.closeModal(false);
      } else if (feesModule && feesModule.isModalOpen()) {
        feesModule.closeModal(false);
      } else if (circulationModule && circulationModule.isModalOpen()) {
        circulationModule.closeModal(false);
      } else if (readersModule && readersModule.isModalOpen()) {
        readersModule.closeModal(false);
      } else if (writeModal.open) {
        closeWriteModal(false);
      } else if (!dom.modalBackdrop.hidden) {
        closePreviewModal();
      } else if (state.detailOpen) {
        state.detailOpen = false;
        render();
      }
    }
  });

  document.addEventListener('click', function (e) {
    if (!workspaceActive) return;
    var target = e.target;
    if (!IS_REAL_MODE && demoView && demoView.handleClick(target)) return;
    if (!IS_REAL_MODE && target.id === 'modal-submit-btn' && demoPreview) {
      try {
        global.LibraryDemoSandbox.commit(demoPreview);
        closePreviewModal(); render();
        announce(global.LibraryDemoSandbox.getStatus().persisted ? '已保存到浏览器演示存档' : global.LibraryDemoSandbox.getStatus().notice);
      } catch (error) { dom.modalNote.textContent = error.message; dom.modalSubmitBtn.disabled = true; }
      return;
    }

    if (target.id === 'jump-real-readers-btn') {
      switchPage('readers');
      return;
    }

    if (target.id === 'resync-generation-btn' && IS_REAL_MODE && httpApi) {
      target.disabled = true;
      httpApi.getHealth().then(
        function (h) {
          target.disabled = false;
          if (h && h.generation) {
            ensureWriteModalExclusive('none');
            httpApi.resetContextGeneration(h.generation);
            performGlobalRestoreReset({ asOf: h.localDate || realState.localDate });
            announce('已手动刷新到最新数据代 ' + h.generation);
          }
        },
        function () {
          target.disabled = false;
          announce('刷新最新数据代失败，请确认本机服务运行中');
        }
      );
      return;
    }

    if (IS_REAL_MODE && managementModule && managementModule.isModalOpen()) {
      if (managementModule.handleClick(target)) {
        return;
      }
    }

    if (IS_REAL_MODE && backupModule && (backupModule.isModalOpen() || state.page === 'backup')) {
      if (backupModule.handleClick(target)) {
        return;
      }
    }

    if (IS_REAL_MODE && historyModule && state.page === 'history') {
      if (historyModule.handleClick(target)) {
        return;
      }
    }

    if (IS_REAL_MODE && statisticsModule && state.page === 'statistics') {
      if (statisticsModule.handleClick(target)) {
        return;
      }
    }

    if (IS_REAL_MODE && feesModule && (feesModule.isModalOpen() || state.page === 'fees')) {
      if (feesModule.handleClick(target)) {
        return;
      }
    }

    if (IS_REAL_MODE && circulationModule && (circulationModule.isModalOpen() || state.page === 'circulation')) {
      if (circulationModule.handleClick(target)) {
        return;
      }
    }

    if (IS_REAL_MODE && readersModule && (readersModule.isModalOpen() || state.page === 'readers')) {
      if (readersModule.handleClick(target)) {
        return;
      }
    }

    if (IS_REAL_MODE && managementModule) {
      if (target.id === 'open-category-manager-btn') {
        managementModule.openCategoryManagerModal();
        return;
      }
      var editBookBtn = target.closest('[data-real-edit-book]');
      if (editBookBtn) {
        var ebId = parseInt(editBookBtn.getAttribute('data-real-edit-book'), 10);
        var ebTarget = (realState.detailData && realState.detailData.id === ebId)
          ? realState.detailData
          : ((realState.booksData && realState.booksData.items) ? realState.booksData.items.find(function (b) { return b.id === ebId; }) : null);
        if (ebTarget) managementModule.openEditBookModal(ebTarget);
        return;
      }
      var editCopyBtn = target.closest('[data-real-edit-copy]');
      if (editCopyBtn && realState.detailData && realState.detailData.copies) {
        var ecId = parseInt(editCopyBtn.getAttribute('data-real-edit-copy'), 10);
        var ecTarget = realState.detailData.copies.find(function (c) { return c.id === ecId; });
        if (ecTarget) managementModule.openEditCopyModal(realState.detailData, ecTarget);
        return;
      }
      var toggleCopyBtn = target.closest('[data-real-toggle-copy-status]');
      if (toggleCopyBtn && realState.detailData && realState.detailData.copies) {
        var tcId = parseInt(toggleCopyBtn.getAttribute('data-real-toggle-copy-status'), 10);
        var tcTarget = realState.detailData.copies.find(function (c) { return c.id === tcId; });
        if (tcTarget) managementModule.openToggleCopyStatusModal(realState.detailData, tcTarget);
        return;
      }
      var renameReaderBtn = target.closest('[data-real-rename-reader]');
      if (renameReaderBtn && readersModule && typeof readersModule.getCurrentDetailReader === 'function') {
        var rrTarget = readersModule.getCurrentDetailReader();
        if (rrTarget) managementModule.openRenameReaderModal(rrTarget);
        return;
      }
      var toggleReaderBtn = target.closest('[data-real-toggle-reader-status]');
      if (toggleReaderBtn && readersModule && typeof readersModule.getCurrentDetailReader === 'function') {
        var trTarget = readersModule.getCurrentDetailReader();
        if (trTarget) managementModule.openToggleReaderStatusModal(trTarget);
        return;
      }
    }

    if (IS_REAL_MODE && historyModule) {
      var jumpBookHistBtn = target.closest('[data-real-jump-book-history]');
      if (jumpBookHistBtn) {
        var hBookId = parseInt(jumpBookHistBtn.getAttribute('data-real-jump-book-history'), 10);
        if (hBookId > 0) {
          historyModule.openBookHistoryPreset(hBookId);
          switchPage('history');
        }
        return;
      }
      var jumpCopyHistBtn = target.closest('[data-real-jump-copy-history]');
      if (jumpCopyHistBtn) {
        var hCopyId = parseInt(jumpCopyHistBtn.getAttribute('data-real-jump-copy-history'), 10);
        if (hCopyId > 0) {
          historyModule.openCopyHistoryPreset(hCopyId);
          switchPage('history');
        }
        return;
      }
      var jumpReaderHistBtn = target.closest('[data-real-jump-reader-history]');
      if (jumpReaderHistBtn) {
        var hReaderId = parseInt(jumpReaderHistBtn.getAttribute('data-real-jump-reader-history'), 10);
        if (hReaderId > 0) {
          historyModule.openReaderHistoryPreset(hReaderId);
          switchPage('history');
        }
        return;
      }
    }

    if (IS_REAL_MODE) {
      var realJumpBookDetail = target.closest('[data-real-jump-book-detail]');
      if (realJumpBookDetail) {
        var jumpBookId = parseInt(realJumpBookDetail.getAttribute('data-real-jump-book-detail'), 10);
        if (jumpBookId > 0) {
          switchPage('books');
          state.detailEntity = { type: 'book', id: jumpBookId };
          state.detailOpen = true;
          loadRealBookDetail(jumpBookId);
          announce('已跳转到书籍 #' + jumpBookId + ' 详情');
        }
        return;
      }

      var realJumpReaderDetail = target.closest('[data-real-jump-reader-detail]');
      if (realJumpReaderDetail && readersModule) {
        var jumpReaderId = parseInt(realJumpReaderDetail.getAttribute('data-real-jump-reader-detail'), 10);
        if (jumpReaderId > 0) {
          switchPage('readers');
          readersModule.openReaderPreset(jumpReaderId);
          announce('已跳转到读者 #' + jumpReaderId + ' 详情');
        }
        return;
      }
    }

    if (IS_REAL_MODE && feesModule) {
      var realJumpUnpaidBtn = target.closest('[data-real-jump-fees-unpaid]');
      if (realJumpUnpaidBtn) {
        feesModule.openUnpaidPreset();
        switchPage('fees');
        return;
      }

      var realJumpFeesBtn = target.closest('[data-real-jump-fees-reader]');
      if (realJumpFeesBtn) {
        var fReaderId = parseInt(realJumpFeesBtn.getAttribute('data-real-jump-fees-reader'), 10);
        if (circulationModule && circulationModule.isModalOpen()) {
          circulationModule.closeModal(true);
        }
        feesModule.openReaderPreset(fReaderId > 0 ? fReaderId : 0);
        switchPage('fees');
        return;
      }
    }

    if (IS_REAL_MODE && circulationModule) {
      var realJumpBorrowBook = target.closest('[data-real-jump-borrow-copy]');
      if (realJumpBorrowBook) {
        var rBookId = parseInt(realJumpBorrowBook.getAttribute('data-real-jump-borrow-book'), 10);
        var rCopyId = parseInt(realJumpBorrowBook.getAttribute('data-real-jump-borrow-copy'), 10);
        circulationModule.openBorrowPreset({
          bookId: rBookId > 0 ? rBookId : 0,
          copyId: rCopyId > 0 ? rCopyId : 0
        });
        switchPage('circulation');
        return;
      }

      var realJumpBorrowReader = target.closest('[data-real-jump-borrow-reader]');
      if (realJumpBorrowReader) {
        var rReaderId = parseInt(realJumpBorrowReader.getAttribute('data-real-jump-borrow-reader'), 10);
        circulationModule.openBorrowPreset({ readerId: rReaderId > 0 ? rReaderId : 0 });
        switchPage('circulation');
        return;
      }

      var realJumpReturnBtn = target.closest('[data-real-jump-return-loan]');
      if (realJumpReturnBtn) {
        var rLoanId = parseInt(realJumpReturnBtn.getAttribute('data-real-jump-return-loan'), 10);
        var rRetCopyId = parseInt(realJumpReturnBtn.getAttribute('data-real-jump-return-copy'), 10);
        circulationModule.openReturnPreset({
          copyId: rRetCopyId > 0 ? rRetCopyId : 0,
          loanId: rLoanId > 0 ? rLoanId : 0
        });
        switchPage('circulation');
        return;
      }

      var realJumpRenewBtn = target.closest('[data-real-jump-renew-reader]');
      if (realJumpRenewBtn) {
        var rRenewReaderId = parseInt(realJumpRenewBtn.getAttribute('data-real-jump-renew-reader'), 10);
        circulationModule.openRenewPreset({ readerId: rRenewReaderId > 0 ? rRenewReaderId : 0 });
        switchPage('circulation');
        return;
      }
    }

    if (target.id === 'open-add-book-btn') {
      openAddBookModal(false);
      return;
    }
    if (target.id === 'open-first-book-btn') {
      openAddBookModal(true);
      return;
    }
    if (target.id === 'open-add-copy-btn') {
      var preBook = null;
      if (state.detailEntity && state.detailEntity.type === 'book' && realState.detailData && realState.detailData.id === state.detailEntity.id) {
        preBook = realState.detailData;
      }
      openAddCopyModal(preBook);
      return;
    }
    var detailAddCopyBtn = target.closest('[data-open-add-copy-for]');
    if (detailAddCopyBtn) {
      var targetBookId = parseInt(detailAddCopyBtn.getAttribute('data-open-add-copy-for'), 10);
      var foundBook = null;
      if (realState.detailData && realState.detailData.id === targetBookId) {
        foundBook = realState.detailData;
      } else if (realState.booksData && realState.booksData.items) {
        foundBook = realState.booksData.items.find(function (b) { return b.id === targetBookId; }) || null;
      }
      openAddCopyModal(foundBook);
      return;
    }
    if (target.id === 'write-cancel-btn' || target.id === 'write-close-done-btn') {
      closeWriteModal(false);
      return;
    }
    var editCoverBtn = target.closest('[data-open-edit-cover]');
    if (editCoverBtn) {
      var coverBookId = parseInt(editCoverBtn.getAttribute('data-open-edit-cover'), 10);
      var coverBook = findBookForCoverEdit(coverBookId);
      if (coverBook) {
        openEditCoverModal(coverBook);
      }
      return;
    }
    var presetBtn = target.closest('[data-cover-preset]');
    if (presetBtn && writeModal.open && writeModal.type === 'editCover' && writeModal.step === 'form') {
      var presetId = presetBtn.getAttribute('data-cover-preset');
      writeModal.editCover.mode = 'preset';
      writeModal.editCover.presetId = presetId;
      writeModal.editCover.topError = '';
      renderEditCoverModal();
      return;
    }
    if (target.id === 'cover-reset-auto-btn' && writeModal.open && writeModal.type === 'editCover' && writeModal.step === 'form') {
      writeModal.editCover.mode = 'auto';
      writeModal.editCover.imageDataUrl = '';
      writeModal.editCover.existingUrl = '';
      writeModal.editCover.imageMetaText = '';
      writeModal.editCover.topError = '';
      renderEditCoverModal();
      return;
    }
    if (target.id === 'cover-save-btn' && writeModal.open && writeModal.type === 'editCover') {
      submitEditCover();
      return;
    }
    if (target.id === 'write-back-btn') {
      if (writeModal.open && writeModal.step === 'confirm') {
        writeModal.step = 'form';
        renderWriteModal();
      }
      return;
    }
    if (target.id === 'write-confirm-submit-btn') {
      submitConfirmedWrite();
      return;
    }
    if (target.id === 'write-clear-copy-date-btn') {
      var dateInput = document.getElementById('write-copy-received-on');
      if (dateInput) {
        dateInput.value = '';
        writeModal.addCopy.receivedOn = '';
        dateInput.focus();
      }
      return;
    }
    if (target.id === 'write-reconcile-refresh-btn') {
      closeWriteModal(true);
      loadRealBooksData({ clearDetail: false, refreshDetailIfOpen: true });
      return;
    }
    var continueAddCopyBtn = target.closest('[data-continue-add-copy]');
    if (continueAddCopyBtn) {
      var nextBook = writeModal.addBook.result ? writeModal.addBook.result.book : null;
      if (!nextBook && realState.detailData) {
        nextBook = realState.detailData;
      }
      openAddCopyModal(nextBook);
      return;
    }
    if (target.id === 'write-add-another-copy-btn') {
      var currentBook = writeModal.addCopy.result ? writeModal.addCopy.result.book : writeModal.addCopy.selectedBook;
      openAddCopyModal(currentBook);
      return;
    }

    var bookBtn = target.closest('[data-select-book]');
    if (bookBtn) {
      var bId = parseInt(bookBtn.getAttribute('data-select-book'), 10);
      state.detailEntity = { type: 'book', id: bId };
      state.detailOpen = true;
      if (IS_REAL_MODE) {
        loadRealBookDetail(bId);
      } else {
        render();
      }
      announce('已打开书籍编号 ' + bId + ' 详情');
      return;
    }

    if (target.id === 'retry-book-detail-btn') {
      var retryId = parseInt(target.getAttribute('data-book-id'), 10);
      if (IS_REAL_MODE && retryId) {
        loadRealBookDetail(retryId);
      }
      return;
    }

    if (target.id === 'refresh-books-btn') {
      if (IS_REAL_MODE) {
        loadRealBooksData({ clearDetail: false, refreshDetailIfOpen: true });
      }
      return;
    }

    if (target.id === 'reload-page-btn') {
      if (global.location && typeof global.location.reload === 'function') {
        global.location.reload();
      } else if (IS_REAL_MODE) {
        loadRealBooksData({ clearDetail: false, refreshDetailIfOpen: true });
      }
      return;
    }

    var jumpBooksBtn = target.closest('[data-jump-books-page]');
    if (jumpBooksBtn) {
      switchPage('books');
      return;
    }

    var readerBtn = target.closest('[data-select-reader]');
    if (readerBtn) {
      if (IS_REAL_MODE) return;
      var rId = parseInt(readerBtn.getAttribute('data-select-reader'), 10);
      state.selectedReaderId = rId;
      state.detailEntity = { type: 'reader', id: rId };
      state.detailOpen = true;
      render();
      announce('已打开读者编号 ' + rId + ' 详情');
      return;
    }

    var catBtn = target.closest('[data-book-cat]');
    if (catBtn) {
      state.bookCategoryId = parseInt(catBtn.getAttribute('data-book-cat'), 10);
      state.bookKeyword = ''; // 切换分类清空搜索条件
      if (IS_REAL_MODE) {
        loadRealBooksData({ clearDetail: true });
      } else {
        render();
      }
      return;
    }

    if (target.id === 'clear-book-search-btn') {
      state.bookKeyword = ''; // 清除搜索保留当前分类范围
      if (IS_REAL_MODE) {
        loadRealBooksData({ clearDetail: true });
      } else {
        render();
      }
      return;
    }

    if (target.id === 'reset-book-filters-btn') {
      state.bookCategoryId = 0;
      state.bookKeyword = '';
      if (IS_REAL_MODE) {
        loadRealBooksData({ clearDetail: true });
      } else {
        render();
      }
      return;
    }

    var rFilterBtn = target.closest('[data-reader-filter]');
    if (rFilterBtn) {
      state.readerFilter = rFilterBtn.getAttribute('data-reader-filter');
      render();
      return;
    }

    if (target.id === 'clear-reader-search-btn' || target.id === 'reset-reader-search-btn') {
      state.readerKeyword = '';
      state.readerFilter = 'all';
      render();
      return;
    }

    var circTabBtn = target.closest('[data-circ-tab]');
    if (circTabBtn) {
      state.circulationTab = circTabBtn.getAttribute('data-circ-tab');
      render();
      return;
    }

    var jumpFeesBtn = target.closest('[data-jump-fees]');
    if (jumpFeesBtn) {
      state.feeReaderId = parseInt(jumpFeesBtn.getAttribute('data-jump-fees'), 10);
      state.feeReaderQuery = '';
      switchPage('fees');
      return;
    }

    var jumpBorrowReader = target.closest('[data-jump-borrow-reader]');
    if (jumpBorrowReader) {
      state.borrowReaderId = parseInt(jumpBorrowReader.getAttribute('data-jump-borrow-reader'), 10);
      state.borrowReaderQuery = '';
      state.circulationTab = 'borrow';
      switchPage('circulation');
      return;
    }

    var jumpBorrowCopy = target.closest('[data-jump-borrow-copy]');
    if (jumpBorrowCopy) {
      state.borrowBookId = parseInt(jumpBorrowCopy.getAttribute('data-jump-borrow-book'), 10);
      state.borrowBookQuery = '';
      state.borrowCopyId = parseInt(jumpBorrowCopy.getAttribute('data-jump-borrow-copy'), 10);
      state.circulationTab = 'borrow';
      switchPage('circulation');
      return;
    }

    var returnModeBtn = target.closest('[data-return-mode]');
    if (returnModeBtn) {
      var nextMode = returnModeBtn.getAttribute('data-return-mode') === 'loan' ? 'loan' : 'copy';
      state.returnLookupType = nextMode;
      state.returnLookupError = '';
      if (state.returnSelectedLoanId > 0) {
        var cur = api.findActiveLoanByLoanId(state.returnSelectedLoanId);
        if (cur) {
          state.returnQueryInput = String(nextMode === 'loan' ? cur.id : cur.copyId);
        }
      }
      render();
      return;
    }

    var jumpReturnBtn = target.closest('[data-jump-return-loan]');
    if (jumpReturnBtn) {
      state.returnSelectedLoanId = parseInt(jumpReturnBtn.getAttribute('data-jump-return-loan'), 10);
      var copyAttr = jumpReturnBtn.getAttribute('data-jump-return-copy');
      state.returnLookupType = copyAttr ? 'copy' : 'loan';
      state.returnQueryInput = copyAttr || String(state.returnSelectedLoanId);
      state.returnLookupError = '';
      state.circulationTab = 'return';
      switchPage('circulation');
      return;
    }

    var pickReturnBtn = target.closest('[data-pick-return-loan]');
    if (pickReturnBtn) {
      var pickedLoanId = parseInt(pickReturnBtn.getAttribute('data-pick-return-loan'), 10);
      var pickedCopyId = pickReturnBtn.getAttribute('data-pick-return-copy') || '';
      state.returnSelectedLoanId = pickedLoanId;
      state.returnQueryInput = state.returnLookupType === 'loan' ? String(pickedLoanId) : pickedCopyId;
      state.returnLookupError = '';
      render();
      return;
    }

    if (target.id === 'open-borrow-preview-btn') {
      openPreviewModal(api.previewBorrow(state.borrowReaderId, state.borrowCopyId));
      return;
    }

    if (target.id === 'open-return-preview-btn') {
      openPreviewModal(api.previewReturn(state.returnSelectedLoanId));
      return;
    }

    var previewReturnBtn = target.closest('[data-preview-return]');
    if (previewReturnBtn) {
      openPreviewModal(api.previewReturn(parseInt(previewReturnBtn.getAttribute('data-preview-return'), 10)));
      return;
    }

    var previewRenewBtn = target.closest('[data-preview-renew]');
    if (previewRenewBtn) {
      openPreviewModal(api.previewRenew(parseInt(previewRenewBtn.getAttribute('data-preview-renew'), 10)));
      return;
    }

    if (target.id === 'open-settle-preview-btn') {
      openPreviewModal(api.previewSettleFines(state.feeReaderId));
      return;
    }

    var statsSecBtn = target.closest('[data-stats-section]');
    if (statsSecBtn) {
      state.statsSection = statsSecBtn.getAttribute('data-stats-section');
      render();
      return;
    }

    var ovTabBtn = target.closest('[data-overview-tab]');
    if (ovTabBtn) {
      state.overviewTab = ovTabBtn.getAttribute('data-overview-tab');
      render();
      return;
    }

    if (target.id === 'toggle-empty-stats-btn') {
      state.simulateEmptyStats = !state.simulateEmptyStats;
      render();
      return;
    }

    var rkScopeBtn = target.closest('[data-rank-scope]');
    if (rkScopeBtn) {
      state.rankingScope = rkScopeBtn.getAttribute('data-rank-scope');
      render();
      return;
    }

    var rkLimitBtn = target.closest('[data-rank-limit]');
    if (rkLimitBtn) {
      state.rankingTopOnly = rkLimitBtn.getAttribute('data-rank-limit') === 'top10';
      render();
      return;
    }
  });

  document.addEventListener('submit', function (e) {
    if (!workspaceActive) return;
    if (!IS_REAL_MODE && demoView && demoView.handleSubmit(e.target)) { e.preventDefault(); return; }
    if (IS_REAL_MODE && managementModule && managementModule.isModalOpen()) {
      if (managementModule.handleSubmit(e.target)) {
        e.preventDefault();
        return;
      }
    }
    if (IS_REAL_MODE && historyModule && state.page === 'history') {
      if (historyModule.handleSubmit(e.target)) {
        e.preventDefault();
        return;
      }
    }
    if (IS_REAL_MODE && circulationModule && (circulationModule.isModalOpen() || state.page === 'circulation')) {
      if (circulationModule.handleSubmit(e.target)) {
        e.preventDefault();
        return;
      }
    }
    if (IS_REAL_MODE && readersModule && (readersModule.isModalOpen() || state.page === 'readers')) {
      if (readersModule.handleSubmit(e.target)) {
        e.preventDefault();
        return;
      }
    }
    if (e.target.id === 'write-modal-form') {
      e.preventDefault();
      validateWriteFormAndProceed();
      return;
    }
    if (e.target.id === 'book-search-form') {
      e.preventDefault();
      var input = document.getElementById('book-search-input');
      state.bookKeyword = input ? input.value : '';
      if (IS_REAL_MODE) {
        loadRealBooksData({ clearDetail: true });
      } else {
        render();
      }
      return;
    }
    if (e.target.id === 'reader-search-form') {
      e.preventDefault();
      var rInput = document.getElementById('reader-search-input');
      state.readerKeyword = rInput ? rInput.value : '';
      render();
      return;
    }
    if (e.target.id === 'return-lookup-form') {
      e.preventDefault();
      var qInput = document.getElementById('return-lookup-input');
      var raw = qInput ? qInput.value.trim() : '';
      state.returnQueryInput = raw;
      var num = /^[0-9]+$/.test(raw) ? parseInt(raw, 10) : 0;
      var lookup = api.lookupReturnTarget(state.returnLookupType, num);
      if (lookup.ok && lookup.loan) {
        state.returnSelectedLoanId = lookup.loan.id;
        state.returnLookupError = '';
      } else {
        state.returnSelectedLoanId = 0;
        state.returnLookupError = lookup.reason;
      }
      render();
    }
  });

  document.addEventListener('change', function (e) {
    if (!workspaceActive) return;
    if (e.target && e.target.id === 'cover-upload-input' && writeModal.open && writeModal.type === 'editCover') {
      var file = e.target.files && e.target.files[0];
      if (!file) return;
      var m = writeModal.editCover;
      if (!global.LibraryBookCovers || typeof global.LibraryBookCovers.prepareImageFile !== 'function') {
        m.topError = '当前封面处理组件未加载。';
        renderEditCoverModal();
        return;
      }
      var capSeq = writeModal.requestSeq;
      m.processing = true;
      m.topError = '';
      renderEditCoverModal();
      global.LibraryBookCovers.prepareImageFile(file).then(
        function (res) {
          if (capSeq !== writeModal.requestSeq || !writeModal.open || writeModal.type !== 'editCover') return;
          m.processing = false;
          m.mode = 'image';
          m.imageDataUrl = res.dataUrl;
          m.imageMetaText = (res.width && res.height ? (res.width + '×' + res.height + ' · ') : '') + Math.max(1, Math.round((res.bytes || 0) / 1024)) + ' KB';
          renderEditCoverModal();
        },
        function (err) {
          if (capSeq !== writeModal.requestSeq || !writeModal.open || writeModal.type !== 'editCover') return;
          m.processing = false;
          m.topError = (err && err.message) || '图片解析失败，请重新选择。';
          renderEditCoverModal();
        }
      );
      return;
    }
    if (!IS_REAL_MODE && demoView && demoView.handleChange(e.target)) return;
    if (e.target.id === 'borrow-copy-select') {
      state.borrowCopyId = parseInt(e.target.value, 10);
      updateBorrowDownstreamDom();
    }
  });

  // 数据加载必须位于登录之后；门禁脚本缺失时保持关闭。
  function startWorkspace() {
    workspaceActive = true;
    document.getElementById('reset-demo-btn').hidden = IS_REAL_MODE;
    if (!IS_REAL_MODE && global.LibraryDemoSandbox) {
      global.LibraryDemoSandbox.initialize();
      demoView = global.LibraryDemoSandbox.createView({
        dom: dom, esc: esc, render: render, announce: announce,
        goToBackup: function () { switchPage('backup'); },
        onReset: function () {
          state.bookCategoryId = 0; state.bookKeyword = ''; state.readerKeyword = ''; state.readerFilter = 'all';
          state.detailEntity = null; state.borrowReaderId = null; state.borrowCopyId = null;
          closePreviewModal(); render();
        }
      });
    }
    if (IS_REAL_MODE) loadRealBooksData({ clearDetail: true });
    else render();
  }
  function lockWorkspace() {
    workspaceActive = false;
    abortControllerSafe(realState.booksAbort); abortControllerSafe(realState.detailAbort);
    realState.booksSeq += 1; realState.detailSeq += 1;
    realState.booksData = null; realState.categoriesData = null; realState.detailData = null; realState.coversMap = {};
    [readersModule, circulationModule, feesModule, statisticsModule, managementModule, historyModule, backupModule].forEach(function (module) {
      if (!module) return;
      if (typeof module.cancelPendingRequests === 'function') module.cancelPendingRequests();
      if (typeof module.closeModal === 'function') module.closeModal(true);
    });
    destroyPickers(); destroyWriteBookPicker(); closePreviewModal();
    if (demoView) demoView.closeModal();
    dom.modalBackdrop.hidden = true; dom.writeModalBackdrop.hidden = true;
    dom.writeModalBody.innerHTML = ''; dom.writeModalFooter.innerHTML = '';
    dom.modalSlipList.innerHTML = ''; dom.modalNote.textContent = ''; clearModalQr();
    dom.contentPane.innerHTML = ''; dom.detailBody.innerHTML = ''; dom.detailTitle.textContent = '';
    dom.liveAnnouncer.textContent = ''; dom.demoDatePill.textContent = '';
    dom.appShell.hidden = true; dom.appShell.inert = true; dom.appShell.setAttribute('aria-hidden', 'true');
    // 完整重载丢弃模块缓存与异步上下文；已发送的后端事务不能被退出操作撤销。
    global.location.reload();
  }
  if (global.LibraryLoginView) {
    loginGate = global.LibraryLoginView.create({ mode: DATA_MODE, onLogin: startWorkspace, onLock: lockWorkspace });
    if (loginGate.isAuthenticated()) startWorkspace();
  } else {
    document.getElementById('login-error').textContent = '登录组件加载失败，请重新打开程序。';
    dom.appShell.hidden = true;
  }
})(window);
