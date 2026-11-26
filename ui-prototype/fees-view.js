(function (global) {
  'use strict';

  function trimSpaces(text) {
    return String(text == null ? '' : text).replace(/^\s+|\s+$/g, '');
  }

  function parsePositiveInt(text) {
    var trimmed = trimSpaces(text);
    if (!/^\d+$/.test(trimmed)) {
      return 0;
    }
    var n = Number(trimmed);
    if (!Number.isSafeInteger(n) || n <= 0 || n > 2147483647) {
      return 0;
    }
    return n;
  }

  function abortSafe(ctrl) {
    if (ctrl && typeof ctrl.abort === 'function') {
      try {
        ctrl.abort();
      } catch (_err) {
        // 忽略中止异常
      }
    }
  }

  function createAbort() {
    return typeof global.AbortController === 'function' ? new global.AbortController() : null;
  }

  function createFeesView(host) {
    var dom = host.dom;
    var httpApi = host.httpApi;
    var esc = host.esc;
    var badgeHtml = host.badgeHtml;
    var announce = host.announce;

    var feeState = {
      tab: 'detail', // 'detail' | 'unpaid'
      dirty: true,
      localDate: '',
      healthLoading: false,
      healthError: null,
      healthAbort: null,
      readerId: null,
      readerQuery: '',
      readerItem: null,
      detailSeq: 0,
      detailAbort: null,
      detailLoading: false,
      detailError: null,
      detailData: null,
      overviewSeq: 0,
      overviewAbort: null,
      overviewLoading: false,
      overviewError: null,
      overviewData: null,
      modal: {
        open: false,
        step: 'confirm', // 'confirm' | 'submitting' | 'success' | 'stale' | 'error' | 'ambiguous'
        snapshot: null,
        result: null,
        error: null,
        refreshWarning: ''
      },
      selectionSeq: 0,
      postSaveSeq: 0
    };

    var readerPicker = null;

    function destroyPickers() {
      if (readerPicker && typeof readerPicker.destroy === 'function') {
        readerPicker.destroy();
      }
      readerPicker = null;
    }

    function invalidateReaderDetail() {
      feeState.detailSeq += 1;
      abortSafe(feeState.detailAbort);
      feeState.detailAbort = null;
      feeState.detailLoading = false;
      feeState.detailError = null;
      feeState.detailData = null;
    }

    function invalidateOverview() {
      feeState.overviewSeq += 1;
      abortSafe(feeState.overviewAbort);
      feeState.overviewAbort = null;
      feeState.overviewLoading = false;
      feeState.overviewError = null;
    }

    function cancelPendingRequests() {
      feeState.detailSeq += 1;
      feeState.overviewSeq += 1;
      abortSafe(feeState.healthAbort);
      abortSafe(feeState.detailAbort);
      abortSafe(feeState.overviewAbort);
      feeState.healthAbort = null;
      feeState.detailAbort = null;
      feeState.overviewAbort = null;
      feeState.healthLoading = false;
      feeState.detailLoading = false;
      feeState.overviewLoading = false;
    }

    function markDirty() {
      feeState.dirty = true;
    }

    function notifyLocalDate(dateStr) {
      if (dateStr) {
        feeState.localDate = dateStr;
        var badge = document.getElementById('real-fee-date-badge');
        if (badge) {
          badge.textContent = '后台日期：' + dateStr;
        }
        if (typeof host.updateLocalDate === 'function') {
          host.updateLocalDate(dateStr);
        }
      }
    }

    function forceFullShellRender() {
      if (host.isPageActive()) {
        host.onStateChange();
      }
    }

    function updateUnpaidCountBadge() {
      if (!host.isPageActive()) return;
      var countEl = document.getElementById('real-fee-unpaid-count-badge');
      if (!countEl) return;
      if (feeState.overviewLoading) {
        countEl.textContent = '加载中…';
      } else if (feeState.overviewError || (feeState.overviewData && !feeState.overviewData.evaluationValid)) {
        countEl.textContent = '待核对';
      } else if (feeState.overviewData) {
        countEl.textContent = String(feeState.overviewData.unpaidReaderCount);
      } else {
        countEl.textContent = '—';
      }
    }

    function updateDetailSlot() {
      if (!host.isPageActive() || feeState.tab !== 'detail') return;
      var slot = document.getElementById('real-fee-detail-slot');
      if (slot) {
        slot.innerHTML = buildReaderFineDetailHtml();
      }
    }

    function updateUnpaidSlot() {
      updateUnpaidCountBadge();
      if (!host.isPageActive() || feeState.tab !== 'unpaid') return;
      var slot = document.getElementById('real-fee-unpaid-slot');
      if (slot) {
        slot.innerHTML = buildUnpaidOverviewHtml();
      }
    }

    function loadHealth() {
      var wasError = Boolean(feeState.healthError);
      if (!httpApi || host.getInitError()) {
        return Promise.resolve();
      }
      abortSafe(feeState.healthAbort);
      var ctrl = createAbort();
      feeState.healthAbort = ctrl;
      feeState.healthLoading = true;
      feeState.healthError = null;
      if (wasError) {
        forceFullShellRender();
      }

      return httpApi.getHealth({ signal: ctrl ? ctrl.signal : undefined }).then(function (data) {
        if (feeState.healthAbort !== ctrl) return;
        feeState.healthAbort = null;
        feeState.healthLoading = false;
        feeState.healthError = null;
        notifyLocalDate(data.localDate);
        if (wasError) {
          forceFullShellRender();
        }
      }).catch(function (err) {
        if (err && (err.aborted || err.code === 'RequestAborted')) return;
        if (feeState.healthAbort !== ctrl) return;
        feeState.healthAbort = null;
        feeState.healthLoading = false;
        feeState.healthError = err || { code: 'HealthFailed', message: '无法连接本机后台服务。' };
        forceFullShellRender();
      });
    }

    function fetchReaderFines(readerId) {
      invalidateReaderDetail();
      if (!httpApi || host.getInitError() || !(readerId > 0)) {
        updateDetailSlot();
        return Promise.resolve();
      }

      var seq = ++feeState.detailSeq;
      var ctrl = createAbort();
      feeState.detailAbort = ctrl;
      feeState.detailLoading = true;
      updateDetailSlot();

      return httpApi.getReaderFines(readerId, {
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (data) {
        if (seq !== feeState.detailSeq || feeState.readerId !== readerId) {
          return { ok: false, superseded: true };
        }
        feeState.detailAbort = null;
        feeState.detailLoading = false;
        feeState.detailError = null;
        feeState.detailData = data;
        notifyLocalDate(data.asOf);
        if (data.reader) {
          feeState.readerItem = data.reader;
          if (readerPicker && typeof readerPicker.syncSelectedItem === 'function') {
            readerPicker.syncSelectedItem(data.reader);
          }
        }
        updateDetailSlot();
        return { ok: true, data: data };
      }).catch(function (err) {
        if (err && (err.aborted || err.code === 'RequestAborted')) {
          return { ok: false, aborted: true };
        }
        if (seq !== feeState.detailSeq || feeState.readerId !== readerId) {
          return { ok: false, superseded: true };
        }
        feeState.detailAbort = null;
        feeState.detailLoading = false;
        feeState.detailData = null;
        feeState.detailError = err || { code: 'FineQueryFailed', message: '读取读者费用账单失败。' };
        updateDetailSlot();
        return { ok: false, error: feeState.detailError };
      });
    }

    function fetchUnpaidOverview() {
      invalidateOverview();
      if (!httpApi || host.getInitError()) {
        return Promise.resolve();
      }
      var seq = ++feeState.overviewSeq;
      var ctrl = createAbort();
      feeState.overviewAbort = ctrl;
      feeState.overviewLoading = true;
      updateUnpaidSlot();

      return httpApi.getUnpaidFinesOverview({
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (data) {
        if (seq !== feeState.overviewSeq) {
          return { ok: false, superseded: true };
        }
        feeState.overviewAbort = null;
        feeState.overviewLoading = false;
        feeState.overviewError = null;
        feeState.overviewData = data;
        notifyLocalDate(data.asOf);
        updateUnpaidSlot();
        return { ok: true, data: data };
      }).catch(function (err) {
        if (err && (err.aborted || err.code === 'RequestAborted')) {
          return { ok: false, aborted: true };
        }
        if (seq !== feeState.overviewSeq) {
          return { ok: false, superseded: true };
        }
        feeState.overviewAbort = null;
        feeState.overviewLoading = false;
        feeState.overviewError = err || { code: 'UnpaidOverviewFailed', message: '读取全库欠费名单失败。' };
        updateUnpaidSlot();
        return { ok: false, error: feeState.overviewError };
      });
    }

    function syncIfDirty() {
      if (host.getInitError()) return;
      if (!feeState.dirty && feeState.overviewData && feeState.localDate) {
        return;
      }
      feeState.dirty = false;
      loadHealth();
      fetchUnpaidOverview();
      if (feeState.readerId > 0) {
        fetchReaderFines(feeState.readerId);
      }
    }

    function openReaderPreset(readerId) {
      var id = parsePositiveInt(readerId);
      feeState.tab = 'detail';
      feeState.dirty = false;
      invalidateReaderDetail();
      if (id > 0) {
        feeState.readerId = id;
        feeState.readerItem = null;
        feeState.readerQuery = '#' + id;
        loadHealth();
        fetchReaderFines(id);
        fetchUnpaidOverview();
      } else {
        feeState.readerId = null;
        feeState.readerItem = null;
        feeState.readerQuery = '';
      }
    }

    function openUnpaidPreset() {
      feeState.tab = 'unpaid';
      feeState.dirty = true;
      invalidateOverview();
    }

    // ==================== 渲染辅助 ====================
    function fineLoanStatusBadge(item) {
      switch (item.fineStatus) {
        case 'AccruingUnpaid':
          return badgeHtml('danger', '未归还 · 持续计费中');
        case 'ReturnedUnpaid':
          return badgeHtml('warn', '已归还 · 待缴清欠费');
        case 'Settled':
          return badgeHtml('ok', '已结清');
        case 'ExemptLegacy':
          return badgeHtml('neutral', '启用前已归还，不追收');
        default:
          return badgeHtml('neutral', '未逾期');
      }
    }

    function buildReaderFineDetailHtml() {
      var fs = feeState;
      if (!(fs.readerId > 0)) {
        return '<p class="empty-hint" style="margin-top:14px;">请先搜索并明确选择一名真实读者，或在「全库欠费名单」点击任意读者查看账单与登记全额缴费。</p>';
      }
      if (fs.detailLoading) {
        return '<div class="callout callout-neutral" style="margin-top:14px;">正在从本机后台实时核算读者 #' + esc(fs.readerId) + ' 的费用账单与缴费历史…</div>';
      }
      if (fs.detailError) {
        var missingHint = fs.detailError.code === 'FileNotFound'
          ? '<div style="margin-top:8px;"><button type="button" class="btn btn-secondary btn-sm" data-jump-books-page="1">前往「图书与馆藏」新建首次书库</button></div>'
          : '';
        return (
          '<div class="callout callout-danger" style="margin-top:14px;">' +
            '<strong>' + esc(fs.detailError.code || 'FineQueryFailed') + '</strong><br>' +
            esc(fs.detailError.message || '读取读者费用明细失败。') +
            missingHint +
          '</div>'
        );
      }
      if (!fs.detailData) {
        return '';
      }

      var data = fs.detailData;
      var r = data.reader || {};
      var c = r.contact || {};
      var elig = r.eligibility || {};
      var sum = data.summary || {};

      var contactText = (c.hasPhone ? c.phoneText : '手机号待补齐') +
        (c.hasEmail ? (' · ' + c.email) : '') +
        (c.hasLegacy ? (' · 旧联系资料：' + c.legacyContact + '（待核实）') : '');

      var feeEligGreen = Boolean(
        data.evaluationValid &&
        elig.canBorrow &&
        elig.status === 'Ok' &&
        typeof elig.overdueCount === 'number' &&
        elig.overdueCount === 0 &&
        typeof elig.unpaidFineCents === 'number' &&
        elig.unpaidFineCents === 0
      );
      var feeEligCls = feeEligGreen
        ? 'callout-ok'
        : (elig.status === 'ReaderDisabled' ? 'callout-danger' : 'callout-warn');

      var identityCard =
        '<div class="panel-card" style="margin-top:14px;">' +
          '<div class="section-header">' +
            '<div>' +
              '<h4 class="section-title" style="margin:0;">读者 #' + esc(r.id) + ' ' + esc(r.name) + '</h4>' +
              '<div class="cell-sub">' + esc(contactText) + '</div>' +
            '</div>' +
            '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' +
              badgeHtml(feeEligGreen ? 'ok' : (data.evaluationValid ? (elig.status === 'ReaderDisabled' ? 'danger' : 'warn') : 'danger'),
                data.evaluationValid ? (feeEligGreen ? '资格正常' : (elig.status === 'ReaderDisabled' ? '已停用' : elig.status)) : '暂无法核算 / 待核对') +
              '<span class="badge badge-neutral mono">核算日期：' + esc(data.asOf) + '</span>' +
            '</div>' +
          '</div>' +
          (!data.evaluationValid
            ? '<div class="callout callout-danger" style="margin-top:10px;">' +
                '<strong>暂无法核算／待核对（' + esc(data.calculationStatus) + '）</strong><br>' +
                esc(data.errorMessage || '存在异常日期或溢出，禁止办理缴费，请核对历史记录或日期后再试。') +
                '<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">' +
                  '<button type="button" class="btn btn-secondary btn-sm" id="retry-real-fee-detail-btn">重新核算</button>' +
                  '<button type="button" class="btn btn-secondary btn-sm" data-jump-books-page="1">返回图书页</button>' +
                '</div>' +
              '</div>'
            : '<div class="kv-grid" style="margin-top:10px;">' +
                '<span class="kv-label">累计应计费用</span><span class="kv-value mono">' + esc(sum.totalAccruedYuan) + '</span>' +
                '<span class="kv-label">已登记缴费</span><span class="kv-value mono">' + esc(sum.totalPaidYuan) + '</span>' +
                '<span class="kv-label">当前未结清余额</span><span class="kv-value mono" style="font-weight:700;color:' + (httpApi.isPositiveCentsString(sum.totalUnpaidCentsStr) ? 'var(--danger-text)' : 'var(--ok-text)') + ';">' + esc(sum.totalUnpaidYuan) + '</span>' +
                '<span class="kv-label">当前逾期未还</span><span class="kv-value mono">' + esc(sum.overdueLoanCount) + ' 册（总在借 ' + esc(elig.activeCount) + ' / ' + esc(elig.maxActiveLoans) + ' 册）</span>' +
              '</div>' +
              '<div class="callout ' + feeEligCls + '" style="margin-top:10px;">' +
                esc(elig.reasonText) +
              '</div>') +
        '</div>';

      if (!data.evaluationValid) {
        return (
          identityCard +
          '<div class="panel-card" style="margin-top:14px;">' +
            '<div class="kv-grid">' +
              '<span class="kv-label">累计应计费用</span><span class="kv-value mono">待核对（暂无法核算）</span>' +
              '<span class="kv-label">已登记缴费</span><span class="kv-value mono">待核对（暂无法核算）</span>' +
              '<span class="kv-label">当前未结清余额</span><span class="kv-value mono">待核对（暂无法核算）</span>' +
              '<span class="kv-label">登记全额缴费</span><span class="kv-value">禁止登记（需先排查异常记录）</span>' +
            '</div>' +
          '</div>'
        );
      }

      var settleActionBar = data.canSettle
        ? '<div class="panel-card" style="margin-top:14px;border-color:var(--accent-border);">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">' +
              '<div>' +
                '<strong>截至 ' + esc(data.asOf) + ' 可登记全额结算：' + esc(sum.totalUnpaidYuan) + '</strong>' +
                '<div class="cell-sub">仅限全额缴清截至当日全部已产生未结清费用；管理员确认线下或扫码收款到账后点击登记写盘。</div>' +
              '</div>' +
              '<button type="button" class="btn btn-primary" id="open-real-settle-confirm-btn">登记全额缴费（' + esc(sum.totalUnpaidYuan) + '）</button>' +
            '</div>' +
          '</div>'
        : '<div class="callout callout-neutral" style="margin-top:14px;">' +
            '<strong>当前无未结清费用（¥0.00）</strong><br>' +
            '系统不创建 0 元缴费记录，也不消耗缴费编号。' +
            (sum.overdueLoanCount > 0 ? '请注意：读者当前仍有 ' + esc(sum.overdueLoanCount) + ' 册逾期未还图书，请前往「借还办理」归还。' : '') +
          '</div>';

      var items = data.items || [];
      var itemTableHtml = items.length === 0
        ? '<p class="empty-hint">该读者暂无产生过费用、在借或免追收历史记录。</p>'
        : '<div class="table-wrap">' +
            '<table class="data-table">' +
              '<thead><tr><th>借阅号</th><th>书名／馆藏号</th><th>应还／归还日</th><th>计费状态</th><th>逾期天数</th><th>应计</th><th>已缴</th><th>未结清</th></tr></thead>' +
              '<tbody>' +
                items.map(function (it) {
                  return (
                    '<tr>' +
                      '<td class="mono">#' + esc(it.loanId) + '</td>' +
                      '<td><strong>《' + esc(it.bookTitle) + '》</strong><div class="cell-sub mono">馆藏 #' + esc(it.copyId) + '</div></td>' +
                      '<td class="mono">' + esc(it.dueOn) + '<div class="cell-sub">' + (it.returnedOn ? ('已还 ' + esc(it.returnedOn)) : '尚未归还') + '</div></td>' +
                      '<td>' + fineLoanStatusBadge(it) + '</td>' +
                      '<td class="mono">' + esc(it.overdueDays) + ' 天</td>' +
                      '<td class="mono">' + esc(it.accruedYuan) + '</td>' +
                      '<td class="mono">' + esc(it.paidYuan) + '</td>' +
                      '<td class="mono" style="font-weight:600;color:' + (httpApi.isPositiveCentsString(it.unpaidCentsStr) ? 'var(--danger-text)' : 'var(--ink-secondary)') + ';">' + esc(it.unpaidYuan) + '</td>' +
                    '</tr>'
                  );
                }).join('') +
              '</tbody>' +
            '</table>' +
          '</div>';

      var payments = data.payments || [];
      var paymentListHtml = payments.length === 0
        ? '<p class="empty-hint">暂无已登记的缴费历史记录。</p>'
        : '<div class="table-wrap">' +
            '<table class="data-table">' +
              '<thead><tr><th>缴费编号</th><th>登记日期</th><th>实收总额</th><th>逐笔借阅分配（不可修改）</th></tr></thead>' +
              '<tbody>' +
                payments.map(function (p) {
                  var allocText = (p.allocations || []).map(function (a) {
                    return '借阅 #' + a.loanId + '：' + a.amountYuan;
                  }).join('；');
                  return (
                    '<tr>' +
                      '<td class="mono">#' + esc(p.paymentId) + '</td>' +
                      '<td class="mono">' + esc(p.paidOn) + '</td>' +
                      '<td class="mono"><strong>' + esc(p.totalYuan) + '</strong></td>' +
                      '<td class="mono">' + esc(allocText) + '</td>' +
                    '</tr>'
                  );
                }).join('') +
              '</tbody>' +
            '</table>' +
          '</div>';

      return (
        identityCard +
        settleActionBar +
        '<div class="panel-card" style="margin-top:14px;">' +
          '<div class="section-header">' +
            '<h4 class="section-title" style="margin:0;">逐笔借阅费用明细（共 ' + esc(items.length) + ' 笔）</h4>' +
            '<span class="section-meta">每册逾期每天 ¥0.10，不封顶；明细与上方汇总一致</span>' +
          '</div>' +
          itemTableHtml +
        '</div>' +
        '<div class="panel-card" style="margin-top:14px;">' +
          '<div class="section-header">' +
            '<h4 class="section-title" style="margin:0;">已登记缴费历史（共 ' + esc(payments.length) + ' 笔）</h4>' +
            '<span class="section-meta">只读历史凭据，一经登记永久保留且不可修改</span>' +
          '</div>' +
          paymentListHtml +
        '</div>'
      );
    }

    function buildUnpaidOverviewHtml() {
      var fs = feeState;
      if (fs.overviewLoading && !fs.overviewData) {
        return '<div class="callout callout-neutral" style="margin-top:14px;">正在从本机后台核算全库欠费未结清名单…</div>';
      }
      if (fs.overviewError) {
        return (
          '<div class="callout callout-danger" style="margin-top:14px;">' +
            '<strong>' + esc(fs.overviewError.code || 'UnpaidOverviewFailed') + '</strong><br>' +
            esc(fs.overviewError.message || '读取全库欠费名单失败。') +
          '</div>'
        );
      }
      if (!fs.overviewData) {
        return '';
      }
      var ov = fs.overviewData;
      if (!ov.evaluationValid) {
        return (
          '<div class="callout callout-danger" style="margin-top:14px;">' +
            '<strong>全库欠费名单暂无法完整核算（' + esc(ov.calculationStatus) + '）</strong><br>' +
            esc(ov.errorMessage || '存在晚于当前日期的记录或金额溢出，系统绝不伪装为空名单，请先排查数据日期。') +
          '</div>'
        );
      }

      var summaryBanner =
        '<div class="callout ' + (ov.unpaidReaderCount > 0 ? 'callout-warn' : 'callout-ok') + '" style="margin-top:12px;">' +
          '<strong>全库欠费汇总（截至 ' + esc(ov.asOf) + '）</strong> · ' +
          '未结清读者 <strong>' + esc(ov.unpaidReaderCount) + '</strong> 人 · 合计待缴 <strong>' + esc(ov.totalUnpaidYuan) + '</strong>' +
          '<div class="cell-sub" style="margin-top:4px;">按欠费金额降序、同金额按读者编号升序（包含书已全部归还但仍欠费的读者）；0 元但仍逾期的读者不列入欠费名单，名单为空不代表全库无逾期。</div>' +
        '</div>';

      if (ov.items.length === 0) {
        return (
          summaryBanner +
          '<div class="empty-box" style="margin-top:12px;">截至 ' + esc(ov.asOf) + '，全库没有未结清欠费读者（注：若需查看 0 元逾期未还全库名单，请等待「统计」总览接入）。</div>'
        );
      }

      var rows = ov.items.map(function (it) {
        var contactCol = (it.hasPhone ? esc(it.phone) : '<span class="badge badge-warn">手机号待补齐</span>') +
          (it.hasEmail ? ('<div class="cell-sub wrap-anywhere">' + esc(it.email) + '</div>') : '') +
          (it.hasLegacy ? ('<div class="cell-sub wrap-anywhere">旧资料：' + esc(it.legacyContact) + '</div>') : '');
        return (
          '<tr>' +
            '<td class="mono">#' + esc(it.readerId) + '</td>' +
            '<td><strong>' + esc(it.readerName) + '</strong></td>' +
            '<td>' + contactCol + '</td>' +
            '<td class="mono">' + esc(it.overdueCount) + ' 册</td>' +
            '<td class="mono" style="font-weight:700;color:var(--danger-text);">' + esc(it.unpaidYuan) + '</td>' +
            '<td><button type="button" class="btn btn-primary btn-sm" data-fee-select-unpaid-reader="' + esc(it.readerId) + '">查看账单并结算</button></td>' +
          '</tr>'
        );
      }).join('');

      return (
        summaryBanner +
        '<div class="table-wrap" style="margin-top:12px;">' +
          '<table class="data-table">' +
            '<thead><tr><th>编号</th><th>姓名</th><th>联系方式</th><th>当前逾期未还</th><th>未结清金额</th><th>操作</th></tr></thead>' +
            '<tbody>' + rows + '</tbody>' +
          '</table>' +
        '</div>'
      );
    }

    function buildDetailTabHtml() {
      return (
        '<div class="panel-card">' +
          '<div class="section-header">' +
            '<div>' +
              '<h3 class="section-title">读者费用查询与全额缴费登记</h3>' +
              '<div class="cell-sub">按读者编号或姓名明确选中后实时核算逐笔费用与缴费历史，仅允许登记截至当日全部未结清金额</div>' +
            '</div>' +
            '<span class="badge badge-ok">实盘结算</span>' +
          '</div>' +
          '<div style="margin-top:10px;"><div id="real-fee-reader-picker"></div></div>' +
          '<div id="real-fee-detail-slot">' + buildReaderFineDetailHtml() + '</div>' +
        '</div>'
      );
    }

    function buildUnpaidTabHtml() {
      return (
        '<div class="panel-card">' +
          '<div class="section-header">' +
            '<div>' +
              '<h3 class="section-title">全库欠费未结清名单</h3>' +
              '<div class="cell-sub">一名读者一行，供管理员线下联系催缴；点击后重新拉取实时账单才允许确认结算</div>' +
            '</div>' +
            '<span class="badge badge-ok">实盘汇总</span>' +
          '</div>' +
          '<div id="real-fee-unpaid-slot">' + buildUnpaidOverviewHtml() + '</div>' +
        '</div>'
      );
    }

    function mountReaderPicker() {
      if (!host.isPageActive() || feeState.tab !== 'detail') return;
      if (host.getInitError() || feeState.healthError) return;
      var el = document.getElementById('real-fee-reader-picker');
      if (!el || !global.LibraryReaderPicker) return;

      readerPicker = global.LibraryReaderPicker.create({
        mountEl: el,
        inputId: 'real-fee-reader-input',
        listId: 'real-fee-reader-listbox',
        clearBtnId: 'real-fee-reader-clear-btn',
        statusId: 'real-fee-reader-status',
        mode: 'fee',
        labelText: '搜索并明确选择读者（支持中文／英文姓名或读者编号）',
        placeholder: '输入读者编号或姓名关键词；同名读者以 #编号 与手机尾号区分',
        emptySelectText: '不默认选中首位读者；请输入姓名／编号或点击输入框选择，也可切换到「全库欠费名单」点击进入。',
        initialReaderId: feeState.readerId,
        initialQuery: feeState.readerQuery,
        initialItem: feeState.readerItem,
        asyncSearch: function (kw, done) {
          httpApi.listReaders({ keyword: kw, filter: 'all' }).then(function (data) {
            done(null, data.items || []);
          }).catch(function (err) {
            done(err);
          });
        },
        onQueryChange: function (q) {
          feeState.readerQuery = q;
        },
        onSelectionChange: function (selectedId, item) {
          feeState.selectionSeq += 1;
          feeState.readerId = selectedId;
          feeState.readerItem = item || null;
          if (!selectedId) {
            // 保持正在输入的文字与 DOM 节点，绝不重建选择器或清空 query
            invalidateReaderDetail();
            updateDetailSlot();
            return;
          }
          feeState.readerQuery = item ? ('#' + item.id + ' ' + item.name) : ('#' + selectedId);
          fetchReaderFines(selectedId);
        }
      });
    }

    function renderPage() {
      destroyPickers();
      var initErr = host.getInitError();
      var activeErr = feeState.healthError || initErr;
      if (activeErr) {
        var missingNotice = activeErr.code === 'FileNotFound'
          ? '<div style="margin-top:12px;display:flex;gap:10px;flex-wrap:wrap;align-items:center;">' +
              '<button type="button" class="btn btn-secondary btn-sm" data-jump-books-page="1">前往「图书与馆藏」新建首次书库</button>' +
              '<span class="field-hint">费用页不会在缺库时自动建空库。</span>' +
            '</div>'
          : '';
        var corruptNotice = activeErr.code === 'InvalidDataFile'
          ? '<p style="margin:10px 0 0;font-size:12.5px;color:var(--danger-text);font-weight:600;">数据文件损坏或未通过校验时，系统不会按空库覆盖或创建缴费记录，请修复后再重试。</p>'
          : '';
        dom.contentPane.innerHTML =
          '<div class="panel-card">' +
            '<div class="section-header">' +
              '<h3 class="section-title">本机费用工作台初始化失败</h3>' +
              '<button type="button" class="btn btn-primary btn-sm" id="retry-real-fee-health-btn">重试连接</button>' +
            '</div>' +
            '<div class="callout callout-danger">' +
              '<strong>' + esc(activeErr.code || 'InitFailed') + '</strong><br>' +
              esc(activeErr.message || '请通过 library_web.exe 打开本地服务。') +
            '</div>' +
            missingNotice +
            corruptNotice +
          '</div>';
        return;
      }

      var unpaidBadgeVal = feeState.overviewLoading
        ? '加载中…'
        : ((feeState.overviewError || (feeState.overviewData && !feeState.overviewData.evaluationValid))
            ? '待核对'
            : (feeState.overviewData ? String(feeState.overviewData.unpaidReaderCount) : '—'));

      var tabBar =
        '<div class="panel-card" style="margin-bottom:14px;">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">' +
            '<div role="tablist" aria-label="费用业务子视图" style="display:flex;gap:8px;flex-wrap:wrap;">' +
              '<button type="button" role="tab" aria-selected="' + (feeState.tab === 'detail' ? 'true' : 'false') + '" class="btn ' + (feeState.tab === 'detail' ? 'btn-primary' : 'btn-secondary') + '" data-fee-tab="detail">读者费用与结算</button>' +
              '<button type="button" role="tab" aria-selected="' + (feeState.tab === 'unpaid' ? 'true' : 'false') + '" class="btn ' + (feeState.tab === 'unpaid' ? 'btn-primary' : 'btn-secondary') + '" data-fee-tab="unpaid">全库欠费名单（<span id="real-fee-unpaid-count-badge">' + esc(unpaidBadgeVal) + '</span>）</button>' +
            '</div>' +
            '<div style="display:flex;gap:8px;align-items:center;">' +
              '<span id="real-fee-date-badge" class="badge badge-neutral mono">后台日期：' + esc(feeState.localDate || '待核对') + '</span>' +
              '<button type="button" class="btn btn-secondary btn-sm" id="refresh-real-fees-btn">刷新账单与名单</button>' +
            '</div>' +
          '</div>' +
        '</div>';

      dom.contentPane.innerHTML = tabBar + (feeState.tab === 'detail' ? buildDetailTabHtml() : buildUnpaidTabHtml());
      mountReaderPicker();
    }

    // ==================== 全额缴费确认弹窗 ====================
    function describePostSettleEligibility(result) {
      var readerElig = (result && result.reader && result.reader.eligibility) ? result.reader.eligibility : null;
      var summaryValid = Boolean(result && result.fineSummaryValid);
      if (!summaryValid || !readerElig || !readerElig.evaluationValid) {
        return {
          tone: 'warn',
          title: '缴费已保存 · 借阅资格暂无法判定',
          message: '本次付款已永久登记，但后续核算或借阅资格存在异常记录（待核对），核实前暂不恢复新借书或续借。'
        };
      }
      var status = readerElig.status;
      var active = readerElig.activeCount || 0;
      var maxLoans = readerElig.maxActiveLoans || 3;
      var overdue = readerElig.overdueCount || 0;
      if (status === 'Ok') {
        return {
          tone: 'ok',
          title: '已结清且无逾期未还／未借满（资格已恢复）',
          message: '截至 ' + esc(result.paidOn) + ' 全部未结清费用已缴清（¥0.00），当前在借 ' + active + ' / ' + maxLoans + ' 册，无逾期未还，可正常办理借书与续借。'
        };
      }
      if (status === 'HasOverdue') {
        return {
          tone: 'warn',
          title: '已结清截至今日费用 · 仍有 ' + overdue + ' 册逾期未还',
          message: '截至 ' + esc(result.paidOn) + ' 已产生费用已结清（¥0.00），但因仍有 ' + overdue + ' 册逾期未还图书，归还前仍限制借书与续借，且未还书籍次日起可能继续产生新费用。'
        };
      }
      if (status === 'LimitReached') {
        return {
          tone: 'warn',
          title: '费用已结清且无逾期 · 当前已借满上限',
          message: '截至 ' + esc(result.paidOn) + ' 欠费已结清（¥0.00）且无逾期未还，但读者当前在借已满上限（' + active + ' / ' + maxLoans + ' 册），请先归还一册后再借。'
        };
      }
      if (status === 'ReaderDisabled') {
        return {
          tone: 'warn',
          title: '欠费已结清 · 当前读者已停用',
          message: readerElig.reasonText || ('截至 ' + esc(result.paidOn) + ' 欠费已缴清，但该读者已被管理员停用，重新启用前暂不可借新书或续借。')
        };
      }
      return {
        tone: 'warn',
        title: '缴费已登记 · 当前资格：' + status,
        message: readerElig.reasonText || '请核对读者最新借阅资格。'
      };
    }

    function setWriteDialogHasQr(hasQr) {
      if (!dom.writeModalBackdrop || typeof dom.writeModalBackdrop.querySelector !== 'function') return;
      var dlg = dom.writeModalBackdrop.querySelector('.modal-dialog');
      if (dlg && dlg.classList) {
        dlg.classList.toggle('has-qr', Boolean(hasQr));
      }
    }

    function renderModal() {
      var m = feeState.modal;
      if (!m.open || !dom.writeModalBackdrop) return;
      var s = m.snapshot || {};
      setWriteDialogHasQr(m.step === 'confirm');

      if (m.step === 'submitting') {
        dom.writeModalKicker.className = 'badge badge-warn';
        dom.writeModalKicker.textContent = '正在登记缴费并写入 library.txt';
        dom.writeModalTitle.textContent = '全额缴费登记 · 保存中';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-neutral">' +
            '<strong>正在校验后台最新金额并创建不可修改缴费记录…</strong><br>' +
            '保存完成前已禁用按钮，绝不重复提交。' +
          '</div>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-primary" disabled>保存写入中…</button>';
        return;
      }

      if (m.step === 'success') {
        var r = m.result || {};
        var eligInfo = describePostSettleEligibility(r);
        var allocRows = (r.payment && r.payment.allocations ? r.payment.allocations : []).map(function (a) {
          return '<li>借阅 #' + esc(a.loanId) + '：<span class="mono">' + esc(a.amountYuan) + '</span></li>';
        }).join('');
        var refreshWarnHtml = m.refreshWarning
          ? '<div class="callout callout-warn" style="margin-top:10px;">' + esc(m.refreshWarning) + '</div>'
          : '';
        dom.writeModalKicker.className = 'badge badge-ok';
        dom.writeModalKicker.textContent = '缴费登记成功（已持久化）';
        dom.writeModalTitle.textContent = '登记成功 · 缴费 #' + r.paymentId;
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-ok" style="margin-bottom:12px;">' +
            '<strong>已创建不可修改缴费记录并保存至 library.txt</strong><br>' +
            '读者 #' + esc(s.readerId) + ' ' + esc(s.readerName) + ' · 登记日期 ' + esc(r.paidOn) + ' · 实收总额 <strong class="mono">' + esc(r.totalYuan) + '</strong>。' +
          '</div>' +
          '<div class="kv-grid">' +
            '<span class="kv-label">缴费编号</span><span class="kv-value mono">#' + esc(r.paymentId) + '</span>' +
            '<span class="kv-label">登记日期</span><span class="kv-value mono">' + esc(r.paidOn) + '</span>' +
            '<span class="kv-label">实收总额</span><span class="kv-value mono">' + esc(r.totalYuan) + '</span>' +
          '</div>' +
          '<div style="margin-top:10px;"><strong>逐笔分配明细（总和等于实收总额）：</strong><ul style="margin:6px 0 0 18px;padding:0;">' + allocRows + '</ul></div>' +
          '<div class="callout callout-' + eligInfo.tone + '" style="margin-top:12px;">' +
            '<strong>' + esc(eligInfo.title) + '</strong><br>' +
            eligInfo.message +
          '</div>' +
          refreshWarnHtml;
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-primary" id="fee-modal-done-btn">完成</button>';
        return;
      }

      if (m.step === 'stale') {
        var stErr = m.error || {};
        dom.writeModalKicker.className = 'badge badge-warn';
        dom.writeModalKicker.textContent = '金额或日期已变化（409 StaleConfirmation）';
        dom.writeModalTitle.textContent = '确认单已失效，登记未保存';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-warn">' +
            '<strong>' + esc(stErr.code || 'StaleConfirmation') + '</strong><br>' +
            esc(stErr.message || '后台日期或待缴金额已发生变化，本次结算未写入。') +
          '</div>' +
          '<p class="field-hint" style="margin-top:10px;">系统绝不代为确认新金额或重发提交；请点击下方按钮重新核算最新账单后再决定是否登记。</p>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="fee-modal-cancel-btn">关闭</button>' +
          '<button type="button" class="btn btn-primary" id="fee-modal-refresh-stale-btn">刷新最新账单再核对</button>';
        return;
      }

      if (m.step === 'ambiguous') {
        var ambErr = m.error || {};
        dom.writeModalKicker.className = 'badge badge-warn';
        dom.writeModalKicker.textContent = '结果待核对（禁止自动重试）';
        dom.writeModalTitle.textContent = '缴费登记超时或连接中断';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-warn">' +
            '<strong>' + esc(ambErr.code || 'WriteTimeout') + '</strong><br>' +
            esc(ambErr.message || '写请求超时或连接中断，无法确认本次登记是否已写入磁盘。') +
          '</div>' +
          '<div class="kv-grid" style="margin-top:10px;">' +
            '<span class="kv-label">目标读者</span><span class="kv-value">#' + esc(s.readerId) + ' ' + esc(s.readerName) + '</span>' +
            '<span class="kv-label">核对日期</span><span class="kv-value mono">' + esc(s.expectedAsOf) + '</span>' +
            '<span class="kv-label">待核对金额</span><span class="kv-value mono">' + esc(s.totalYuan) + '</span>' +
          '</div>' +
          '<p class="field-hint" style="margin-top:10px;">为防止生成重复第二笔缴费，系统不会自动重发 POST；请先刷新查看缴费历史与余额确认。</p>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="fee-modal-cancel-btn">关闭</button>' +
          '<button type="button" class="btn btn-primary" id="fee-modal-refresh-stale-btn">刷新核对历史与余额</button>';
        return;
      }

      if (m.step === 'error') {
        var err = m.error || {};
        dom.writeModalKicker.className = 'badge badge-danger';
        dom.writeModalKicker.textContent = '登记未保存';
        dom.writeModalTitle.textContent = '未能登记缴费 · 账目未修改';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-danger">' +
            '<strong>' + esc(err.code || 'PaymentRejected') + ' · 登记未保存</strong><br>' +
            esc(err.message || '后台保存失败或规则不允许本次结算，未创建任何缴费记录。') +
          '</div>' +
          '<p class="field-hint" style="margin-top:10px;">请注意：本系统只记录管理员在本地确认的账务事实，无法代您判断现实中是否已向读者收取钱款；请先核对线下收款与最新余额后再试。</p>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="fee-modal-cancel-btn">关闭</button>' +
          '<button type="button" class="btn btn-primary" id="fee-modal-refresh-stale-btn">刷新核对最新账单</button>';
        return;
      }

      // confirm step
      var allocHtml = (s.unpaidItems || []).map(function (it) {
        return '<li>借阅 #' + esc(it.loanId) + '（《' + esc(it.bookTitle) + '》）：<span class="mono">' + esc(it.unpaidYuan) + '</span></li>';
      }).join('');

      dom.writeModalKicker.className = 'badge badge-ok';
      dom.writeModalKicker.textContent = '核对无误后登记 · ' + esc(s.expectedAsOf);
      dom.writeModalTitle.textContent = '确认已收款，登记全额缴费';
      dom.writeModalBody.innerHTML =
        '<div class="modal-preview-grid has-qr">' +
          '<div>' +
            '<div class="kv-grid">' +
              '<span class="kv-label">借阅读者</span><span class="kv-value">#' + esc(s.readerId) + ' ' + esc(s.readerName) + '</span>' +
              '<span class="kv-label">后台核算日期</span><span class="kv-value mono">' + esc(s.expectedAsOf) + '</span>' +
              '<span class="kv-label">全额结算金额</span><span class="kv-value mono" style="font-size:16px;font-weight:700;color:var(--danger-text);">' + esc(s.totalYuan) + '</span>' +
            '</div>' +
            '<div style="margin-top:10px;"><strong>本次将全额结清以下借阅分配：</strong><ul style="margin:6px 0 0 18px;padding:0;">' + allocHtml + '</ul></div>' +
            '<div class="callout callout-neutral" style="margin-top:10px;">' +
              '请管理员核实已线下或通过合规渠道收到足额款项，再点击右下角 <strong>“已收款，登记结算”</strong> 写入本机文件。取消不会创建任何记录。' +
            '</div>' +
          '</div>' +
          '<div class="modal-qr-card" id="real-fee-demo-qr-card">' +
            '<span class="badge badge-warn" style="margin-bottom:6px;">演示二维码，不可付款</span>' +
            '<div class="modal-qr-meta mono" style="font-size:14px;color:var(--danger-text);">应收 ' + esc(s.totalYuan) + '</div>' +
            '<img class="modal-qr-img" src="assets/demo-payment-qr.svg" alt="演示收款二维码（不可付款）">' +
            '<p class="modal-qr-caption">仅作界面示意展示；扫码不会扣款或触发自动登记，须点击下方按钮才写入记录。</p>' +
          '</div>' +
        '</div>';
      dom.writeModalFooter.innerHTML =
        '<button type="button" class="btn btn-secondary" id="fee-modal-cancel-btn">取消</button>' +
        '<button type="button" class="btn btn-primary" id="fee-modal-submit-btn">已收款，登记结算</button>';
    }

    function openSettleConfirmModal() {
      var data = feeState.detailData;
      if (!data || !data.evaluationValid || !data.canSettle) return;
      var sum = data.summary || {};
      if (!httpApi.isPositiveCentsString(sum.totalUnpaidCentsStr)) return;

      var unpaidItems = (data.items || []).filter(function (it) {
        return httpApi.isPositiveCentsString(it.unpaidCentsStr);
      });

      feeState.modal = {
        open: true,
        step: 'confirm',
        snapshot: {
          readerId: data.reader.id,
          readerName: data.reader.name,
          expectedAsOf: data.asOf,
          expectedTotalUnpaidCents: sum.totalUnpaidCentsStr,
          totalYuan: sum.totalUnpaidYuan,
          unpaidItems: unpaidItems
        },
        result: null,
        error: null,
        refreshWarning: ''
      };
      renderModal();
      host.showSharedModal();
    }

    function closeModal(force) {
      if (!feeState.modal.open) return;
      if (!force && feeState.modal.step === 'submitting') return;
      feeState.modal = {
        open: false,
        step: 'confirm',
        snapshot: null,
        result: null,
        error: null,
        refreshWarning: ''
      };
      setWriteDialogHasQr(false);
      host.hideSharedModal();
    }

    function getWriteTimeoutOpt() {
      if (typeof global.__LIBRARY_WRITE_TIMEOUT_MS__ === 'number' &&
          isFinite(global.__LIBRARY_WRITE_TIMEOUT_MS__) &&
          global.__LIBRARY_WRITE_TIMEOUT_MS__ > 0) {
        return { timeoutMs: global.__LIBRARY_WRITE_TIMEOUT_MS__ };
      }
      return undefined;
    }

    function submitSettleModal() {
      var m = feeState.modal;
      if (!m.open || m.step !== 'confirm') return;
      var s = m.snapshot;
      if (!s) return;

      m.step = 'submitting';
      m.error = null;
      m.refreshWarning = '';
      renderModal();

      var saveSeq = ++feeState.postSaveSeq;
      return httpApi.settleReaderFines(s.readerId, {
        expectedAsOf: s.expectedAsOf,
        expectedTotalUnpaidCents: s.expectedTotalUnpaidCents
      }, getWriteTimeoutOpt()).then(function (result) {
        if (!feeState.modal.open || feeState.modal.snapshot !== s) return;
        feeState.modal.step = 'success';
        feeState.modal.result = result;
        feeState.modal.error = null;
        notifyLocalDate(result.asOf);
        if (typeof host.markCrossPageDirty === 'function') {
          host.markCrossPageDirty({ readers: true, circulation: true, statistics: true });
        }
        renderModal();
        announce('全额缴费登记成功，编号 #' + result.paymentId);

        // 后台刷新当前读者账单与全库欠费名单；即使刷新失败也绝不推翻已成功的回执与 paymentId
        if (feeState.readerId === s.readerId) {
          fetchReaderFines(s.readerId).then(function (r) {
            if (r && !r.ok && !r.aborted && !r.superseded &&
                saveSeq === feeState.postSaveSeq &&
                feeState.modal.open && feeState.modal.step === 'success' && feeState.modal.snapshot === s) {
              feeState.modal.refreshWarning = '缴费已成功写入磁盘（编号 #' + result.paymentId + '），但后续刷新账单失败：' +
                ((r.error && r.error.message) || '请手动刷新查看') + '。请勿重复登记结算。';
              renderModal();
            }
          });
        }
        fetchUnpaidOverview();
      }).catch(function (err) {
        if (!feeState.modal.open || feeState.modal.snapshot !== s) return;
        var code = err && err.code ? err.code : 'PaymentFailed';
        if (code === 'StaleConfirmation') {
          feeState.modal.step = 'stale';
        } else if (code === 'WriteTimeout' || code === 'NetworkUncertain') {
          feeState.modal.step = 'ambiguous';
        } else {
          feeState.modal.step = 'error';
        }
        feeState.modal.error = err || { code: code, message: '缴费登记未完成。' };
        renderModal();
      });
    }

    function handleClick(target) {
      if (!target) return false;

      if (target.id === 'fee-modal-cancel-btn' || target.id === 'fee-modal-done-btn') {
        closeModal(false);
        return true;
      }
      if (target.id === 'fee-modal-submit-btn') {
        submitSettleModal();
        return true;
      }
      if (target.id === 'fee-modal-refresh-stale-btn') {
        var targetReader = (feeState.modal.snapshot && feeState.modal.snapshot.readerId) || feeState.readerId;
        closeModal(true);
        loadHealth();
        fetchUnpaidOverview();
        if (targetReader > 0 && feeState.readerId === targetReader) {
          fetchReaderFines(targetReader);
        }
        return true;
      }

      if (!host.isPageActive()) {
        return false;
      }

      if (target.id === 'retry-real-fee-health-btn' || target.id === 'refresh-real-fees-btn') {
        feeState.dirty = true;
        syncIfDirty();
        return true;
      }

      if (target.id === 'retry-real-fee-detail-btn') {
        if (feeState.readerId > 0) {
          fetchReaderFines(feeState.readerId);
        }
        return true;
      }

      if (target.id === 'open-real-settle-confirm-btn') {
        openSettleConfirmModal();
        return true;
      }

      var feeTabBtn = target.closest('[data-fee-tab]');
      if (feeTabBtn) {
        var nextTab = feeTabBtn.getAttribute('data-fee-tab');
        if (nextTab === 'detail' || nextTab === 'unpaid') {
          feeState.tab = nextTab;
          forceFullShellRender();
          if (nextTab === 'unpaid' && !feeState.overviewData && !feeState.overviewLoading) {
            fetchUnpaidOverview();
          }
        }
        return true;
      }

      var pickUnpaidBtn = target.closest('[data-fee-select-unpaid-reader]');
      if (pickUnpaidBtn) {
        var pickedId = parsePositiveInt(pickUnpaidBtn.getAttribute('data-fee-select-unpaid-reader'));
        if (pickedId > 0) {
          feeState.tab = 'detail';
          feeState.readerId = pickedId;
          feeState.readerItem = null;
          feeState.readerQuery = '#' + pickedId;
          invalidateReaderDetail();
          forceFullShellRender();
          fetchReaderFines(pickedId);
          announce('已切换到读者 #' + pickedId + ' 费用账单');
        }
        return true;
      }

      return false;
    }

    return {
      renderPage: renderPage,
      handleClick: handleClick,
      destroyPickers: destroyPickers,
      cancelPendingRequests: cancelPendingRequests,
      markDirty: markDirty,
      syncIfDirty: syncIfDirty,
      loadHealth: loadHealth,
      resetForRestore: function () {
        cancelPendingRequests();
        feeState.readerId = 0;
        feeState.readerItem = null;
        feeState.readerQuery = '';
        feeState.detailData = null;
        feeState.detailError = null;
        feeState.overviewData = null;
        feeState.overviewError = null;
        feeState.dirty = true;
        if (host.isPageActive()) {
          loadHealth();
          syncIfDirty();
        }
      },
      openReaderPreset: openReaderPreset,
      openUnpaidPreset: openUnpaidPreset,
      isModalOpen: function () { return Boolean(feeState.modal.open); },
      closeModal: closeModal,
      getStateSnapshot: function () {
        return {
          tab: feeState.tab,
          dirty: feeState.dirty,
          localDate: feeState.localDate,
          readerId: feeState.readerId,
          readerQuery: feeState.readerQuery,
          modalOpen: feeState.modal.open,
          modalStep: feeState.modal.step
        };
      }
    };
  }

  global.LibraryFeesView = {
    create: createFeesView
  };
})(window);
