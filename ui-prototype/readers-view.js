(function (global) {
  'use strict';

  function trimSpaces(str) {
    return String(str || '').replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
  }

  function formatReadTime() {
    var now = new Date();
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());
  }

  function abortSafe(ctrl) {
    if (ctrl && typeof ctrl.abort === 'function') {
      try {
        ctrl.abort();
      } catch (_ignore) {}
    }
  }

  function create(host) {
    var dom = host.dom;
    var httpApi = host.httpApi;
    var esc = host.esc;
    var badgeHtml = host.badgeHtml;
    var announce = host.announce;

    var readerState = {
      keyword: '',
      filter: 'all', // 'all' | 'missingPhone' | 'restricted'
      loading: false,
      error: null,
      listData: null,
      listSeq: 0,
      listAbort: null,
      detailLoading: false,
      detailError: null,
      detailData: null,
      detailSeq: 0,
      detailAbort: null,
      selectionSeq: 0,
      postSaveSeq: 0,
      lastRefreshedAt: ''
    };

    var readerModal = {
      open: false,
      type: 'createReader', // 仅支持 'createReader' | 'updateContact'，显式分发不落默认分支
      step: 'form',         // 'form' | 'confirm' | 'submitting' | 'success' | 'ambiguous'
      requestSeq: 0,
      createReader: {
        name: '',
        phone: '',
        email: '',
        fieldErrors: {},
        topError: '',
        result: null,
        filterNotice: '',
        refreshWarning: ''
      },
      updateContact: {
        readerId: 0,
        readerName: '',
        legacyContact: '',
        hasPhoneBefore: false,
        phone: '',
        email: '',
        fieldErrors: {},
        topError: '',
        result: null,
        refreshWarning: ''
      }
    };

    function getWriteTimeoutOpt() {
      return typeof global.__LIBRARY_WRITE_TIMEOUT_MS__ === 'number'
        ? { timeoutMs: global.__LIBRARY_WRITE_TIMEOUT_MS__ }
        : undefined;
    }

    function isPageActive() {
      return typeof host.isPageActive !== 'function' || host.isPageActive();
    }

    function clearDetailState() {
      abortSafe(readerState.detailAbort);
      readerState.detailAbort = null;
      readerState.detailSeq += 1;
      readerState.selectionSeq += 1;
      readerState.detailLoading = false;
      readerState.detailError = null;
      readerState.detailData = null;
      host.clearSelectedReaderEntity();
    }

    function cancelPendingRequests() {
      abortSafe(readerState.listAbort);
      readerState.listAbort = null;
      readerState.listSeq += 1;
      readerState.postSaveSeq += 1;
      readerState.loading = false;
      clearDetailState();
    }

    function eligibilityBadgeHtml(elig) {
      if (!elig || !elig.evaluationValid || elig.status === 'InvalidDate' || elig.status === 'ReaderNotFound') {
        return badgeHtml('neutral', '暂无法判定');
      }
      switch (elig.status) {
        case 'Ok':
          return badgeHtml('ok', '可正常借阅（' + elig.activeCount + '/' + elig.maxActiveLoans + ' 册）');
        case 'LimitReached':
          return badgeHtml('warn', '已借满上限（' + elig.activeCount + '/' + elig.maxActiveLoans + ' 册）');
        case 'HasUnpaidFine':
          return badgeHtml('danger', '有未结清欠费（' + httpApi.formatYuan(elig.unpaidFineCents) + '）');
        case 'HasOverdue':
          return badgeHtml('danger', '逾期冻结（' + elig.overdueCount + ' 册未还，费用已结清）');
        case 'HasOverdueAndUnpaidFine':
          return badgeHtml('danger', '逾期冻结且欠费（' + elig.overdueCount + ' 册逾期 / ' + httpApi.formatYuan(elig.unpaidFineCents) + '）');
        case 'ReaderDisabled':
          return badgeHtml('danger', '已停用（不可借/续借）');
        default:
          return badgeHtml('neutral', '暂无法判定');
      }
    }

    function activeLoanBadgeHtml(loan) {
      if (loan.displayState === 'Overdue') {
        return badgeHtml('danger', '已逾期（应还 ' + loan.dueOn + '）');
      }
      if (loan.displayState === 'Active') {
        return badgeHtml('ok', '在借正常（应还 ' + loan.dueOn + '）');
      }
      return badgeHtml('neutral', '状态待核对');
    }

    function loadReaderDetail(readerId) {
      if (!httpApi) return Promise.resolve({ ok: false });
      abortSafe(readerState.detailAbort);
      readerState.detailAbort = typeof global.AbortController === 'function' ? new global.AbortController() : null;
      var signal = readerState.detailAbort ? readerState.detailAbort.signal : undefined;
      var seq = ++readerState.detailSeq;

      readerState.detailLoading = true;
      readerState.detailError = null;
      readerState.detailData = null;
      host.onStateChange();

      return httpApi.getReaderDetail(readerId, { signal: signal }).then(
        function (detail) {
          if (seq !== readerState.detailSeq || !isPageActive()) {
            return { ok: false, superseded: true };
          }
          readerState.detailLoading = false;
          readerState.detailError = null;
          readerState.detailData = detail;
          if (detail && detail.asOf) {
            host.updateLocalDate(detail.asOf);
          }
          host.onStateChange();
          return { ok: true, detail: detail };
        },
        function (err) {
          if (err && err.aborted) return { ok: false, aborted: true };
          if (seq !== readerState.detailSeq || !isPageActive()) {
            return { ok: false, superseded: true };
          }
          readerState.detailLoading = false;
          readerState.detailError = err || { code: 'RequestFailed', message: '读取读者详情失败。' };
          readerState.detailData = null;
          host.onStateChange();
          return { ok: false, error: readerState.detailError };
        }
      );
    }

    function loadReaders(options) {
      if (!httpApi) {
        readerState.loading = false;
        readerState.error = host.getInitError();
        host.onStateChange();
        return Promise.resolve({ ok: false, error: readerState.error });
      }
      var opts = options || {};
      if (opts.clearDetail) {
        clearDetailState();
      }

      abortSafe(readerState.listAbort);
      readerState.listAbort = typeof global.AbortController === 'function' ? new global.AbortController() : null;
      var signal = readerState.listAbort ? readerState.listAbort.signal : undefined;
      var seq = ++readerState.listSeq;
      var startSelectionSeq = readerState.selectionSeq;

      readerState.loading = true;
      readerState.error = null;
      host.onStateChange();

      return httpApi.listReaders({
        keyword: readerState.keyword,
        filter: readerState.filter
      }, { signal: signal }).then(
        function (data) {
          if (seq !== readerState.listSeq || !isPageActive()) {
            return { ok: false, superseded: true };
          }
          readerState.loading = false;
          readerState.listData = data;
          readerState.error = null;
          readerState.lastRefreshedAt = formatReadTime();
          if (data && data.asOf) {
            host.updateLocalDate(data.asOf);
          }
          var selectedReaderId = host.getSelectedReaderId();
          if (opts.refreshDetailIfOpen && selectedReaderId &&
              startSelectionSeq === readerState.selectionSeq) {
            return loadReaderDetail(selectedReaderId).then(function (detailRes) {
              return { ok: true, data: data, detailOk: detailRes.ok, detailError: detailRes.error };
            });
          }
          host.onStateChange();
          return { ok: true, data: data };
        },
        function (err) {
          if (err && err.aborted) return { ok: false, aborted: true };
          if (seq !== readerState.listSeq || !isPageActive()) {
            return { ok: false, superseded: true };
          }
          readerState.loading = false;
          readerState.listData = null;
          readerState.error = err || { code: 'RequestFailed', message: '读取读者列表失败。' };
          host.onStateChange();
          return { ok: false, error: readerState.error };
        }
      );
    }

    function renderDetailPanel(readerId) {
      dom.detailKicker.textContent = '读者详情 · 编号 #' + readerId;
      if (readerState.detailLoading) {
        dom.detailTitle.textContent = '正在加载详情...';
        dom.detailBody.innerHTML = '<div class="callout">正在向本机服务读取读者 #' + esc(readerId) + ' 的真实资料与当前未还借阅...</div>';
        return;
      }
      if (readerState.detailError) {
        dom.detailTitle.textContent = '读者详情加载失败';
        dom.detailBody.innerHTML =
          '<div class="callout callout-danger">' +
            '<strong>' + esc(readerState.detailError.code || 'LoadError') + '</strong><br>' +
            esc(readerState.detailError.message || '无法读取读者详情。') +
          '</div>' +
          '<div class="detail-actions" style="margin-top:10px;">' +
            '<button type="button" class="btn btn-secondary btn-sm" id="retry-real-reader-detail-btn" data-reader-id="' + esc(readerId) + '">重试读取详情</button>' +
          '</div>';
        return;
      }
      if (!readerState.detailData || !readerState.detailData.reader || readerState.detailData.reader.id !== readerId) {
        dom.detailTitle.textContent = '未选择读者';
        dom.detailBody.innerHTML = '<p class="empty-hint">请从左侧真实读者列表中点击任意读者查看完整资料。</p>';
        return;
      }

      var detail = readerState.detailData;
      var r = detail.reader;
      var c = r.contact;
      var elig = r.eligibility;
      dom.detailTitle.textContent = r.name;

      var phoneHtml = c.hasPhone
        ? '<span class="mono">' + esc(c.phone) + '</span>'
        : badgeHtml('warn', '手机号待补齐');
      var emailHtml = c.hasEmail
        ? '<span class="mono wrap-anywhere">' + esc(c.email) + '</span>'
        : '<span style="color:var(--ink-muted)">未填写</span>';
      var legacyHtml = c.hasLegacy
        ? '<span class="kv-label">旧联系资料</span><span class="kv-value wrap-anywhere">' + esc(c.legacyContact) + '（旧联系资料，待核实）</span>'
        : '';

      var overdueDisplay = elig.evaluationValid ? (esc(elig.overdueCount) + ' 册') : '暂无法判定';
      var unpaidDisplay = elig.evaluationValid ? esc(httpApi.formatYuan(elig.unpaidFineCents)) : '暂无法判定';
      var eligCalloutTone = !elig.evaluationValid ? 'callout-warn' : (elig.canBorrow ? 'callout-ok' : 'callout-warn');

      var activeLoansHtml = detail.activeLoans.length === 0
        ? '<p class="empty-hint">当前无未归还借阅记录。</p>'
        : detail.activeLoans.map(function (loan) {
            return (
              '<div class="detail-card">' +
                '<div class="detail-card-head">' +
                  '<span class="mono"><strong>借阅 #' + esc(loan.loanId) + '</strong> · 馆藏 #' + esc(loan.copyId) + '</span>' +
                  activeLoanBadgeHtml(loan) +
                '</div>' +
                '<div style="font-weight:600;">《' + esc(loan.bookTitle) + '》</div>' +
                '<div class="cell-sub mono">借出 ' + esc(loan.borrowedOn) + ' · 应还 ' + esc(loan.dueOn) + ' · 续借 ' + esc(loan.renewalCount) + '/2 次</div>' +
                '<div class="detail-actions" style="margin-top:8px;">' +
                  '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-return-loan="' + esc(loan.loanId) + '" data-real-jump-return-copy="' + esc(loan.copyId) + '">去还书</button>' +
                  '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-renew-reader="' + esc(r.id) + '">去续借</button>' +
                '</div>' +
              '</div>'
            );
          }).join('');

      dom.detailBody.innerHTML =
        '<div class="detail-card">' +
          '<div class="detail-card-head">' +
            '<span class="mono">读者编号 #' + esc(r.id) + '</span>' +
            eligibilityBadgeHtml(elig) +
          '</div>' +
          '<div class="kv-grid">' +
            '<span class="kv-label">手机号</span><span class="kv-value">' + phoneHtml + '</span>' +
            '<span class="kv-label">邮箱</span><span class="kv-value">' + emailHtml + '</span>' +
            legacyHtml +
            '<span class="kv-label">判定基准日</span><span class="kv-value mono">' + esc(detail.asOf || '—') + '</span>' +
            '<span class="kv-label">在借／上限</span><span class="kv-value mono">' + esc(elig.activeCount) + ' / ' + esc(elig.maxActiveLoans) + ' 册</span>' +
            '<span class="kv-label">当前逾期</span><span class="kv-value mono">' + overdueDisplay + '</span>' +
            '<span class="kv-label">未结清欠费</span><span class="kv-value mono">' + unpaidDisplay + '</span>' +
          '</div>' +
          '<div class="callout ' + eligCalloutTone + '" style="margin-top:10px;font-size:12.5px;">' +
            esc(elig.reasonText) +
          '</div>' +
          '<div class="detail-actions" style="margin-top:10px;">' +
            '<button type="button" class="btn btn-primary btn-sm" id="open-edit-reader-contact-btn" data-edit-reader-id="' + esc(r.id) + '">补录／修改联系方式</button>' +
            '<button type="button" class="btn btn-secondary btn-sm" data-real-rename-reader="' + esc(r.id) + '">修改姓名</button>' +
            '<button type="button" class="btn ' + (r.enabled === false ? 'btn-primary' : 'btn-danger') + ' btn-sm" data-real-toggle-reader-status="' + esc(r.id) + '">' + (r.enabled === false ? '重新启用' : '停用读者') + '</button>' +
            '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-reader-history="' + esc(r.id) + '">查看完整历史</button>' +
            '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-borrow-reader="' + esc(r.id) + '">办理借书</button>' +
            '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-renew-reader="' + esc(r.id) + '">去续借</button>' +
            '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-fees-reader="' + esc(r.id) + '">查看费用／缴费</button>' +
          '</div>' +
        '</div>' +
        '<div>' +
          '<h4 class="detail-section-title">当前未归还借阅（' + esc(detail.activeLoans.length) + ' 笔）</h4>' +
          activeLoansHtml +
          '<p class="field-hint" style="margin-top:8px;">逾期费用明细、全库欠费名单与全额缴费登记请前往「费用」页办理。</p>' +
        '</div>';
    }

    function renderReadersPage() {
      var initErr = host.getInitError();
      var activeErr = readerState.error || initErr;
      if (activeErr) {
        var missingNotice = activeErr.code === 'FileNotFound'
          ? '<div style="margin-top:12px;display:flex;gap:10px;flex-wrap:wrap;align-items:center;">' +
              '<button type="button" class="btn btn-secondary btn-sm" data-jump-books-page="1">前往「图书与馆藏」新建首次书库</button>' +
              '<span class="field-hint">读者页不会自动建库；请先确认数据文件路径或前往图书页显式创建空库。</span>' +
            '</div>'
          : '';
        var corruptNotice = activeErr.code === 'InvalidDataFile'
          ? '<p style="margin:10px 0 0;font-size:12.5px;color:var(--danger-text);font-weight:600;">数据文件损坏或未通过校验时，系统不会按空库覆盖或创建新读者，请修复后再重试。</p>'
          : '';
        dom.contentPane.innerHTML =
          '<div class="panel-card">' +
            '<div class="section-header">' +
              '<h3 class="section-title">' + (activeErr.isInitError ? '本机读者模块初始化失败' : '本机真实读者加载失败') + '</h3>' +
              '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
                '<button type="button" class="btn btn-primary btn-sm" id="reload-page-btn">重新加载页面</button>' +
                (activeErr.isInitError ? '' : '<button type="button" class="btn btn-secondary btn-sm" id="refresh-readers-btn">重试请求</button>') +
              '</div>' +
            '</div>' +
            '<div class="callout callout-danger">' +
              '<strong>' + esc(activeErr.code || 'LoadError') + '</strong>' +
              (activeErr.httpStatus ? ('（HTTP ' + esc(activeErr.httpStatus) + '）') : '') + '<br>' +
              esc(activeErr.message || '无法从本机服务加载真实读者列表。') +
            '</div>' +
            missingNotice +
            corruptNotice +
            '<p style="margin:12px 0 0;font-size:12.5px;color:var(--ink-secondary);">为确保真实性，读者页在加载失败时绝不会回退为演示读者，也不会将报错伪装为空库。</p>' +
          '</div>';
        return;
      }

      if (!readerState.listData) {
        dom.contentPane.innerHTML =
          '<div class="panel-card">' +
            '<div class="section-header">' +
              '<h3 class="section-title">正在读取本机真实读者</h3>' +
              '<button type="button" class="btn btn-secondary btn-sm" id="refresh-readers-btn">刷新</button>' +
            '</div>' +
            '<div class="callout">正在连接本机 HTTP 服务并加载 library.txt 读者与借阅资格...</div>' +
          '</div>';
        return;
      }

      var data = readerState.listData;
      var filterPills = [
        { id: 'all', label: '全部读者' },
        { id: 'missingPhone', label: '手机号待补齐（旧资料兼容）' },
        { id: 'restricted', label: '当前借阅受限' },
        { id: 'disabled', label: '已停用读者' }
      ].map(function (f) {
        return '<button type="button" class="chip-btn ' + (readerState.filter === f.id ? 'is-active' : '') + '" data-real-reader-filter="' + esc(f.id) + '">' + esc(f.label) + '</button>';
      }).join('');

      var selectedReaderId = host.getSelectedReaderId();
      var rowsHtml = '';
      if (data.items.length === 0) {
        var emptyDesc = data.totalReaders === 0
          ? '当前数据文件中尚未录入任何读者，可点击右上角“+ 新增读者”录入第一位真实读者。'
          : '同名读者均以独立编号区分；可清除查找词或切回“全部读者”查看全部 ' + esc(data.totalReaders) + ' 位真实读者。';
        rowsHtml =
          '<div class="empty-box">' +
            '<p style="margin:0 0 8px;font-weight:600;">' + (data.totalReaders === 0 ? '当前尚无读者记录' : '未找到符合条件的读者') + '</p>' +
            '<p style="margin:0 0 12px;font-size:12.5px;">' + emptyDesc + '</p>' +
            ((readerState.keyword || readerState.filter !== 'all')
              ? '<button type="button" class="btn btn-secondary btn-sm" id="reset-real-reader-search-btn">重置查找条件</button>'
              : '') +
          '</div>';
      } else {
        rowsHtml =
          '<div class="table-wrap">' +
            '<table class="data-table">' +
              '<thead>' +
                '<tr>' +
                  '<th style="width:140px;">编号与姓名</th>' +
                  '<th>联系方式（列表仅示尾号）</th>' +
                  '<th>借阅资格摘要</th>' +
                  '<th style="width:88px;">操作</th>' +
                '</tr>' +
              '</thead>' +
              '<tbody>' +
                data.items.map(function (r) {
                  var isSelected = host.isDetailOpen() && selectedReaderId === r.id;
                  var phoneShortView = r.contact.hasPhone
                    ? '<span class="mono nowrap">' + esc(r.contact.phoneShortText) + '</span>'
                    : badgeHtml('warn', '手机号待补齐');
                  var emailView = r.contact.hasEmail
                    ? '<span class="mono wrap-anywhere">' + esc(r.contact.email) + '</span>'
                    : '<span style="color:var(--ink-muted)">邮箱：未填写</span>';
                  var legacyView = r.contact.hasLegacy
                    ? '<div class="cell-sub wrap-anywhere">' + esc(r.contact.legacyText) + '</div>'
                    : '';

                  return (
                    '<tr class="is-clickable ' + (isSelected ? 'is-selected' : '') + '">' +
                      '<td class="nowrap">' +
                        '<span class="mono" style="color:var(--ink-secondary);margin-right:4px;">#' + esc(r.id) + '</span>' +
                        '<button type="button" class="cell-title-btn nowrap" data-real-select-reader="' + esc(r.id) + '">' + esc(r.name) + '</button>' +
                        '<div class="cell-sub mono nowrap">在借 ' + esc(r.eligibility.activeCount) + ' / ' + esc(r.eligibility.maxActiveLoans) + ' 册</div>' +
                      '</td>' +
                      '<td class="wrap-anywhere">' +
                        '<div>' + phoneShortView + '</div>' +
                        '<div class="cell-sub wrap-anywhere">' + emailView + '</div>' +
                        legacyView +
                      '</td>' +
                      '<td class="wrap-anywhere">' +
                        '<div>' + eligibilityBadgeHtml(r.eligibility) + '</div>' +
                        '<div class="cell-sub wrap-anywhere">' + esc(r.eligibility.reasonText) + '</div>' +
                      '</td>' +
                      '<td class="nowrap">' +
                        '<div class="cell-actions">' +
                          '<button type="button" class="btn btn-secondary btn-sm" data-real-select-reader="' + esc(r.id) + '">详情</button>' +
                        '</div>' +
                      '</td>' +
                    '</tr>'
                  );
                }).join('') +
              '</tbody>' +
            '</table>' +
          '</div>';
      }

      var loadingBanner = readerState.loading
        ? '<div class="callout" style="margin-bottom:12px;">正在同步本机 library.txt 最新读者列表...</div>'
        : '';

      dom.contentPane.innerHTML =
        loadingBanner +
        '<div class="panel-card">' +
          '<div class="section-header">' +
            '<h3 class="section-title">本机真实读者名录与联系维护（全库共 ' + esc(data.totalReaders) + ' 位 · 当前命中 ' + esc(data.matchedCount) + ' 位）</h3>' +
            '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
              '<span class="section-meta">同名读者以编号区分 · 基准日 ' + esc(data.asOf || '—') + '</span>' +
              '<button type="button" class="btn btn-primary btn-sm" id="open-add-reader-btn">+ 新增读者</button>' +
              '<button type="button" class="btn btn-secondary btn-sm" id="refresh-readers-btn">' + (readerState.loading ? '刷新中...' : '刷新') + '</button>' +
            '</div>' +
          '</div>' +
          '<div class="chip-group" style="margin-bottom:12px;">' + filterPills + '</div>' +
          '<form class="search-form" id="real-reader-search-form">' +
            '<label for="real-reader-search-input" class="sr-only">按读者姓名或编号查找</label>' +
            '<input id="real-reader-search-input" class="text-input" type="search" value="' + esc(readerState.keyword) + '" placeholder="输入纯正整数编号（精确查找）或姓名关键词（忽略大小写）">' +
            '<button type="submit" class="btn btn-primary">查找</button>' +
            (readerState.keyword ? '<button type="button" class="btn btn-secondary" id="clear-real-reader-search-btn">清除</button>' : '') +
          '</form>' +
          '<div style="margin-top:12px;">' + rowsHtml + '</div>' +
        '</div>';
    }

    // ==================== 真实读者写入弹窗（createReader / updateContact） ====================
    function captureCreateReaderValues() {
      var f = readerModal.createReader;
      var nEl = document.getElementById('write-reader-name');
      var pEl = document.getElementById('write-reader-phone');
      var eEl = document.getElementById('write-reader-email');
      if (nEl) f.name = nEl.value;
      if (pEl) f.phone = pEl.value;
      if (eEl) f.email = eEl.value;
    }

    function captureUpdateContactValues() {
      var f = readerModal.updateContact;
      var pEl = document.getElementById('write-contact-phone');
      var eEl = document.getElementById('write-contact-email');
      if (pEl) f.phone = pEl.value;
      if (eEl) f.email = eEl.value;
    }

    function closeReaderModal(force) {
      if (!readerModal.open) return false;
      if (!force && readerModal.step === 'submitting') return false;
      readerModal.requestSeq += 1;
      readerModal.open = false;
      host.hideSharedModal();
      return true;
    }

    function openCreateReaderModal() {
      readerModal.requestSeq += 1;
      readerState.postSaveSeq += 1;
      readerModal.open = true;
      readerModal.type = 'createReader';
      readerModal.step = 'form';
      readerModal.createReader = {
        name: '',
        phone: '',
        email: '',
        fieldErrors: {},
        topError: '',
        result: null,
        filterNotice: '',
        refreshWarning: ''
      };
      host.showSharedModal();
      renderReaderModal();
      var el = document.getElementById('write-reader-name');
      if (el) el.focus();
    }

    function openUpdateContactModal(readerItem) {
      if (!readerItem) return;
      readerModal.requestSeq += 1;
      readerState.postSaveSeq += 1;
      readerModal.open = true;
      readerModal.type = 'updateContact';
      readerModal.step = 'form';
      readerModal.updateContact = {
        readerId: readerItem.id,
        readerName: readerItem.name || '',
        legacyContact: readerItem.contact ? (readerItem.contact.legacyContact || '') : '',
        hasPhoneBefore: Boolean(readerItem.contact && readerItem.contact.hasPhone),
        phone: readerItem.contact ? (readerItem.contact.phone || '') : '',
        email: readerItem.contact ? (readerItem.contact.email || '') : '',
        fieldErrors: {},
        topError: '',
        result: null,
        refreshWarning: ''
      };
      host.showSharedModal();
      renderReaderModal();
      var el = document.getElementById('write-contact-phone');
      if (el) el.focus();
    }

    function renderCreateReaderModal() {
      var f = readerModal.createReader;
      var step = readerModal.step;
      var busy = step === 'submitting';
      dom.writeModalKicker.textContent = '本机真实数据 · 新增普通读者';

      if (step === 'form') {
        var errs = f.fieldErrors || {};
        var topErrHtml = f.topError
          ? '<div class="callout callout-danger" style="margin-bottom:12px;">' + esc(f.topError) + '</div>'
          : '';
        dom.writeModalTitle.textContent = '新增读者信息';
        dom.writeModalBody.innerHTML =
          topErrHtml +
          '<form class="write-form-stack" id="reader-write-modal-form">' +
            '<div class="field-row">' +
              '<label class="field-label" for="write-reader-name">姓名 <span style="color:var(--danger-text)">*</span></label>' +
              '<input id="write-reader-name" class="text-input' + (errs.name ? ' is-invalid' : '') + '" type="text" value="' + esc(f.name) + '" placeholder="支持中文、英文与同名，仅要求非空单行文本">' +
              (errs.name ? '<div class="field-error">' + esc(errs.name) + '</div>' : '') +
            '</div>' +
            '<div class="field-row">' +
              '<label class="field-label" for="write-reader-phone">手机号 <span style="color:var(--danger-text)">*</span></label>' +
              '<input id="write-reader-phone" class="text-input mono' + (errs.phone ? ' is-invalid' : '') + '" type="text" value="' + esc(f.phone) + '" placeholder="11 位 1 开头 ASCII 数字，如 13800138000（不含 +86 或空格）">' +
              (errs.phone ? '<div class="field-error">' + esc(errs.phone) + '</div>' : '') +
            '</div>' +
            '<div class="field-row">' +
              '<label class="field-label" for="write-reader-email">邮箱（可选，留空表示未填写）</label>' +
              '<input id="write-reader-email" class="text-input mono' + (errs.email ? ' is-invalid' : '') + '" type="text" value="' + esc(f.email) + '" placeholder="例如 reader@example.com">' +
              '<span class="field-hint">所有格式规则均以 C++ 核心后端保存校验为准，保存失败不消耗读者编号。</span>' +
              (errs.email ? '<div class="field-error">' + esc(errs.email) + '</div>' : '') +
            '</div>' +
          '</form>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="reader-write-cancel-btn">取消</button>' +
          '<button type="submit" form="reader-write-modal-form" class="btn btn-primary" id="reader-write-next-btn">下一步：核对确认单</button>';
        return;
      }

      if (step === 'confirm' || step === 'submitting') {
        dom.writeModalTitle.textContent = busy ? '正在保存到本机 library.txt...' : '确认新增读者信息';
        dom.writeModalBody.innerHTML =
          '<dl class="slip-list">' +
            '<dt>姓名</dt><dd>' + esc(trimSpaces(f.name)) + '</dd>' +
            '<dt>手机号</dt><dd class="mono">' + esc(trimSpaces(f.phone)) + '</dd>' +
            '<dt>邮箱</dt><dd class="mono">' + esc(trimSpaces(f.email) || '未填写（留空）') + '</dd>' +
          '</dl>' +
          '<div class="modal-notice">确认后将交由本机 C++ 服务校验、分配真实读者编号并原子写入 library.txt；提交前取消不会保存任何资料。</div>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="reader-write-back-btn"' + (busy ? ' disabled' : '') + '>返回修改</button>' +
          '<button type="button" class="btn btn-primary" id="reader-write-confirm-submit-btn"' + (busy ? ' disabled' : '') + '>' +
            (busy ? '保存中...' : '确认保存') +
          '</button>';
        return;
      }

      if (step === 'ambiguous') {
        dom.writeModalTitle.textContent = '保存结果待核对';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-danger" style="margin-bottom:12px;">' +
            '<strong>' + esc(f.topError || '无法确认此次保存结果，请刷新列表核对。') + '</strong>' +
          '</div>' +
          '<dl class="slip-list">' +
            '<dt>核对姓名</dt><dd>' + esc(trimSpaces(f.name)) + '</dd>' +
            '<dt>核对手机</dt><dd class="mono">' + esc(trimSpaces(f.phone)) + '</dd>' +
          '</dl>' +
          '<p class="field-hint">请先刷新读者列表核实是否已生成对应条目，切勿盲目重复提交同一读者。</p>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="reader-write-close-btn">关闭</button>' +
          '<button type="button" class="btn btn-primary" id="reader-write-reconcile-btn">刷新读者列表核对</button>';
        return;
      }

      if (step === 'success' && f.result) {
        var r = f.result.reader;
        var noticeHtml = f.filterNotice
          ? '<div class="callout" style="margin-top:10px;">' + esc(f.filterNotice) + '</div>'
          : '';
        var warnHtml = f.refreshWarning
          ? '<div class="callout callout-warn" style="margin-top:10px;">' + esc(f.refreshWarning) + '</div>'
          : '';
        dom.writeModalTitle.textContent = '读者保存成功';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-ok" style="margin-bottom:12px;">' +
            '<strong>已写入本机 library.txt</strong> · 分配真实读者编号 <span class="mono">#' + esc(f.result.readerId) + '</span>' +
          '</div>' +
          '<dl class="slip-list">' +
            '<dt>读者编号</dt><dd class="mono">#' + esc(r.id) + '</dd>' +
            '<dt>姓名</dt><dd>' + esc(r.name) + '</dd>' +
            '<dt>手机号</dt><dd class="mono">' + esc(r.contact.phone) + '</dd>' +
            '<dt>邮箱</dt><dd class="mono">' + esc(r.contact.emailText) + '</dd>' +
          '</dl>' +
          noticeHtml +
          warnHtml;
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-primary" id="reader-write-close-btn">完成并查看详情</button>';
      }
    }

    function renderUpdateContactModal() {
      var f = readerModal.updateContact;
      var step = readerModal.step;
      var busy = step === 'submitting';
      dom.writeModalKicker.textContent = '本机真实数据 · 补录或修改联系方式';

      if (step === 'form') {
        var errs = f.fieldErrors || {};
        var topErrHtml = f.topError
          ? '<div class="callout callout-danger" style="margin-bottom:12px;">' + esc(f.topError) + '</div>'
          : '';
        var phoneHint = f.hasPhoneBefore
          ? '该读者已有手机号，不允许清空；可改为新的 11 位 1 开头 ASCII 数字。'
          : '该读者当前为“手机号待补齐”，可补录 11 位 1 开头数字，也可暂留空仅更新邮箱。';
        var legacyReadonlyRow = f.legacyContact
          ? '<div class="field-row">' +
              '<span class="field-label">旧联系资料（只读保留，不可覆盖）</span>' +
              '<div class="field-hint" style="color:var(--ink);font-weight:600;">' + esc(f.legacyContact) + '（旧联系资料，待核实）</div>' +
            '</div>'
          : '';

        dom.writeModalTitle.textContent = '修改联系方式 · #' + f.readerId;
        dom.writeModalBody.innerHTML =
          topErrHtml +
          '<form class="write-form-stack" id="reader-write-modal-form">' +
            '<div class="field-row">' +
              '<span class="field-label">读者身份（不可更改姓名或编号）</span>' +
              '<div class="field-hint" style="color:var(--ink);font-weight:600;">#' + esc(f.readerId) + ' · ' + esc(f.readerName) + '</div>' +
            '</div>' +
            legacyReadonlyRow +
            '<div class="field-row">' +
              '<label class="field-label" for="write-contact-phone">手机号</label>' +
              '<input id="write-contact-phone" class="text-input mono' + (errs.phone ? ' is-invalid' : '') + '" type="text" value="' + esc(f.phone) + '" placeholder="11 位 1 开头 ASCII 数字">' +
              '<span class="field-hint">' + esc(phoneHint) + '</span>' +
              (errs.phone ? '<div class="field-error">' + esc(errs.phone) + '</div>' : '') +
            '</div>' +
            '<div class="field-row">' +
              '<label class="field-label" for="write-contact-email">邮箱（可选，清空即删除邮箱）</label>' +
              '<input id="write-contact-email" class="text-input mono' + (errs.email ? ' is-invalid' : '') + '" type="text" value="' + esc(f.email) + '" placeholder="留空表示不登记／清空邮箱">' +
              (errs.email ? '<div class="field-error">' + esc(errs.email) + '</div>' : '') +
            '</div>' +
          '</form>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="reader-write-cancel-btn">取消</button>' +
          '<button type="submit" form="reader-write-modal-form" class="btn btn-primary" id="reader-write-next-btn">下一步：核对确认单</button>';
        return;
      }

      if (step === 'confirm' || step === 'submitting') {
        var nextPhone = trimSpaces(f.phone) || '保持为空（手机号待补齐）';
        var nextEmail = trimSpaces(f.email) || '未填写（清空）';
        dom.writeModalTitle.textContent = busy ? '正在提交联系方式修改...' : '确认修改读者联系方式';
        dom.writeModalBody.innerHTML =
          '<dl class="slip-list">' +
            '<dt>读者身份</dt><dd>#' + esc(f.readerId) + ' · ' + esc(f.readerName) + '</dd>' +
            '<dt>新手机号</dt><dd class="mono">' + esc(nextPhone) + '</dd>' +
            '<dt>新邮箱</dt><dd class="mono">' + esc(nextEmail) + '</dd>' +
          '</dl>' +
          '<div class="modal-notice">手机与邮箱将作为一个整体同时校验与保存，任一非法均整体拒绝；旧联系资料与全部借阅／续借／缴费历史保持不变。</div>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="reader-write-back-btn"' + (busy ? ' disabled' : '') + '>返回修改</button>' +
          '<button type="button" class="btn btn-primary" id="reader-write-confirm-submit-btn"' + (busy ? ' disabled' : '') + '>' +
            (busy ? '保存中...' : '确认保存') +
          '</button>';
        return;
      }

      if (step === 'ambiguous') {
        dom.writeModalTitle.textContent = '保存结果待核对';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-danger" style="margin-bottom:12px;">' +
            '<strong>' + esc(f.topError || '无法确认联系方式是否已保存，请刷新核对。') + '</strong>' +
          '</div>' +
          '<dl class="slip-list">' +
            '<dt>目标读者</dt><dd>#' + esc(f.readerId) + ' · ' + esc(f.readerName) + '</dd>' +
            '<dt>提交手机</dt><dd class="mono">' + esc(trimSpaces(f.phone) || '（空）') + '</dd>' +
          '</dl>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="reader-write-close-btn">关闭</button>' +
          '<button type="button" class="btn btn-primary" id="reader-write-reconcile-btn">刷新核对读者资料</button>';
        return;
      }

      if (step === 'success' && f.result) {
        var changed = Boolean(f.result.changed);
        var updated = f.result.reader;
        var warnContactHtml = f.refreshWarning
          ? '<div class="callout callout-warn" style="margin-top:10px;">' + esc(f.refreshWarning) + '</div>'
          : '';
        dom.writeModalTitle.textContent = changed ? '联系方式已保存' : '资料未发生变化';
        dom.writeModalBody.innerHTML =
          '<div class="callout ' + (changed ? 'callout-ok' : '') + '" style="margin-bottom:12px;">' +
            (changed
              ? ('<strong>已保存到本机 library.txt</strong> · 读者 <span class="mono">#' + esc(updated.id) + '</span> 联系资料已更新')
              : ('<strong>资料未变化</strong> · 与原记录完全一致，未重复写盘或改写文件')) +
          '</div>' +
          '<dl class="slip-list">' +
            '<dt>读者身份</dt><dd>#' + esc(updated.id) + ' · ' + esc(updated.name) + '</dd>' +
            '<dt>当前手机号</dt><dd class="mono">' + esc(updated.contact.phoneText) + '</dd>' +
            '<dt>当前邮箱</dt><dd class="mono">' + esc(updated.contact.emailText) + '</dd>' +
            (updated.contact.hasLegacy
              ? '<dt>旧联系资料</dt><dd>' + esc(updated.contact.legacyText) + '</dd>'
              : '') +
          '</dl>' +
          warnContactHtml;
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-primary" id="reader-write-close-btn">完成并查看详情</button>';
      }
    }

    function renderReaderModal() {
      if (!readerModal.open) return;
      if (readerModal.type === 'createReader') {
        renderCreateReaderModal();
        return;
      }
      if (readerModal.type === 'updateContact') {
        renderUpdateContactModal();
        return;
      }
      // 显式防御未知弹窗动作类型
      dom.writeModalTitle.textContent = '未知读者操作';
      dom.writeModalBody.innerHTML = '<div class="callout callout-danger">不支持的读者弹窗动作类型。</div>';
      dom.writeModalFooter.innerHTML = '<button type="button" class="btn btn-secondary" id="reader-write-close-btn">关闭</button>';
    }

    function validateAndProceed() {
      if (!readerModal.open || readerModal.step !== 'form') return;
      if (readerModal.type === 'createReader') {
        captureCreateReaderValues();
        var f = readerModal.createReader;
        f.fieldErrors = {};
        f.topError = '';
        if (!trimSpaces(f.name)) {
          f.fieldErrors.name = '姓名不能为空（不能只包含空格或全角空格）。';
        }
        if (!trimSpaces(f.phone)) {
          f.fieldErrors.phone = '新登记读者的手机号不能为空。';
        }
        if (Object.keys(f.fieldErrors).length > 0) {
          renderReaderModal();
          var errId = f.fieldErrors.name ? 'write-reader-name' : 'write-reader-phone';
          var focusEl = document.getElementById(errId);
          if (focusEl) focusEl.focus();
          return;
        }
        readerModal.step = 'confirm';
        renderReaderModal();
        var nextBtn = document.getElementById('reader-write-confirm-submit-btn');
        if (nextBtn) nextBtn.focus();
        return;
      }

      if (readerModal.type === 'updateContact') {
        captureUpdateContactValues();
        var uc = readerModal.updateContact;
        uc.fieldErrors = {};
        uc.topError = '';
        readerModal.step = 'confirm';
        renderReaderModal();
        var ucBtn = document.getElementById('reader-write-confirm-submit-btn');
        if (ucBtn) ucBtn.focus();
      }
    }

    function refreshAfterReaderSave(opts) {
      var targetReaderId = opts.targetReaderId;
      var modalType = opts.modalType;
      var reqSeq = opts.reqSeq;
      var stateObj = opts.stateObj;
      var warningText = opts.warningText;

      var expectedPostSaveSeq = ++readerState.postSaveSeq;
      var expectedSelectionSeq = ++readerState.selectionSeq;
      host.selectReaderEntity(targetReaderId);
      renderReaderModal();

      function isRefreshLifecycleCurrent() {
        return (
          expectedPostSaveSeq === readerState.postSaveSeq &&
          expectedSelectionSeq === readerState.selectionSeq &&
          isPageActive() &&
          host.getSelectedReaderId() === targetReaderId
        );
      }

      function reportRefreshWarning() {
        if (readerModal.open && readerModal.step === 'success' &&
            readerModal.type === modalType && reqSeq === readerModal.requestSeq) {
          stateObj.refreshWarning = warningText;
          renderReaderModal();
        }
      }

      return loadReaders({ clearDetail: false, refreshDetailIfOpen: false }).then(function (listRes) {
        if (!isRefreshLifecycleCurrent()) {
          return;
        }
        if (!listRes || !listRes.ok) {
          if (listRes && !listRes.aborted && !listRes.superseded) {
            reportRefreshWarning();
          }
          return;
        }
        return loadReaderDetail(targetReaderId).then(function (detailRes) {
          if (!isRefreshLifecycleCurrent()) {
            return;
          }
          if (!detailRes || (!detailRes.ok && !detailRes.aborted && !detailRes.superseded)) {
            reportRefreshWarning();
          }
        });
      });
    }

    function submitConfirmedReaderWrite() {
      if (!readerModal.open || readerModal.step !== 'confirm' || !httpApi) return;
      readerModal.step = 'submitting';
      var reqSeq = ++readerModal.requestSeq;
      renderReaderModal();

      if (readerModal.type === 'createReader') {
        var f = readerModal.createReader;
        f.topError = '';
        f.fieldErrors = {};
        f.filterNotice = '';
        f.refreshWarning = '';

        httpApi.createReader({
          name: f.name,
          phone: f.phone,
          email: f.email
        }, getWriteTimeoutOpt()).then(
          function (saved) {
            if (reqSeq !== readerModal.requestSeq || !readerModal.open || readerModal.type !== 'createReader') return;
            f.result = saved;
            readerModal.step = 'success';
            if (saved.asOf) {
              host.updateLocalDate(saved.asOf);
            }
            if (typeof host.markCrossPageDirty === 'function') {
              host.markCrossPageDirty({ circulation: true, fees: true, statistics: true });
            }
            if (readerState.filter !== 'all' || readerState.keyword !== '') {
              readerState.filter = 'all';
              readerState.keyword = '';
              f.filterNotice = '已切回“全部读者”并清空查找关键词，以便直接在列表中查看新录入读者 #' + saved.readerId + '。';
            }
            refreshAfterReaderSave({
              targetReaderId: saved.readerId,
              modalType: 'createReader',
              reqSeq: reqSeq,
              stateObj: f,
              warningText: '读者 #' + saved.readerId + ' 已成功保存，但自动刷新列表或详情时连接异常；请勿重复录入，稍后点击刷新查看即可。'
            });
            announce('读者新增成功，编号 #' + saved.readerId);
          },
          function (err) {
            if (reqSeq !== readerModal.requestSeq || !readerModal.open || readerModal.type !== 'createReader') return;
            if (err && err.isAmbiguousOutcome) {
              f.topError = err.message;
              readerModal.step = 'ambiguous';
              renderReaderModal();
              return;
            }
            f.fieldErrors = {};
            f.topError = '';
            var code = err ? err.code : '';
            var msg = (err && err.message) || '保存读者失败。';
            if (code === 'EmptyName' || code === 'InvalidName') f.fieldErrors.name = msg;
            else if (code === 'EmptyPhone' || code === 'InvalidPhone') f.fieldErrors.phone = msg;
            else if (code === 'InvalidEmail') f.fieldErrors.email = msg;
            else f.topError = (code ? (code + '：') : '') + msg;
            readerModal.step = 'form';
            renderReaderModal();
          }
        );
        return;
      }

      if (readerModal.type === 'updateContact') {
        var uc = readerModal.updateContact;
        uc.topError = '';
        uc.fieldErrors = {};
        uc.refreshWarning = '';

        httpApi.updateReaderContact(uc.readerId, {
          phone: uc.phone,
          email: uc.email
        }, getWriteTimeoutOpt()).then(
          function (saved) {
            if (reqSeq !== readerModal.requestSeq || !readerModal.open || readerModal.type !== 'updateContact') return;
            uc.result = saved;
            readerModal.step = 'success';
            if (saved.asOf) {
              host.updateLocalDate(saved.asOf);
            }
            if (saved.changed) {
              if (typeof host.markCrossPageDirty === 'function') {
                host.markCrossPageDirty({ circulation: true, fees: true, statistics: true });
              }
              refreshAfterReaderSave({
                targetReaderId: uc.readerId,
                modalType: 'updateContact',
                reqSeq: reqSeq,
                stateObj: uc,
                warningText: '读者 #' + uc.readerId + ' 的新联系方式已保存，但自动刷新页面列表或详情失败；请点击刷新查看最新数据，无需重复提交。'
              });
            } else {
              readerState.selectionSeq += 1;
              host.selectReaderEntity(uc.readerId);
              renderReaderModal();
            }
            announce(saved.changed ? ('读者 #' + uc.readerId + ' 联系方式已更新') : ('读者 #' + uc.readerId + ' 联系方式未变化'));
          },
          function (err) {
            if (reqSeq !== readerModal.requestSeq || !readerModal.open || readerModal.type !== 'updateContact') return;
            if (err && err.isAmbiguousOutcome) {
              uc.topError = err.message;
              readerModal.step = 'ambiguous';
              renderReaderModal();
              return;
            }
            uc.fieldErrors = {};
            uc.topError = '';
            var code = err ? err.code : '';
            var msg = (err && err.message) || '修改联系方式失败。';
            if (code === 'CannotClearPhone' || code === 'InvalidPhone') uc.fieldErrors.phone = msg;
            else if (code === 'InvalidEmail') uc.fieldErrors.email = msg;
            else uc.topError = (code ? (code + '：') : '') + msg;
            readerModal.step = 'form';
            renderReaderModal();
          }
        );
      }
    }

    function handleClick(target) {
      if (target.id === 'open-add-reader-btn') {
        openCreateReaderModal();
        return true;
      }
      if (target.id === 'refresh-readers-btn') {
        loadReaders({ clearDetail: false, refreshDetailIfOpen: true });
        return true;
      }
      if (target.id === 'retry-real-reader-detail-btn') {
        var rIdRetry = parseInt(target.getAttribute('data-reader-id'), 10);
        if (rIdRetry) loadReaderDetail(rIdRetry);
        return true;
      }
      if (target.id === 'open-edit-reader-contact-btn') {
        var targetId = parseInt(target.getAttribute('data-edit-reader-id'), 10);
        var readerObj = null;
        if (readerState.detailData && readerState.detailData.reader && readerState.detailData.reader.id === targetId) {
          readerObj = readerState.detailData.reader;
        } else if (readerState.listData && readerState.listData.items) {
          readerObj = readerState.listData.items.find(function (item) { return item.id === targetId; }) || null;
        }
        if (readerObj) {
          openUpdateContactModal(readerObj);
        }
        return true;
      }
      if (target.id === 'reader-write-cancel-btn' || target.id === 'reader-write-close-btn') {
        closeReaderModal(false);
        return true;
      }
      if (target.id === 'reader-write-back-btn') {
        if (readerModal.open && readerModal.step === 'confirm') {
          readerModal.step = 'form';
          renderReaderModal();
        }
        return true;
      }
      if (target.id === 'reader-write-confirm-submit-btn') {
        submitConfirmedReaderWrite();
        return true;
      }
      if (target.id === 'reader-write-reconcile-btn') {
        closeReaderModal(true);
        loadReaders({ clearDetail: false, refreshDetailIfOpen: true });
        return true;
      }
      if (target.id === 'clear-real-reader-search-btn') {
        readerState.keyword = '';
        loadReaders({ clearDetail: true });
        return true;
      }
      if (target.id === 'reset-real-reader-search-btn') {
        readerState.keyword = '';
        readerState.filter = 'all';
        loadReaders({ clearDetail: true });
        return true;
      }

      var filterBtn = target.closest('[data-real-reader-filter]');
      if (filterBtn) {
        readerState.filter = filterBtn.getAttribute('data-real-reader-filter') || 'all';
        loadReaders({ clearDetail: true });
        return true;
      }

      var selectBtn = target.closest('[data-real-select-reader]');
      if (selectBtn) {
        var rId = parseInt(selectBtn.getAttribute('data-real-select-reader'), 10);
        if (rId > 0) {
          readerState.selectionSeq += 1;
          host.selectReaderEntity(rId);
          loadReaderDetail(rId);
          announce('已打开读者 #' + rId + ' 详情');
        }
        return true;
      }
      return false;
    }

    function handleSubmit(target) {
      if (target.id === 'reader-write-modal-form') {
        validateAndProceed();
        return true;
      }
      if (target.id === 'real-reader-search-form') {
        var inputEl = document.getElementById('real-reader-search-input');
        readerState.keyword = inputEl ? inputEl.value : '';
        loadReaders({ clearDetail: true });
        return true;
      }
      return false;
    }

    var dirty = false;

    return {
      renderPage: renderReadersPage,
      renderDetailPanel: renderDetailPanel,
      loadReaders: function (opts) {
        dirty = false;
        return loadReaders(opts);
      },
      loadReaderDetail: loadReaderDetail,
      clearDetailState: clearDetailState,
      cancelPendingRequests: cancelPendingRequests,
      markDirty: function () { dirty = true; },
      resetForRestore: function () {
        cancelPendingRequests();
        clearDetailState();
        readerState.listData = null;
        readerState.error = null;
        dirty = true;
        if (isPageActive()) {
          loadReaders({ clearDetail: true });
        }
      },
      getCurrentDetailReader: function () {
        return (readerState.detailData && readerState.detailData.reader) ? readerState.detailData.reader : null;
      },
      openReaderPreset: function (readerId) {
        if (readerId > 0) {
          readerState.selectionSeq += 1;
          host.selectReaderEntity(readerId);
          loadReaderDetail(readerId);
        }
      },
      syncIfDirty: function () {
        if (!dirty) return null;
        dirty = false;
        return loadReaders({ clearDetail: false, refreshDetailIfOpen: true });
      },
      hasData: function () { return Boolean(readerState.listData); },
      isLoading: function () { return Boolean(readerState.loading); },
      hasNetworkError: function () {
        return Boolean(
          (readerState.error && readerState.error.isNetworkError) ||
          (readerState.detailError && readerState.detailError.isNetworkError)
        );
      },
      isInitBroken: function () {
        return Boolean(readerState.error && readerState.error.isInitError);
      },
      isModalOpen: function () { return Boolean(readerModal.open); },
      closeModal: closeReaderModal,
      handleClick: handleClick,
      handleSubmit: handleSubmit
    };
  }

  global.LibraryReadersView = {
    create: create
  };
})(window);
