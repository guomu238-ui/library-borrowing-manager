(function (global) {
  'use strict';

  function abortSafe(ctrl) {
    if (ctrl && typeof ctrl.abort === 'function') {
      try {
        ctrl.abort();
      } catch (_err) {
        // 忽略取消异常
      }
    }
  }

  function createAbort() {
    return typeof global.AbortController === 'function' ? new global.AbortController() : null;
  }

  function createHistoryView(host) {
    var dom = host.dom;
    var httpApi = host.httpApi;
    var esc = host.esc;
    var badgeHtml = host.badgeHtml;
    var announce = host.announce;

    var activePicker = null;
    var histState = {
      targetType: 'reader', // 'reader' | 'book' | 'copy'
      readerId: 0,
      readerQuery: '',
      readerItem: null,
      bookId: 0,
      bookQuery: '',
      bookItem: null,
      copyIdInput: '',
      copyId: 0,
      stateFilter: 'all', // 'all' | 'Active' | 'Overdue' | 'Returned'
      dirty: false,
      reqSeq: 0,
      abortCtrl: null,
      loading: false,
      error: null,
      data: null,
      lastScopeKey: ''
    };

    function destroyPickers() {
      if (activePicker && typeof activePicker.destroy === 'function') {
        activePicker.destroy();
      }
      activePicker = null;
    }

    function cancelPendingRequests() {
      histState.reqSeq += 1;
      abortSafe(histState.abortCtrl);
      histState.abortCtrl = null;
      histState.loading = false;
    }

    function markDirty() {
      histState.dirty = true;
    }

    function resetForRestore() {
      cancelPendingRequests();
      histState.readerId = 0;
      histState.readerQuery = '';
      histState.readerItem = null;
      histState.bookId = 0;
      histState.bookQuery = '';
      histState.bookItem = null;
      histState.copyIdInput = '';
      histState.copyId = 0;
      histState.error = null;
      histState.data = null;
      histState.lastScopeKey = '';
      histState.dirty = false;
      if (host.isPageActive()) {
        host.onStateChange();
      }
    }

    function currentTargetId() {
      if (histState.targetType === 'reader') return histState.readerId;
      if (histState.targetType === 'book') return histState.bookId;
      return histState.copyId;
    }

    function loadHistory(opts) {
      var o = opts || {};
      var tid = currentTargetId();
      if (!httpApi || host.getInitError() || !(tid > 0)) {
        histState.loading = false;
        histState.error = null;
        if (o.clearOld) histState.data = null;
        updateBodySlot();
        return Promise.resolve({ ok: false });
      }

      cancelPendingRequests();
      var seq = ++histState.reqSeq;
      var ctrl = createAbort();
      histState.abortCtrl = ctrl;
      histState.loading = true;
      histState.error = null;
      var reqType = histState.targetType;
      var reqId = tid;
      if (o.clearOld) histState.data = null;
      updateBodySlot();

      var promise;
      if (reqType === 'reader') {
        promise = httpApi.getReaderHistory(reqId, { signal: ctrl ? ctrl.signal : undefined });
      } else if (reqType === 'book') {
        promise = httpApi.getBookHistory(reqId, { signal: ctrl ? ctrl.signal : undefined });
      } else {
        promise = httpApi.getCopyHistory(reqId, { signal: ctrl ? ctrl.signal : undefined });
      }

      return promise.then(
        function (data) {
          if (seq !== histState.reqSeq || !host.isPageActive()) {
            return { ok: false, superseded: true };
          }
          histState.abortCtrl = null;
          histState.loading = false;
          histState.dirty = false;
          histState.error = null;
          histState.data = { targetType: reqType, targetId: reqId, payload: data };
          histState.lastScopeKey = reqType + ':' + reqId;
          if (data && data.asOf && typeof host.updateLocalDate === 'function') {
            host.updateLocalDate(data.asOf);
          }
          if (reqType === 'reader' && data && data.reader) {
            histState.readerItem = data.reader;
            if (activePicker && typeof activePicker.syncSelectedItem === 'function') {
              activePicker.syncSelectedItem(data.reader);
            }
          } else if (reqType === 'book' && data && data.book) {
            histState.bookItem = data.book;
            if (activePicker && typeof activePicker.syncSelectedItem === 'function') {
              activePicker.syncSelectedItem(data.book);
            }
          }
          updateBodySlot();
          return { ok: true, data: data };
        },
        function (err) {
          if (err && err.aborted) return { ok: false, aborted: true };
          if (seq !== histState.reqSeq || !host.isPageActive()) {
            return { ok: false, superseded: true };
          }
          histState.abortCtrl = null;
          histState.loading = false;
          histState.error = err || { code: 'RequestFailed', message: '读取完整历史失败。' };
          updateBodySlot();
          return { ok: false, error: histState.error };
        }
      );
    }

    function syncIfDirty() {
      if (!histState.dirty) return null;
      histState.dirty = false;
      if (currentTargetId() > 0) {
        return loadHistory();
      }
      return null;
    }

    function openReaderHistoryPreset(readerId) {
      histState.targetType = 'reader';
      histState.readerId = readerId > 0 ? readerId : 0;
      histState.readerQuery = readerId > 0 ? ('#' + readerId) : '';
      histState.stateFilter = 'all';
      histState.error = null;
      histState.data = null;
      histState.dirty = false;
      if (host.isPageActive()) {
        host.onStateChange();
        if (histState.readerId > 0) loadHistory({ clearOld: true });
      } else {
        histState.dirty = histState.readerId > 0;
      }
    }

    function openBookHistoryPreset(bookId) {
      histState.targetType = 'book';
      histState.bookId = bookId > 0 ? bookId : 0;
      histState.bookQuery = bookId > 0 ? ('#' + bookId) : '';
      histState.stateFilter = 'all';
      histState.error = null;
      histState.data = null;
      histState.dirty = false;
      if (host.isPageActive()) {
        host.onStateChange();
        if (histState.bookId > 0) loadHistory({ clearOld: true });
      } else {
        histState.dirty = histState.bookId > 0;
      }
    }

    function openCopyHistoryPreset(copyId) {
      histState.targetType = 'copy';
      histState.copyId = copyId > 0 ? copyId : 0;
      histState.copyIdInput = copyId > 0 ? String(copyId) : '';
      histState.stateFilter = 'all';
      histState.error = null;
      histState.data = null;
      histState.dirty = false;
      if (host.isPageActive()) {
        host.onStateChange();
        if (histState.copyId > 0) loadHistory({ clearOld: true });
      } else {
        histState.dirty = histState.copyId > 0;
      }
    }

    function loanStateBadge(item) {
      if (item.displayState === 'Overdue') {
        return badgeHtml('danger', '逾期未还（超 ' + (item.daysDelta != null ? item.daysDelta : '?') + ' 天）');
      }
      if (item.displayState === 'Active') {
        return badgeHtml('ok', '在借正常（剩 ' + (item.daysDelta != null ? item.daysDelta : '?') + ' 天）');
      }
      if (item.displayState === 'Returned') {
        return badgeHtml('neutral', '已归还（' + (item.returnedOn || '日期未知') + '）');
      }
      return badgeHtml('warn', '日期异常待核对');
    }

    function buildFineText(item) {
      var f = item.fine;
      if (!f || !f.fineValid) {
        return '<span style="color:var(--danger-text);">暂无法判定' + (f && f.errorMessage ? ('（' + esc(f.errorMessage) + '）') : '') + '</span>';
      }
      if (item.displayState === 'Returned' && !f.fineApplicable) {
        return '规则启用前已归还（不追收，¥0.00）';
      }
      var hasUnpaid = httpApi && httpApi.isPositiveCentsString ? httpApi.isPositiveCentsString(f.unpaidCentsStr) : false;
      return '应计 <span class="mono">' + esc(f.accruedYuan) + '</span> · 已缴 <span class="mono">' + esc(f.paidYuan) + '</span> · ' +
        '未清 <strong class="mono" style="color:' + (hasUnpaid ? 'var(--danger-text)' : 'var(--ok-text)') + ';">' + esc(f.unpaidYuan) + '</strong>';
    }

    function buildHistoryItemsHtml(items) {
      var filtered = items.filter(function (it) {
        if (histState.stateFilter === 'all') return true;
        return it.displayState === histState.stateFilter;
      });
      if (filtered.length === 0) {
        return '<div class="empty-box" style="margin-top:12px;">当前筛选条件下暂无匹配的历史借阅记录（可切回「全部状态」查看完整历史）。</div>';
      }

      return filtered.map(function (it) {
        var renHtml = (!it.renewals || it.renewals.length === 0)
          ? '<span class="cell-sub">无续借历史</span>'
          : ('<ul style="margin:4px 0 0 18px;padding:0;font-size:12.5px;">' +
              it.renewals.map(function (ren, idx) {
                return '<li class="mono">第 ' + (idx + 1) + ' 次续借（' + esc(ren.renewedOn) + '）：' + esc(ren.previousDueOn) + ' → ' + esc(ren.newDueOn) + '</li>';
              }).join('') +
            '</ul>');

        var allocHtml = (!it.paymentAllocations || it.paymentAllocations.length === 0)
          ? '<span class="cell-sub">无缴费分摊关联</span>'
          : ('<ul style="margin:4px 0 0 18px;padding:0;font-size:12.5px;">' +
              it.paymentAllocations.map(function (al) {
                return '<li class="mono">缴费 #' + esc(al.paymentId) + '（' + esc(al.paidOn) + '）：分摊 ' + esc(al.amountYuan) + '（该笔总缴 ' + esc(al.paymentTotalYuan) + '）</li>';
              }).join('') +
            '</ul>');

        var isActiveLoan = it.displayState === 'Active' || it.displayState === 'Overdue';
        var actionButtons =
          '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-reader-detail="' + esc(it.readerId) + '">查看读者</button>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-book-detail="' + esc(it.bookId) + '">查看书籍</button>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-copy-history="' + esc(it.copyId) + '">仅看此副本历史</button>';
        if (isActiveLoan) {
          actionButtons +=
            ' <button type="button" class="btn btn-primary btn-sm" data-real-jump-return-loan="' + esc(it.loanId) + '" data-real-jump-return-copy="' + esc(it.copyId) + '">去还书</button>' +
            ' <button type="button" class="btn btn-secondary btn-sm" data-real-jump-renew-reader="' + esc(it.readerId) + '">去续借</button>';
        }

        return (
          '<div class="detail-card" style="margin-top:10px;">' +
            '<div class="detail-card-head">' +
              '<span class="mono"><strong>借阅 #' + esc(it.loanId) + '</strong> · 馆藏 #' + esc(it.copyId) +
                (it.copyWithdrawn ? (' ' + badgeHtml('neutral', '副本已下架')) : '') +
              '</span>' +
              loanStateBadge(it) +
            '</div>' +
            '<div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:4px;">' +
              '<div><strong>《' + esc(it.bookTitle) + '》</strong>' +
                (it.bookAuthor ? (' · ' + esc(it.bookAuthor)) : '') +
                (it.copyLocationText ? (' · <span class="cell-sub">' + esc(it.copyLocationText) + '</span>') : '') +
              '</div>' +
              '<div>读者：<strong>#' + esc(it.readerId) + ' ' + esc(it.readerName) + '</strong>' +
                (!it.readerEnabled ? (' ' + badgeHtml('danger', '已停用')) : '') +
              '</div>' +
            '</div>' +
            '<div class="kv-grid" style="margin-top:8px;">' +
              '<span class="kv-label">借还日期</span><span class="kv-value mono">借出 ' + esc(it.borrowedOn) + ' · 应还 ' + esc(it.dueOn) + ' · 实还 ' + esc(it.returnedOn || '未归还') + '</span>' +
              '<span class="kv-label">续借次数</span><span class="kv-value mono">' + esc(it.renewalCount) + ' / ' + esc(it.maxRenewals) + ' 次</span>' +
              '<span class="kv-label">费用结算</span><span class="kv-value">' + buildFineText(it) + '</span>' +
            '</div>' +
            '<div style="margin-top:6px;"><strong>续借事件：</strong>' + renHtml + '</div>' +
            '<div style="margin-top:6px;"><strong>关联缴费分摊：</strong>' + allocHtml + '</div>' +
            '<div class="detail-actions" style="margin-top:10px;">' + actionButtons + '</div>' +
          '</div>'
        );
      }).join('');
    }

    function buildBodyHtml() {
      var tid = currentTargetId();
      if (!(tid > 0)) {
        return '<div class="empty-box" style="margin-top:14px;">请先在上方选择或输入目标读者、书籍或馆藏副本编号，系统将展示包括正常已还与 0 元记录在内的完整借阅历史。</div>';
      }
      if (histState.loading) {
        return '<div class="callout" style="margin-top:14px;">正在从本机后台加载完整只读历史记录…</div>';
      }
      if (histState.error) {
        return (
          '<div class="callout callout-danger" style="margin-top:14px;">' +
            '<strong>' + esc(histState.error.code || 'HistoryLoadError') + '</strong><br>' +
            esc(histState.error.message || '读取历史记录失败。') +
            '<div style="margin-top:8px;"><button type="button" class="btn btn-secondary btn-sm" id="retry-real-history-btn">重试加载</button></div>' +
          '</div>'
        );
      }
      if (!histState.data || histState.data.targetType !== histState.targetType || histState.data.targetId !== tid) {
        return '';
      }

      var d = histState.data.payload;
      var s = d.summary || {};
      var headerHtml = '';
      if (histState.targetType === 'reader' && d.reader) {
        headerHtml =
          '<div class="panel-card" style="margin-top:14px;">' +
            '<div class="section-header">' +
              '<div>' +
                '<h4 class="section-title" style="margin:0;">读者 #' + esc(d.reader.id) + ' ' + esc(d.reader.name) + '</h4>' +
                '<div class="cell-sub">' + esc(d.reader.contact ? d.reader.contact.phoneText : '') + ' · 基准日 <span class="mono">' + esc(d.asOf) + '</span> · 排序：最近借阅优先（loanId 倒序）</div>' +
              '</div>' +
              (d.reader.enabled === false ? badgeHtml('danger', '已停用') : badgeHtml('ok', '已启用')) +
            '</div>' +
          '</div>';
      } else if (histState.targetType === 'book' && d.book) {
        headerHtml =
          '<div class="panel-card" style="margin-top:14px;">' +
            '<div class="section-header">' +
              '<div>' +
                '<h4 class="section-title" style="margin:0;">书籍 #' + esc(d.book.id) + ' 《' + esc(d.book.title) + '》</h4>' +
                '<div class="cell-sub">' + esc(d.book.author) + ' · ISBN <span class="mono">' + esc(d.book.isbn) + '</span> · 基准日 <span class="mono">' + esc(d.asOf) + '</span></div>' +
              '</div>' +
              badgeHtml(d.book.stockTone || 'neutral', d.book.summaryText || '') +
            '</div>' +
          '</div>';
      } else if (histState.targetType === 'copy' && d.copy && d.book) {
        headerHtml =
          '<div class="panel-card" style="margin-top:14px;">' +
            '<div class="section-header">' +
              '<div>' +
                '<h4 class="section-title" style="margin:0;">馆藏 #' + esc(d.copy.id) + ' · 《' + esc(d.book.title) + '》</h4>' +
                '<div class="cell-sub">' + esc(d.copy.locationText) + ' · ' + esc(d.copy.receivedOnText) + ' · 基准日 <span class="mono">' + esc(d.asOf) + '</span></div>' +
              '</div>' +
              badgeHtml(d.copy.withdrawn ? 'neutral' : (d.copy.onLoan ? 'warn' : 'ok'), d.copy.statusText) +
            '</div>' +
          '</div>';
      }

      var kpiHtml =
        '<div class="kpi-grid cols-4" style="margin-top:14px;">' +
          '<div class="kpi-box"><div class="kpi-label">全部借阅笔数</div><div class="kpi-value">' + esc(s.totalLoans || 0) + '</div></div>' +
          '<div class="kpi-box"><div class="kpi-label">当前在借</div><div class="kpi-value">' + esc(s.activeLoans || 0) + '</div></div>' +
          '<div class="kpi-box"><div class="kpi-label">其中已逾期</div><div class="kpi-value ' + ((s.overdueLoans || 0) > 0 ? 'is-danger' : '') + '">' + esc(s.overdueLoans || 0) + '</div></div>' +
          '<div class="kpi-box"><div class="kpi-label">已归还笔数</div><div class="kpi-value is-ok">' + esc(s.returnedLoans || 0) + '</div></div>' +
        '</div>';

      var filterChips = [
        { id: 'all', label: '全部状态（' + (d.items || []).length + '）' },
        { id: 'Active', label: '在借未逾期' },
        { id: 'Overdue', label: '逾期未还' },
        { id: 'Returned', label: '已归还（含 0 元）' }
      ].map(function (f) {
        return '<button type="button" class="chip-btn ' + (histState.stateFilter === f.id ? 'is-active' : '') + '" data-real-hist-filter="' + esc(f.id) + '">' + esc(f.label) + '</button>';
      }).join('');

      var paymentsSection = '';
      if (histState.targetType === 'reader' && d.payments) {
        paymentsSection =
          '<div class="panel-card" style="margin-top:14px;">' +
            '<h4 class="detail-section-title">读者历史缴费记录（共 ' + esc(d.payments.length) + ' 笔）</h4>' +
            (d.payments.length === 0
              ? '<p class="empty-hint">暂无历史缴费记录。</p>'
              : '<div class="table-wrap"><table class="data-table"><thead><tr><th>缴费号</th><th>缴费日期</th><th>实收总额</th><th>分摊明细</th></tr></thead><tbody>' +
                  d.payments.map(function (p) {
                    var alloc = (p.allocations || []).map(function (a) {
                      return '借阅 #' + a.loanId + '（' + a.amountYuan + '）';
                    }).join('、');
                    return '<tr><td class="mono">#' + esc(p.id) + '</td><td class="mono">' + esc(p.paidOn) + '</td><td class="mono">' + esc(p.totalYuan) + '</td><td class="mono">' + esc(alloc) + '</td></tr>';
                  }).join('') +
                '</tbody></table></div>') +
          '</div>';
      }

      return (
        headerHtml +
        kpiHtml +
        '<div class="panel-card" style="margin-top:14px;">' +
          '<div class="section-header">' +
            '<h4 class="section-title" style="margin:0;">逐笔借阅生命周期明细（按借阅编号倒序）</h4>' +
            '<button type="button" class="btn btn-secondary btn-sm" id="refresh-real-history-btn">刷新历史</button>' +
          '</div>' +
          '<div class="chip-group" style="margin-bottom:8px;">' + filterChips + '</div>' +
          buildHistoryItemsHtml(d.items || []) +
        '</div>' +
        paymentsSection
      );
    }

    function updateBodySlot() {
      if (!host.isPageActive()) return;
      var slot = document.getElementById('real-history-body-slot');
      if (slot) slot.innerHTML = buildBodyHtml();
    }

    function mountPickers() {
      destroyPickers();
      if (!host.isPageActive() || !httpApi) return;

      if (histState.targetType === 'reader' && global.LibraryReaderPicker) {
        var rMount = document.getElementById('real-history-reader-picker-mount');
        if (rMount) {
          activePicker = global.LibraryReaderPicker.create({
            mountEl: rMount,
            mode: 'realHistoryReader',
            inputId: 'real-history-reader-input',
            listId: 'real-history-reader-listbox',
            clearBtnId: 'real-history-reader-clear-btn',
            statusId: 'real-history-reader-status',
            labelText: '选择要查阅完整借阅与缴费历史的读者（含已停用读者）',
            emptySelectText: '输入姓名或读者编号，选中后查看名下全部借阅与缴费生命周期。',
            initialReaderId: histState.readerId,
            initialQuery: histState.readerQuery,
            initialItem: histState.readerItem,
            asyncSearch: function (kw, done) {
              httpApi.listReaders({ keyword: kw, filter: 'all' }).then(
                function (data) { done(null, data.items || []); },
                function (err) { done(err); }
              );
            },
            onQueryChange: function (txt) { histState.readerQuery = txt; },
            onSelectionChange: function (nextId, item) {
              if (histState.readerId === nextId) return;
              histState.readerId = nextId;
              histState.readerItem = item || null;
              if (nextId > 0) {
                histState.readerQuery = item ? ('#' + item.id + ' ' + item.name) : ('#' + nextId);
                loadHistory({ clearOld: true });
              } else {
                histState.data = null;
                histState.error = null;
                updateBodySlot();
              }
            }
          });
        }
      } else if (histState.targetType === 'book' && global.LibraryBookPicker) {
        var bMount = document.getElementById('real-history-book-picker-mount');
        if (bMount) {
          activePicker = global.LibraryBookPicker.create({
            mountEl: bMount,
            mode: 'realHistoryBook',
            inputId: 'real-history-book-input',
            listId: 'real-history-book-listbox',
            clearBtnId: 'real-history-book-clear-btn',
            statusId: 'real-history-book-status',
            labelText: '选择要查阅全馆副本借阅历史的书籍',
            emptySelectText: '输入书名、作者、ISBN 或书籍编号搜索并选择。',
            initialBookId: histState.bookId,
            initialQuery: histState.bookQuery,
            initialItem: histState.bookItem,
            asyncSearch: function (kw, done) {
              httpApi.searchBooksForPicker(kw).then(
                function (items) { done(null, items || []); },
                function (err) { done(err); }
              );
            },
            onQueryChange: function (txt) { histState.bookQuery = txt; },
            onSelectionChange: function (nextId, item) {
              if (histState.bookId === nextId) return;
              histState.bookId = nextId;
              histState.bookItem = item || null;
              if (nextId > 0) {
                histState.bookQuery = item ? ('#' + item.id + ' 《' + item.title + '》') : ('#' + nextId);
                loadHistory({ clearOld: true });
              } else {
                histState.data = null;
                histState.error = null;
                updateBodySlot();
              }
            }
          });
        }
      }
    }

    function renderPage() {
      destroyPickers();
      if (host.getInitError()) {
        var err = host.getInitError();
        dom.contentPane.innerHTML =
          '<div class="panel-card"><div class="callout callout-danger"><strong>' + esc(err.code || 'InitError') + '</strong><br>' + esc(err.message || '') + '</div></div>';
        return;
      }

      var modeTabs = [
        { id: 'reader', label: '按读者查询' },
        { id: 'book', label: '按书籍查询' },
        { id: 'copy', label: '按馆藏副本查询' }
      ].map(function (t) {
        return '<button type="button" class="chip-btn ' + (histState.targetType === t.id ? 'is-active' : '') + '" data-real-hist-target="' + esc(t.id) + '">' + esc(t.label) + '</button>';
      }).join('');

      var selectorHtml = '';
      if (histState.targetType === 'reader') {
        selectorHtml = '<div class="field-group" id="real-history-reader-picker-mount"></div>';
      } else if (histState.targetType === 'book') {
        selectorHtml = '<div class="field-group" id="real-history-book-picker-mount"></div>';
      } else {
        selectorHtml =
          '<form id="real-history-copy-form" class="toolbar-row" style="margin-top:8px;">' +
            '<input id="real-history-copy-id-input" class="text-input mono" style="max-width:260px;" type="text" value="' + esc(histState.copyIdInput) + '" placeholder="输入馆藏副本编号（如 1001）">' +
            '<button type="submit" class="btn btn-primary btn-sm" id="real-history-copy-submit-btn">查询副本历史</button>' +
          '</form>';
      }

      dom.contentPane.innerHTML =
        '<div class="panel-card">' +
          '<div class="section-header">' +
            '<div>' +
              '<h3 class="section-title">完整只读历史查询（读者 / 书籍 / 馆藏副本）</h3>' +
              '<div class="cell-sub">展示包括正常归还 0 欠费在内的全生命周期借阅、续借事件与缴费分摊</div>' +
            '</div>' +
            badgeHtml('ok', '只读 · 不改数据') +
          '</div>' +
          '<div class="chip-group" style="margin-bottom:10px;">' + modeTabs + '</div>' +
          selectorHtml +
        '</div>' +
        '<div id="real-history-body-slot">' + buildBodyHtml() + '</div>';

      mountPickers();
    }

    function handleClick(target) {
      if (!host.isPageActive()) return false;

      var targetTab = target.closest('[data-real-hist-target]');
      if (targetTab) {
        var nextType = targetTab.getAttribute('data-real-hist-target');
        if (nextType && nextType !== histState.targetType) {
          histState.targetType = nextType;
          histState.stateFilter = 'all';
          histState.error = null;
          renderPage();
          if (currentTargetId() > 0) loadHistory();
        }
        return true;
      }

      var filterBtn = target.closest('[data-real-hist-filter]');
      if (filterBtn) {
        histState.stateFilter = filterBtn.getAttribute('data-real-hist-filter') || 'all';
        updateBodySlot();
        return true;
      }

      if (target.id === 'refresh-real-history-btn' || target.id === 'retry-real-history-btn') {
        loadHistory();
        return true;
      }

      return false;
    }

    function handleSubmit(target) {
      if (!host.isPageActive()) return false;
      if (target.id === 'real-history-copy-form') {
        var inp = document.getElementById('real-history-copy-id-input');
        var raw = inp ? inp.value.trim() : '';
        histState.copyIdInput = raw;
        var num = /^\d+$/.test(raw) ? parseInt(raw, 10) : 0;
        if (!(num > 0)) {
          histState.copyId = 0;
          histState.error = { code: 'InvalidCopyId', message: '请输入正整数馆藏副本编号。' };
          updateBodySlot();
          return true;
        }
        histState.copyId = num;
        loadHistory({ clearOld: true });
        return true;
      }
      return false;
    }

    return {
      renderPage: renderPage,
      destroyPickers: destroyPickers,
      cancelPendingRequests: cancelPendingRequests,
      markDirty: markDirty,
      syncIfDirty: syncIfDirty,
      resetForRestore: resetForRestore,
      openReaderHistoryPreset: openReaderHistoryPreset,
      openBookHistoryPreset: openBookHistoryPreset,
      openCopyHistoryPreset: openCopyHistoryPreset,
      loadHistory: loadHistory,
      handleClick: handleClick,
      handleSubmit: handleSubmit,
      hasData: function () { return Boolean(histState.data); },
      getStateSnapshot: function () {
        return {
          targetType: histState.targetType,
          readerId: histState.readerId,
          bookId: histState.bookId,
          copyId: histState.copyId,
          stateFilter: histState.stateFilter,
          loading: histState.loading
        };
      }
    };
  }

  global.LibraryHistoryView = {
    create: createHistoryView
  };
})(window);
