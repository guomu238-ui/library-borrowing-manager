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

  function createCirculationView(host) {
    var dom = host.dom;
    var httpApi = host.httpApi;
    var esc = host.esc;
    var badgeHtml = host.badgeHtml;
    var announce = host.announce;

    var circState = {
      tab: 'borrow',
      dirty: false,
      localDate: '',
      healthLoading: false,
      healthError: null,
      healthAbort: null,
      borrow: {
        readerId: null,
        readerQuery: '',
        readerItem: null,
        readerAbort: null,
        readerFetchSeq: 0,
        bookId: null,
        bookQuery: '',
        bookItem: null,
        copyId: null,
        bookDetailSeq: 0,
        bookDetailAbort: null,
        bookDetailLoading: false,
        bookDetailError: null,
        bookDetail: null,
        previewSeq: 0,
        previewAbort: null,
        previewLoading: false,
        previewError: null,
        previewData: null
      },
      returnTab: {
        lookupMode: 'byCopy',
        queryInput: '',
        readerId: null,
        readerQuery: '',
        readerItem: null,
        selectedLoanId: null,
        lookupSeq: 0,
        lookupAbort: null,
        lookupLoading: false,
        lookupError: null,
        lookupResult: null,
        lastReturnedNotice: null
      },
      renewTab: {
        readerId: null,
        readerQuery: '',
        readerItem: null,
        listSeq: 0,
        listAbort: null,
        loading: false,
        error: null,
        data: null
      },
      modal: {
        open: false,
        action: '',
        step: 'confirm',
        snapshot: null,
        result: null,
        error: null
      },
      postSaveSeq: 0,
      selectionSeq: 0
    };

    var pickers = {
      borrowReader: null,
      borrowBook: null,
      returnReader: null,
      renewReader: null
    };

    function destroyPickers() {
      Object.keys(pickers).forEach(function (k) {
        if (pickers[k] && typeof pickers[k].destroy === 'function') {
          pickers[k].destroy();
        }
        pickers[k] = null;
      });
    }

    function cancelPendingRequests() {
      circState.borrow.readerFetchSeq += 1;
      circState.borrow.bookDetailSeq += 1;
      circState.borrow.previewSeq += 1;
      circState.returnTab.lookupSeq += 1;
      circState.renewTab.listSeq += 1;
      abortSafe(circState.healthAbort);
      abortSafe(circState.borrow.readerAbort);
      abortSafe(circState.borrow.bookDetailAbort);
      abortSafe(circState.borrow.previewAbort);
      abortSafe(circState.returnTab.lookupAbort);
      abortSafe(circState.renewTab.listAbort);
      circState.healthAbort = null;
      circState.borrow.readerAbort = null;
      circState.borrow.bookDetailAbort = null;
      circState.borrow.previewAbort = null;
      circState.returnTab.lookupAbort = null;
      circState.renewTab.listAbort = null;
      circState.healthLoading = false;
      circState.borrow.bookDetailLoading = false;
      circState.borrow.previewLoading = false;
      circState.returnTab.lookupLoading = false;
      circState.renewTab.loading = false;
      circState.borrow.readerFetchSeq += 1;
      circState.borrow.bookDetailSeq += 1;
      circState.borrow.previewSeq += 1;
      circState.returnTab.lookupSeq += 1;
      circState.renewTab.listSeq += 1;
    }

    function markDirty() {
      circState.dirty = true;
    }

    function notifyLocalDate(dateStr) {
      if (dateStr) {
        circState.localDate = dateStr;
        var badge = document.getElementById('real-circ-date-badge');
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

    function loadHealth() {
      var wasError = Boolean(circState.healthError);
      abortSafe(circState.healthAbort);
      var ctrl = createAbort();
      circState.healthAbort = ctrl;
      circState.healthLoading = true;
      circState.healthError = null;
      if (wasError) {
        forceFullShellRender();
      }

      return httpApi.getHealth({ signal: ctrl ? ctrl.signal : undefined }).then(function (data) {
        if (circState.healthAbort !== ctrl) return;
        circState.healthAbort = null;
        circState.healthLoading = false;
        circState.healthError = null;
        circState.dirty = false;
        notifyLocalDate(data.localDate);
        if (wasError) {
          forceFullShellRender();
        }
      }).catch(function (err) {
        if (err && (err.aborted || err.code === 'RequestAborted')) return;
        if (circState.healthAbort !== ctrl) return;
        circState.healthAbort = null;
        circState.healthLoading = false;
        circState.healthError = err || { code: 'HealthFailed', message: '无法连接本机后台服务。' };
        forceFullShellRender();
      });
    }

    // ==================== 借书工作台异步逻辑 ====================
    function isBorrowConfirmAllowed() {
      var b = circState.borrow;
      return Boolean(
        b.readerId > 0 &&
        b.copyId > 0 &&
        b.previewData &&
        b.previewData.allowed &&
        !b.previewLoading &&
        !b.bookDetailLoading &&
        !circState.modal.open
      );
    }

    function updateBorrowConfirmButtonState() {
      var btn = document.getElementById('open-real-borrow-confirm-btn');
      if (btn) {
        var allowed = isBorrowConfirmAllowed();
        btn.disabled = !allowed;
        if (allowed) {
          btn.removeAttribute('disabled');
        } else {
          btn.setAttribute('disabled', 'disabled');
        }
      }
    }

    function updateBorrowCopySlot() {
      if (!host.isPageActive() || circState.tab !== 'borrow') return;
      var slot = document.getElementById('real-borrow-copy-slot');
      if (slot) {
        slot.innerHTML = buildBorrowCopyHtml();
        bindBorrowCopySelectEvent();
      }
      updateBorrowConfirmButtonState();
    }

    function updateBorrowPreviewSlot() {
      if (!host.isPageActive() || circState.tab !== 'borrow') return;
      var slot = document.getElementById('real-borrow-preview-slot');
      if (slot) {
        slot.innerHTML = buildBorrowPreviewHtml();
      }
      updateBorrowConfirmButtonState();
    }

    function clearBorrowPreview() {
      circState.borrow.previewSeq += 1;
      abortSafe(circState.borrow.previewAbort);
      circState.borrow.previewAbort = null;
      circState.borrow.previewLoading = false;
      circState.borrow.previewError = null;
      circState.borrow.previewData = null;
    }

    function fetchBorrowPreview(readerId, copyId) {
      clearBorrowPreview();
      if (!(readerId > 0) || !(copyId > 0)) {
        updateBorrowPreviewSlot();
        return Promise.resolve();
      }
      var seq = ++circState.borrow.previewSeq;
      var ctrl = createAbort();
      circState.borrow.previewAbort = ctrl;
      circState.borrow.previewLoading = true;
      circState.borrow.previewError = null;
      updateBorrowPreviewSlot();

      return httpApi.previewBorrow(readerId, copyId, {
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (data) {
        if (seq !== circState.borrow.previewSeq ||
            circState.borrow.readerId !== readerId ||
            circState.borrow.copyId !== copyId) {
          return;
        }
        circState.borrow.previewAbort = null;
        circState.borrow.previewLoading = false;
        circState.borrow.previewError = null;
        circState.borrow.previewData = data;
        notifyLocalDate(data.asOf);
        if (data.reader && circState.borrow.readerId === data.reader.id) {
          circState.borrow.readerItem = data.reader;
          if (pickers.borrowReader && typeof pickers.borrowReader.syncSelectedItem === 'function') {
            pickers.borrowReader.syncSelectedItem(data.reader);
          }
        }
        updateBorrowPreviewSlot();
      }).catch(function (err) {
        if (err && (err.aborted || err.code === 'RequestAborted')) return;
        if (seq !== circState.borrow.previewSeq ||
            circState.borrow.readerId !== readerId ||
            circState.borrow.copyId !== copyId) {
          return;
        }
        circState.borrow.previewAbort = null;
        circState.borrow.previewLoading = false;
        circState.borrow.previewError = err || { code: 'PreviewFailed', message: '无法生成借阅确认预览。' };
        circState.borrow.previewData = null;
        updateBorrowPreviewSlot();
      });
    }

    function selectDefaultCopyFromDetail(detail, preferredCopyId) {
      var copies = (detail && detail.copies) ? detail.copies : [];
      if (preferredCopyId > 0) {
        var preferred = copies.find(function (c) { return c.id === preferredCopyId; });
        if (preferred) {
          return preferred.id;
        }
      }
      var firstAvail = copies.find(function (c) { return !c.onLoan && !c.withdrawn; });
      if (firstAvail) {
        return firstAvail.id;
      }
      return copies.length > 0 ? copies[0].id : null;
    }

    function fetchBorrowBookDetail(bookId, preferredCopyId) {
      circState.borrow.bookDetailSeq += 1;
      abortSafe(circState.borrow.bookDetailAbort);
      circState.borrow.bookDetailAbort = null;
      circState.borrow.bookDetailError = null;
      circState.borrow.bookDetail = null;
      clearBorrowPreview();

      if (!(bookId > 0)) {
        circState.borrow.bookDetailLoading = false;
        circState.borrow.copyId = null;
        updateBorrowCopySlot();
        updateBorrowPreviewSlot();
        return Promise.resolve();
      }

      var seq = ++circState.borrow.bookDetailSeq;
      var ctrl = createAbort();
      circState.borrow.bookDetailAbort = ctrl;
      circState.borrow.bookDetailLoading = true;
      updateBorrowCopySlot();
      updateBorrowPreviewSlot();

      return httpApi.getBookDetail(bookId, {
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (detail) {
        if (seq !== circState.borrow.bookDetailSeq || circState.borrow.bookId !== bookId) {
          return;
        }
        circState.borrow.bookDetailAbort = null;
        circState.borrow.bookDetailLoading = false;
        circState.borrow.bookDetailError = null;
        circState.borrow.bookDetail = detail;
        circState.borrow.bookItem = detail;
        circState.borrow.copyId = selectDefaultCopyFromDetail(detail, preferredCopyId);
        if (pickers.borrowBook && typeof pickers.borrowBook.syncSelectedItem === 'function') {
          pickers.borrowBook.syncSelectedItem(detail);
        }
        updateBorrowCopySlot();
        updateBorrowPreviewSlot();
        if (circState.borrow.readerId > 0 && circState.borrow.copyId > 0) {
          return fetchBorrowPreview(circState.borrow.readerId, circState.borrow.copyId);
        }
        return undefined;
      }).catch(function (err) {
        if (err && (err.aborted || err.code === 'RequestAborted')) return;
        if (seq !== circState.borrow.bookDetailSeq || circState.borrow.bookId !== bookId) {
          return;
        }
        circState.borrow.bookDetailAbort = null;
        circState.borrow.bookDetailLoading = false;
        circState.borrow.bookDetailError = err || { code: 'BookDetailFailed', message: '读取书籍馆藏副本失败。' };
        circState.borrow.bookDetail = null;
        circState.borrow.copyId = null;
        updateBorrowCopySlot();
        updateBorrowPreviewSlot();
      });
    }

    function fetchBorrowReader(readerId) {
      circState.borrow.readerFetchSeq += 1;
      abortSafe(circState.borrow.readerAbort);
      circState.borrow.readerAbort = null;
      if (!(readerId > 0)) {
        return Promise.resolve();
      }
      var seq = ++circState.borrow.readerFetchSeq;
      var ctrl = createAbort();
      circState.borrow.readerAbort = ctrl;

      return httpApi.getReaderDetail(readerId, {
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (res) {
        if (seq !== circState.borrow.readerFetchSeq || circState.borrow.readerId !== readerId) {
          return;
        }
        circState.borrow.readerAbort = null;
        circState.borrow.readerItem = res.reader;
        circState.borrow.readerQuery = '#' + res.reader.id + ' ' + res.reader.name;
        notifyLocalDate(res.asOf);
        if (pickers.borrowReader && typeof pickers.borrowReader.syncSelectedItem === 'function') {
          pickers.borrowReader.syncSelectedItem(res.reader);
        }
        if (circState.borrow.copyId > 0) {
          return fetchBorrowPreview(readerId, circState.borrow.copyId);
        }
        updateBorrowPreviewSlot();
        return undefined;
      }).catch(function (err) {
        if (err && (err.aborted || err.code === 'RequestAborted')) return;
        if (seq !== circState.borrow.readerFetchSeq || circState.borrow.readerId !== readerId) {
          return;
        }
        circState.borrow.readerAbort = null;
        if (err && err.code === 'ReaderNotFound') {
          circState.borrow.readerId = null;
          circState.borrow.readerItem = null;
          circState.borrow.readerQuery = '';
          clearBorrowPreview();
          forceFullShellRender();
        }
      });
    }

    // ==================== 还书工作台异步逻辑 ====================
    function updateReturnNoticeSlot() {
      if (!host.isPageActive() || circState.tab !== 'return') return;
      var slot = document.getElementById('real-return-notice-slot');
      if (slot) {
        slot.innerHTML = buildReturnNoticeHtml();
      }
    }

    function updateReturnResultSlot() {
      if (!host.isPageActive() || circState.tab !== 'return') return;
      var slot = document.getElementById('real-return-result-slot');
      if (slot) {
        slot.innerHTML = buildReturnResultHtml();
      }
    }

    function invalidateReturnLookupState() {
      circState.returnTab.lookupSeq += 1;
      abortSafe(circState.returnTab.lookupAbort);
      circState.returnTab.lookupAbort = null;
      circState.returnTab.lookupLoading = false;
      circState.returnTab.lookupError = null;
      circState.returnTab.lookupResult = null;
      circState.returnTab.selectedLoanId = null;
    }

    function isReturnContextMatching(seq, mode, targetId) {
      var rt = circState.returnTab;
      if (seq !== rt.lookupSeq || circState.tab !== 'return' || rt.lookupMode !== mode) {
        return false;
      }
      if (mode === 'byReader') {
        return rt.readerId === targetId;
      }
      return parsePositiveInt(rt.queryInput) === targetId;
    }

    function runReturnLookup(explicitMode, explicitTarget) {
      var mode = explicitMode || circState.returnTab.lookupMode;
      circState.returnTab.lookupMode = mode;
      invalidateReturnLookupState();

      var targetId = 0;
      if (mode === 'byReader') {
        targetId = explicitTarget > 0 ? explicitTarget : (circState.returnTab.readerId || 0);
      } else {
        var rawInput = explicitTarget != null ? String(explicitTarget) : circState.returnTab.queryInput;
        targetId = parsePositiveInt(rawInput);
        if (!(targetId > 0)) {
          circState.returnTab.lookupError = {
            code: 'InvalidLookupId',
            message: mode === 'byCopy'
              ? '请输入正整数馆藏副本编号（如 104）。'
              : '请输入正整数借阅记录编号（如 1002）。'
          };
          updateReturnResultSlot();
          return Promise.resolve();
        }
      }

      if (!(targetId > 0)) {
        updateReturnResultSlot();
        return Promise.resolve();
      }

      var seq = ++circState.returnTab.lookupSeq;
      var ctrl = createAbort();
      circState.returnTab.lookupAbort = ctrl;
      circState.returnTab.lookupLoading = true;
      updateReturnResultSlot();

      var reqPromise;
      if (mode === 'byCopy') {
        reqPromise = httpApi.findActiveLoanByCopy(targetId, { signal: ctrl ? ctrl.signal : undefined });
      } else if (mode === 'byLoan') {
        reqPromise = httpApi.getLoanDetail(targetId, { signal: ctrl ? ctrl.signal : undefined });
      } else {
        reqPromise = httpApi.listLoansByReader(targetId, 'active', { signal: ctrl ? ctrl.signal : undefined });
      }

      return reqPromise.then(function (data) {
        if (!isReturnContextMatching(seq, mode, targetId)) return;
        circState.returnTab.lookupAbort = null;
        circState.returnTab.lookupLoading = false;
        circState.returnTab.lookupError = null;
        notifyLocalDate(data.asOf);

        if (mode === 'byCopy') {
          var activeItem = (data.items && data.items.length > 0) ? data.items[0] : null;
          circState.returnTab.lookupResult = {
            mode: 'byCopy',
            asOf: data.asOf,
            copy: data.copy,
            activeLoan: activeItem
          };
          circState.returnTab.selectedLoanId = activeItem ? activeItem.loanId : null;
        } else if (mode === 'byLoan') {
          var loanItem = data.loan || null;
          var isReturned = Boolean(loanItem && loanItem.returnedOn);
          circState.returnTab.lookupResult = {
            mode: 'byLoan',
            asOf: data.asOf,
            loan: loanItem,
            reader: data.reader,
            book: data.book,
            alreadyReturned: isReturned
          };
          circState.returnTab.selectedLoanId = (loanItem && !isReturned) ? loanItem.loanId : null;
        } else {
          var items = data.items || [];
          circState.returnTab.readerItem = data.reader || circState.returnTab.readerItem;
          if (data.reader && pickers.returnReader && typeof pickers.returnReader.syncSelectedItem === 'function') {
            pickers.returnReader.syncSelectedItem(data.reader);
          }
          circState.returnTab.lookupResult = {
            mode: 'byReader',
            asOf: data.asOf,
            reader: data.reader,
            items: items
          };
          if (items.length === 1) {
            circState.returnTab.selectedLoanId = items[0].loanId;
          } else {
            var stillPresent = items.some(function (it) {
              return it.loanId === circState.returnTab.selectedLoanId;
            });
            if (!stillPresent) {
              circState.returnTab.selectedLoanId = null;
            }
          }
        }
        updateReturnResultSlot();
      }).catch(function (err) {
        if (err && (err.aborted || err.code === 'RequestAborted')) return;
        if (!isReturnContextMatching(seq, mode, targetId)) return;
        circState.returnTab.lookupAbort = null;
        circState.returnTab.lookupLoading = false;
        circState.returnTab.selectedLoanId = null;
        circState.returnTab.lookupResult = null;
        circState.returnTab.lookupError = err || { code: 'ReturnLookupFailed', message: '查询在借记录失败。' };
        updateReturnResultSlot();
      });
    }

    // ==================== 续借工作台异步逻辑 ====================
    function updateRenewListSlot() {
      if (!host.isPageActive() || circState.tab !== 'renew') return;
      var slot = document.getElementById('real-renew-list-slot');
      if (slot) {
        slot.innerHTML = buildRenewListHtml();
      }
    }

    function fetchRenewLoans(readerId) {
      circState.renewTab.listSeq += 1;
      abortSafe(circState.renewTab.listAbort);
      circState.renewTab.listAbort = null;
      circState.renewTab.error = null;
      circState.renewTab.data = null;

      if (!(readerId > 0)) {
        circState.renewTab.loading = false;
        updateRenewListSlot();
        return Promise.resolve();
      }

      var seq = ++circState.renewTab.listSeq;
      var ctrl = createAbort();
      circState.renewTab.listAbort = ctrl;
      circState.renewTab.loading = true;
      updateRenewListSlot();

      return httpApi.listLoansByReader(readerId, 'active', {
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (data) {
        if (seq !== circState.renewTab.listSeq || circState.renewTab.readerId !== readerId) return;
        circState.renewTab.listAbort = null;
        circState.renewTab.loading = false;
        circState.renewTab.error = null;
        circState.renewTab.data = data;
        circState.renewTab.readerItem = data.reader || circState.renewTab.readerItem;
        notifyLocalDate(data.asOf);
        if (data.reader && pickers.renewReader && typeof pickers.renewReader.syncSelectedItem === 'function') {
          pickers.renewReader.syncSelectedItem(data.reader);
        }
        updateRenewListSlot();
      }).catch(function (err) {
        if (err && (err.aborted || err.code === 'RequestAborted')) return;
        if (seq !== circState.renewTab.listSeq || circState.renewTab.readerId !== readerId) return;
        circState.renewTab.listAbort = null;
        circState.renewTab.loading = false;
        circState.renewTab.data = null;
        circState.renewTab.error = err || { code: 'RenewListFailed', message: '读取续借在借清单失败。' };
        updateRenewListSlot();
      });
    }

    // ==================== 跨页联动与快速跳转 ====================
    function syncIfDirty() {
      var initErr = host.getInitError();
      if (initErr) return;

      if (circState.dirty || !circState.localDate) {
        loadHealth();
      }
      if (!circState.dirty) {
        return;
      }
      circState.dirty = false;

      if (circState.borrow.readerId > 0) {
        fetchBorrowReader(circState.borrow.readerId);
      }
      if (circState.borrow.bookId > 0) {
        fetchBorrowBookDetail(circState.borrow.bookId, circState.borrow.copyId);
      }
      if (circState.returnTab.lookupMode === 'byReader' && circState.returnTab.readerId > 0) {
        runReturnLookup('byReader', circState.returnTab.readerId);
      } else if (circState.returnTab.lookupMode !== 'byReader' && parsePositiveInt(circState.returnTab.queryInput) > 0) {
        runReturnLookup(circState.returnTab.lookupMode, circState.returnTab.queryInput);
      }
      if (circState.renewTab.readerId > 0) {
        fetchRenewLoans(circState.renewTab.readerId);
      }
    }

    function openBorrowPreset(preset) {
      var p = preset || {};
      circState.tab = 'borrow';
      circState.dirty = false;
      circState.returnTab.lastReturnedNotice = null;
      if (p.readerId > 0) {
        circState.borrow.readerId = p.readerId;
        circState.borrow.readerItem = null;
        circState.borrow.readerQuery = '#' + p.readerId;
        clearBorrowPreview();
        fetchBorrowReader(p.readerId);
      }
      if (p.bookId > 0) {
        circState.borrow.bookId = p.bookId;
        circState.borrow.bookItem = null;
        circState.borrow.bookQuery = '#' + p.bookId;
        circState.borrow.copyId = p.copyId > 0 ? p.copyId : null;
        fetchBorrowBookDetail(p.bookId, p.copyId || 0);
      }
    }

    function openReturnPreset(preset) {
      var p = preset || {};
      circState.tab = 'return';
      circState.dirty = false;
      circState.returnTab.lastReturnedNotice = null;
      invalidateReturnLookupState();
      if (p.copyId > 0) {
        circState.returnTab.lookupMode = 'byCopy';
        circState.returnTab.queryInput = String(p.copyId);
        runReturnLookup('byCopy', String(p.copyId));
      } else if (p.loanId > 0) {
        circState.returnTab.lookupMode = 'byLoan';
        circState.returnTab.queryInput = String(p.loanId);
        runReturnLookup('byLoan', String(p.loanId));
      } else if (p.readerId > 0) {
        circState.returnTab.lookupMode = 'byReader';
        circState.returnTab.readerId = p.readerId;
        circState.returnTab.readerQuery = '#' + p.readerId;
        circState.returnTab.readerItem = null;
        runReturnLookup('byReader', p.readerId);
      }
    }

    function openRenewPreset(preset) {
      var p = preset || {};
      circState.tab = 'renew';
      circState.dirty = false;
      if (p.readerId > 0) {
        circState.renewTab.readerId = p.readerId;
        circState.renewTab.readerQuery = '#' + p.readerId;
        circState.renewTab.readerItem = null;
        fetchRenewLoans(p.readerId);
      }
    }

    // ==================== 渲染辅助 ====================
    function renderLoanFineCell(loan) {
      var f = loan.fine || {};
      if (!f.fineValid) {
        return '<span class="badge badge-warn">日期异常（暂无法判定）</span><div class="cell-sub">' + esc(f.errorMessage || '存在晚于后台日期的记录') + '</div>';
      }
      if (!f.fineApplicable) {
        return '<span class="badge badge-ok">未逾期</span><div class="cell-sub mono">应收 ¥0.00</div>';
      }
      var balanceText = f.unpaidCents > 0
        ? '<span style="color:var(--danger-text);font-weight:600;">未结清 ' + esc(f.unpaidYuan) + '</span>'
        : '<span style="color:var(--ok-text);font-weight:600;">今日已结清</span>';
      return (
        '<span class="badge badge-danger">逾期 ' + esc(f.overdueDays) + ' 天</span>' +
        '<div class="cell-sub mono">应收 ' + esc(f.accruedYuan) + ' · 已缴 ' + esc(f.paidYuan) + ' · ' + balanceText + '</div>'
      );
    }

    function renderSelectedReturnLoanPanel(loan) {
      var isOverdue = loan.displayState === 'Overdue';
      var isInvalid = loan.displayState === 'InvalidDate';
      var fine = loan.fine || {};
      var unpaidWarn = '';
      if (!fine.fineValid) {
        unpaidWarn =
          '<div class="callout callout-warn" style="margin-top:10px;">' +
            '<strong>日期异常提示</strong><br>' +
            esc(fine.errorMessage || '该记录存在晚于后台日期的异常时间戳，但您仍可办理归还，后台不会展示误导性金额。') +
          '</div>';
      } else if (fine.unpaidCents > 0) {
        unpaidWarn =
          '<div class="callout callout-warn" style="margin-top:10px;">' +
            '<strong>归还后仍有未结清逾期费用 ' + esc(fine.unpaidYuan) + '</strong><br>' +
            '先归还图书可立即止息；归还后读者仍暂无法借书或续借，待费用模块接入（或使用命令行）缴清欠费后恢复资格。' +
          '</div>';
      }

      var stateBadge = isInvalid
        ? badgeHtml('warn', '日期异常')
        : (isOverdue
            ? badgeHtml('danger', '逾期 ' + (fine.overdueDays != null ? fine.overdueDays : Math.abs(loan.daysDelta || 0)) + ' 天')
            : badgeHtml('ok', '在借正常'));

      return (
        '<div class="panel-card" style="margin-top:14px;border-color:var(--accent-border);">' +
          '<div class="section-header">' +
            '<div>' +
              '<h4 class="section-title" style="margin:0;">已锁定待归还借阅 · 借阅 #' + esc(loan.loanId) + '</h4>' +
              '<div class="cell-sub">馆藏 #' + esc(loan.copyId) + ' · 《' + esc(loan.bookTitle) + '》 · ' + esc(loan.copyLocationText) + '</div>' +
            '</div>' +
            stateBadge +
          '</div>' +
          '<div class="kv-grid" style="margin-top:8px;">' +
            '<span class="kv-label">借阅读者</span><span class="kv-value">#' + esc(loan.readerId) + ' ' + esc(loan.readerName) + (loan.readerHasPhone ? '（尾号 ' + esc(loan.readerPhoneLast4) + '）' : '（手机号待补齐）') + '</span>' +
            '<span class="kv-label">借出／应还</span><span class="kv-value mono">' + esc(loan.borrowedOn) + ' → ' + esc(loan.dueOn) + '</span>' +
            '<span class="kv-label">已续借次数</span><span class="kv-value mono">' + esc(loan.renewalCount) + ' / ' + esc(loan.maxRenewals) + ' 次</span>' +
            '<span class="kv-label">当前费用核算</span><span class="kv-value">' + renderLoanFineCell(loan) + '</span>' +
          '</div>' +
          unpaidWarn +
          '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:14px;">' +
            '<button type="button" class="btn btn-primary" id="open-real-return-confirm-btn" data-loan-id="' + esc(loan.loanId) + '">' +
              '确认归还（借阅 #' + esc(loan.loanId) + '）' +
            '</button>' +
            '<span class="field-hint">归还日期由本机后台服务按当前日期（' + esc(circState.localDate || '实时获取') + '）自动写入并立即持久化。</span>' +
          '</div>' +
        '</div>'
      );
    }

    function buildBorrowCopyHtml() {
      var b = circState.borrow;
      if (!b.bookId) {
        return '<p class="empty-hint" style="margin:8px 0 0;">请先搜索并选定书籍，系统将从本机服务拉取该书最新副本清单。</p>';
      }
      if (b.bookDetailLoading) {
        return '<div class="callout callout-neutral" style="margin-top:8px;">正在从本机服务读取书籍 #' + esc(b.bookId) + ' 的最新馆藏副本…</div>';
      }
      if (b.bookDetailError) {
        return (
          '<div class="callout callout-danger" style="margin-top:8px;">' +
            '<strong>' + esc(b.bookDetailError.code || 'BookDetailFailed') + '</strong><br>' +
            esc(b.bookDetailError.message || '读取书籍副本失败。') +
          '</div>'
        );
      }
      if (!b.bookDetail) {
        return '';
      }
      var detail = b.bookDetail;
      var copies = detail.copies || [];
      var availCopies = copies.filter(function (c) { return !c.onLoan && !c.withdrawn; });
      if (copies.length === 0) {
        return (
          '<div class="callout callout-warn" style="margin-top:8px;">' +
            '<strong>本馆暂未收藏实体副本</strong><br>' +
            '《' + esc(detail.title) + '》当前共有 0 册馆藏副本，无法办理借出。请先前往「图书与馆藏」入库新副本。' +
          '</div>'
        );
      }
      var copyOpts = copies.map(function (c) {
        var selected = b.copyId === c.id ? ' selected' : '';
        var suffix = c.withdrawn
          ? '（已下架不可借）'
          : (c.onLoan ? ('（已借出 · 读者 #' + c.borrowerId + ' 应还 ' + c.dueOn + '）') : '（在架可借）');
        var label = '#' + c.id + ' · ' + c.locationText + suffix;
        return '<option value="' + esc(c.id) + '"' + selected + '>' + esc(label) + '</option>';
      }).join('');
      var allWithdrawn = copies.length > 0 && copies.every(function (c) { return c.withdrawn; });
      var allBorrowedWarn = availCopies.length === 0
        ? '<div class="callout callout-warn" style="margin-top:8px;">' +
            '<strong>' + (allWithdrawn ? ('当前全部副本（' + esc(copies.length) + ' 册）均已下架') : ('当前所有副本（' + esc(copies.length) + ' 册）暂无可借册数')) + '</strong><br>' +
            (allWithdrawn ? '已下架馆藏需先在「图书与馆藏」恢复上架后才可借出。' : '暂无可借馆藏，请等待借阅人归还或选择其他书籍。') +
          '</div>'
        : '';
      return (
        '<div class="field-group" style="margin-top:10px;">' +
          '<label class="field-label" for="real-borrow-copy-select">3. 选择实体馆藏副本（共 ' + esc(copies.length) + ' 册，在架可借 ' + esc(availCopies.length) + ' 册）</label>' +
          '<select id="real-borrow-copy-select" class="select-input">' + copyOpts + '</select>' +
        '</div>' +
        allBorrowedWarn
      );
    }

    function buildBorrowPreviewHtml() {
      var b = circState.borrow;
      if (!(b.readerId > 0) || !(b.copyId > 0)) {
        return '<p class="empty-hint" style="margin-top:14px;">请先选定读者、书籍与馆藏副本，系统将自动请求后台核对借阅资格并生成预览。</p>';
      }
      if (b.previewLoading) {
        return '<div class="callout callout-neutral" style="margin-top:14px;">正在请求本机后台核算借阅资格与应还日期…</div>';
      }
      if (b.previewError) {
        return (
          '<div class="callout callout-danger" style="margin-top:14px;">' +
            '<strong>' + esc(b.previewError.code || 'PreviewFailed') + '</strong><br>' +
            esc(b.previewError.message || '借阅预览请求失败，请点击重试。') +
            '<div style="margin-top:8px;"><button type="button" class="btn btn-secondary btn-sm" id="retry-real-borrow-preview-btn">重新核对借阅资格</button></div>' +
          '</div>'
        );
      }
      if (!b.previewData) {
        return '';
      }
      var pv = b.previewData;
      var phoneWarn = !pv.reader.contact.hasPhone
        ? '<div class="callout callout-warn" style="margin-top:8px;"><strong>提示：</strong>该读者手机号待补齐，不影响本次借阅，建议借书后到「读者」页补录。</div>'
        : '';
      var feeJumpBtn = (!pv.allowed && (pv.reasonCode === 'HasUnpaidFine' || pv.reasonCode === 'HasOverdueAndUnpaidFine'))
        ? '<div style="margin-top:8px;"><button type="button" class="btn btn-secondary btn-sm" data-real-jump-fees-reader="' + esc(pv.reader.id) + '">前往费用页核对／缴费</button></div>'
        : '';
      var eligBanner = pv.allowed
        ? '<div class="callout callout-ok" style="margin-top:10px;">' +
            '<strong>借阅资格通过（' + esc(pv.reasonCode) + '）</strong><br>' +
            esc(pv.reasonMessage) + ' · 借期 ' + esc(pv.loanTermDays) + ' 天（' + esc(pv.proposedBorrowedOn) + ' → ' + esc(pv.proposedDueOn) + '）' +
          '</div>'
        : '<div class="callout callout-danger" style="margin-top:10px;">' +
            '<strong>不可借出（' + esc(pv.reasonCode) + '）</strong><br>' +
            esc(pv.reasonMessage) +
            feeJumpBtn +
          '</div>';
      return (
        '<div class="panel-card" style="margin-top:14px;border-color:' + (pv.allowed ? 'var(--ok-border)' : 'var(--danger-border)') + ';">' +
          '<div class="section-header">' +
            '<h4 class="section-title" style="margin:0;">实时借出核对预览</h4>' +
            '<span class="badge ' + (pv.allowed ? 'badge-ok' : 'badge-danger') + '">' + (pv.allowed ? '满足借出条件' : '拦截：' + esc(pv.reasonCode)) + '</span>' +
          '</div>' +
          '<div class="kv-grid" style="margin-top:8px;">' +
            '<span class="kv-label">借阅读者</span><span class="kv-value">#' + esc(pv.reader.id) + ' ' + esc(pv.reader.name) + ' · ' + esc(pv.reader.eligibility.reasonText) + '</span>' +
            '<span class="kv-label">书目／副本</span><span class="kv-value">《' + esc(pv.book.title) + '》 · 馆藏 #' + esc(pv.copy.id) + '（' + esc(pv.copy.locationText) + '）</span>' +
            '<span class="kv-label">预计借还日</span><span class="kv-value mono">' + (pv.allowed ? (esc(pv.proposedBorrowedOn) + ' → ' + esc(pv.proposedDueOn)) : '—') + '</span>' +
            '<span class="kv-label">后台基准日</span><span class="kv-value mono">' + esc(pv.asOf) + '</span>' +
          '</div>' +
          phoneWarn +
          eligBanner +
        '</div>'
      );
    }

    function buildBorrowTabHtml() {
      var canOpenBorrowModal = isBorrowConfirmAllowed();
      return (
        '<div class="panel-card">' +
          '<div class="section-header">' +
            '<div>' +
              '<h3 class="section-title">真实办理借书</h3>' +
              '<div class="cell-sub">依次选定读者、书籍与实体馆藏副本，确认预览后实时写入本机 library.txt（借期 30 天）</div>' +
            '</div>' +
            '<span class="badge badge-ok">实盘借出</span>' +
          '</div>' +
          '<div class="workflow-grid" style="margin-top:10px;">' +
            '<div class="panel-card" style="padding:14px;">' +
              '<div id="real-borrow-reader-picker"></div>' +
            '</div>' +
            '<div class="panel-card" style="padding:14px;">' +
              '<div id="real-borrow-book-picker"></div>' +
              '<div id="real-borrow-copy-slot">' + buildBorrowCopyHtml() + '</div>' +
            '</div>' +
          '</div>' +
          '<div id="real-borrow-preview-slot">' + buildBorrowPreviewHtml() + '</div>' +
          '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:14px;">' +
            '<button type="button" class="btn btn-primary" id="open-real-borrow-confirm-btn"' + (canOpenBorrowModal ? '' : ' disabled') + '>' +
              '核对无误，打开借书确认' +
            '</button>' +
            '<span class="field-hint">所有规则由 C++ 核心复验，写入失败或日期跨日均不会悄然重试。</span>' +
          '</div>' +
        '</div>'
      );
    }

    function buildReturnNoticeHtml() {
      var rt = circState.returnTab;
      if (!rt.lastReturnedNotice) {
        return '';
      }
      var n = rt.lastReturnedNotice;
      var jumpFeeHtml = (n.showJumpFees && n.readerId > 0)
        ? '<div style="margin-top:8px;"><button type="button" class="btn btn-secondary btn-sm" data-real-jump-fees-reader="' + esc(n.readerId) + '">前往费用页核对／缴费</button></div>'
        : '';
      return (
        '<div class="callout ' + (n.hasUnpaidFine ? 'callout-warn' : 'callout-ok') + '" style="margin-bottom:14px;">' +
          '<strong>' + esc(n.title) + '</strong><br>' +
          esc(n.message) +
          jumpFeeHtml +
        '</div>'
      );
    }

    function buildReturnResultHtml() {
      var rt = circState.returnTab;
      if (rt.lookupLoading) {
        return '<div class="callout callout-neutral" style="margin-top:14px;">正在从本机后台查询最新借阅记录…</div>';
      }
      if (rt.lookupError) {
        return (
          '<div class="callout callout-danger" style="margin-top:14px;">' +
            '<strong>' + esc(rt.lookupError.code || 'ReturnLookupFailed') + '</strong><br>' +
            esc(rt.lookupError.message || '未找到匹配记录。') +
          '</div>'
        );
      }
      if (!rt.lookupResult) {
        if (rt.lookupMode !== 'byReader' && trimSpaces(rt.queryInput) !== '') {
          return '<p class="empty-hint" style="margin-top:14px;">输入已变更，请点击“查询待还记录”按新编号重新查找并核对。</p>';
        }
        return '<p class="empty-hint" style="margin-top:14px;">请先按馆藏编号、借阅编号或读者检索要归还的在借记录。</p>';
      }
      var res = rt.lookupResult;
      if (res.mode !== rt.lookupMode) {
        return '<p class="empty-hint" style="margin-top:14px;">已切换查找方式，请按当前方式重新检索待还记录。</p>';
      }
      if (res.mode === 'byCopy') {
        if (!res.activeLoan) {
          return (
            '<div class="callout callout-neutral" style="margin-top:14px;">' +
              '<strong>馆藏 #' + esc(res.copy.id) + ' 当前在架未借出</strong><br>' +
              '《' + esc(res.copy.bookTitle) + '》（' + esc(res.copy.locationText) + '）当前没有未归还的借阅记录，无需办理还书。' +
            '</div>'
          );
        }
        return renderSelectedReturnLoanPanel(res.activeLoan);
      }
      if (res.mode === 'byLoan') {
        if (res.alreadyReturned && res.loan) {
          return (
            '<div class="callout callout-neutral" style="margin-top:14px;">' +
              '<strong>借阅 #' + esc(res.loan.loanId) + ' 已于 ' + esc(res.loan.returnedOn) + ' 归还</strong><br>' +
              '《' + esc(res.loan.bookTitle) + '》（馆藏 #' + esc(res.loan.copyId) + '） · 读者 #' + esc(res.loan.readerId) + ' ' + esc(res.loan.readerName) + '，无需重复归还。' +
            '</div>'
          );
        }
        return res.loan ? renderSelectedReturnLoanPanel(res.loan) : '';
      }
      var items = res.items || [];
      if (items.length === 0) {
        return (
          '<div class="callout callout-neutral" style="margin-top:14px;">' +
            '<strong>#' + esc(res.reader.id) + ' ' + esc(res.reader.name) + ' 当前没有未归还借阅</strong>' +
          '</div>'
        );
      }
      var rows = items.map(function (loan) {
        var picked = rt.selectedLoanId === loan.loanId;
        return (
          '<tr' + (picked ? ' class="is-selected"' : '') + '>' +
            '<td class="mono">#' + esc(loan.loanId) + '</td>' +
            '<td class="mono">#' + esc(loan.copyId) + '</td>' +
            '<td><strong>《' + esc(loan.bookTitle) + '》</strong><div class="cell-sub">' + esc(loan.copyLocationText) + '</div></td>' +
            '<td class="mono">' + esc(loan.borrowedOn) + ' → ' + esc(loan.dueOn) + '</td>' +
            '<td>' + renderLoanFineCell(loan) + '</td>' +
            '<td><button type="button" class="btn ' + (picked ? 'btn-primary' : 'btn-secondary') + ' btn-sm" data-real-pick-return-loan="' + esc(loan.loanId) + '">' + (picked ? '已锁定此笔' : '选中归还') + '</button></td>' +
          '</tr>'
        );
      }).join('');
      var pickHint = !rt.selectedLoanId
        ? '<div class="callout callout-warn" style="margin-top:10px;">该读者共有 ' + esc(items.length) + ' 笔在借图书，请先在下方列表点击“选中归还”明确锁定要归还的那一笔。</div>'
        : '';
      var pickedLoan = items.find(function (l) { return l.loanId === rt.selectedLoanId; }) || null;
      return (
        pickHint +
        '<div class="table-wrap" style="margin-top:12px;">' +
          '<table class="data-table">' +
            '<thead><tr><th>借阅号</th><th>副本号</th><th>书名／位置</th><th>借出／应还</th><th>费用状态</th><th>操作</th></tr></thead>' +
            '<tbody>' + rows + '</tbody>' +
          '</table>' +
        '</div>' +
        (pickedLoan ? renderSelectedReturnLoanPanel(pickedLoan) : '')
      );
    }

    function buildReturnTabHtml() {
      var rt = circState.returnTab;
      var modeTabs =
        '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">' +
          '<button type="button" class="btn ' + (rt.lookupMode === 'byCopy' ? 'btn-primary' : 'btn-secondary') + ' btn-sm" data-real-return-mode="byCopy">按馆藏副本编号</button>' +
          '<button type="button" class="btn ' + (rt.lookupMode === 'byLoan' ? 'btn-primary' : 'btn-secondary') + ' btn-sm" data-real-return-mode="byLoan">按借阅记录编号</button>' +
          '<button type="button" class="btn ' + (rt.lookupMode === 'byReader' ? 'btn-primary' : 'btn-secondary') + ' btn-sm" data-real-return-mode="byReader">按读者查在借</button>' +
        '</div>';

      var querySection = '';
      if (rt.lookupMode === 'byReader') {
        querySection = '<div id="real-return-reader-picker"></div>';
      } else {
        var inputLabel = rt.lookupMode === 'byCopy' ? '输入馆藏副本编号（正整数，如 104）' : '输入借阅记录编号（正整数，如 1002）';
        querySection =
          '<form id="real-return-lookup-form" style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;">' +
            '<div style="flex:1;min-width:220px;">' +
              '<label class="field-label" for="real-return-query-input">' + esc(inputLabel) + '</label>' +
              '<input id="real-return-query-input" class="text-input" type="text" value="' + esc(rt.queryInput) + '" placeholder="' + esc(rt.lookupMode === 'byCopy' ? '例如：104' : '例如：1002') + '">' +
            '</div>' +
            '<button type="submit" class="btn btn-primary" id="real-return-lookup-submit-btn">查询待还记录</button>' +
          '</form>';
      }

      return (
        '<div class="panel-card">' +
          '<div class="section-header">' +
            '<div>' +
              '<h3 class="section-title">真实办理还书</h3>' +
              '<div class="cell-sub">支持按馆藏副本、借阅记录号或读者定位未归还借阅；先锁定单笔再确认还书并持久化</div>' +
            '</div>' +
            '<span class="badge badge-ok">实盘归还</span>' +
          '</div>' +
          '<div id="real-return-notice-slot">' + buildReturnNoticeHtml() + '</div>' +
          modeTabs +
          querySection +
          '<div id="real-return-result-slot">' + buildReturnResultHtml() + '</div>' +
        '</div>'
      );
    }

    function buildRenewListHtml() {
      var rn = circState.renewTab;
      if (!(rn.readerId > 0)) {
        return '<p class="empty-hint" style="margin-top:14px;">请先搜索并选定需要续借的读者，系统将列出其全部在借图书与逐笔续借资格。</p>';
      }
      if (rn.loading) {
        return '<div class="callout callout-neutral" style="margin-top:14px;">正在从本机后台读取读者 #' + esc(rn.readerId) + ' 的在借记录与续借窗口…</div>';
      }
      if (rn.error) {
        return (
          '<div class="callout callout-danger" style="margin-top:14px;">' +
            '<strong>' + esc(rn.error.code || 'RenewListFailed') + '</strong><br>' +
            esc(rn.error.message || '加载读者在借记录失败。') +
          '</div>'
        );
      }
      if (!rn.data) {
        return '';
      }
      var r = rn.data.reader;
      var items = rn.data.items || [];
      var elig = r.eligibility || {};
      var eligValid = Boolean(
        elig &&
        elig.evaluationValid !== false &&
        elig.status !== 'InvalidDate' &&
        elig.status !== 'ReaderNotFound' &&
        typeof elig.overdueCount === 'number' &&
        !isNaN(elig.overdueCount) &&
        typeof elig.unpaidFineCents === 'number' &&
        !isNaN(elig.unpaidFineCents)
      );
      var calloutCls = !eligValid || elig.status === 'ReaderDisabled' || (eligValid && (elig.overdueCount > 0 || elig.unpaidFineCents > 0))
        ? 'callout-danger'
        : ((elig.canBorrow && elig.status === 'Ok') ? 'callout-ok' : 'callout-warn');
      var summaryTitle = eligValid
        ? ('<strong>#' + esc(r.id) + ' ' + esc(r.name) + '</strong> · 在借 ' + esc(items.length) + ' 册 · ' + esc(elig.reasonText))
        : ('<strong>#' + esc(r.id) + ' ' + esc(r.name) + '</strong> · 资格与费用暂无法判定 · ' + esc(elig.reasonText || '存在异常日期，暂不可续借'));
      var readerSummary =
        '<div class="callout ' + calloutCls + '" style="margin-top:12px;">' +
          summaryTitle +
        '</div>';

      if (items.length === 0) {
        return readerSummary + '<p class="empty-hint" style="margin-top:12px;">该读者当前无在借图书，暂无可续借记录。</p>';
      }
      var rows = items.map(function (loan) {
        var rInfo = loan.renewal || {};
        var eligible = Boolean(rInfo.evaluationValid && rInfo.eligible);
        var statusBadge = eligible
          ? badgeHtml('ok', '可续借（→ ' + rInfo.newDueOn + '）')
          : badgeHtml(rInfo.status === 'NotYetOpen' ? 'warn' : 'danger', rInfo.status || '不可续借');
        var windowNote = rInfo.status === 'NotYetOpen' && rInfo.openOn
          ? '<div class="cell-sub mono">最早开放续借日：' + esc(rInfo.openOn) + '（到期前 15 天窗口）</div>'
          : '<div class="cell-sub">' + esc(rInfo.reasonMessage || '') + '</div>';
        return (
          '<tr>' +
            '<td class="mono">#' + esc(loan.loanId) + '</td>' +
            '<td class="mono">#' + esc(loan.copyId) + '</td>' +
            '<td><strong>《' + esc(loan.bookTitle) + '》</strong><div class="cell-sub">' + esc(loan.copyLocationText) + '</div></td>' +
            '<td class="mono">' + esc(loan.borrowedOn) + ' → ' + esc(loan.dueOn) + '</td>' +
            '<td class="mono">' + esc(loan.renewalCount) + ' / ' + esc(loan.maxRenewals) + '</td>' +
            '<td>' + statusBadge + windowNote + '</td>' +
            '<td>' +
              '<button type="button" class="btn ' + (eligible ? 'btn-primary' : 'btn-secondary') + ' btn-sm" ' +
                'data-open-real-renew-confirm="' + esc(loan.loanId) + '"' + (eligible ? '' : ' disabled') + '>' +
                '续借 30 天' +
              '</button>' +
            '</td>' +
          '</tr>'
        );
      }).join('');
      return (
        readerSummary +
        '<div class="table-wrap" style="margin-top:12px;">' +
          '<table class="data-table">' +
            '<thead><tr><th>借阅号</th><th>副本号</th><th>书名／位置</th><th>借出／原应还</th><th>已续借</th><th>续借窗口判定</th><th>操作</th></tr></thead>' +
            '<tbody>' + rows + '</tbody>' +
          '</table>' +
        '</div>'
      );
    }

    function buildRenewTabHtml() {
      return (
        '<div class="panel-card">' +
          '<div class="section-header">' +
            '<div>' +
              '<h3 class="section-title">真实办理续借</h3>' +
              '<div class="cell-sub">按读者加载实时在借清单与 C++ 核心续借窗口（每笔最多 2 次、到期前 15 天内开放、续期 30 天）</div>' +
            '</div>' +
            '<span class="badge badge-ok">实盘续借</span>' +
          '</div>' +
          '<div style="margin-top:10px;">' +
            '<div id="real-renew-reader-picker"></div>' +
          '</div>' +
          '<div id="real-renew-list-slot">' + buildRenewListHtml() + '</div>' +
        '</div>'
      );
    }

    function mountPickers() {
      if (!host.isPageActive()) return;
      var activeErr = host.getInitError() || circState.healthError;
      if (activeErr) return;

      if (circState.tab === 'borrow') {
        var brEl = document.getElementById('real-borrow-reader-picker');
        if (brEl && global.LibraryReaderPicker) {
          pickers.borrowReader = global.LibraryReaderPicker.create({
            mountEl: brEl,
            inputId: 'real-borrow-reader-input',
            listId: 'real-borrow-reader-listbox',
            clearBtnId: 'real-borrow-reader-clear-btn',
            statusId: 'real-borrow-reader-status',
            mode: 'borrow',
            labelText: '1. 搜索并明确选择借阅读者（支持中文／英文姓名或读者编号）',
            initialReaderId: circState.borrow.readerId,
            initialQuery: circState.borrow.readerQuery,
            initialItem: circState.borrow.readerItem,
            asyncSearch: function (kw, done) {
              httpApi.listReaders({ keyword: kw, filter: 'all' }).then(function (data) {
                done(null, data.items || []);
              }).catch(function (err) {
                done(err);
              });
            },
            onQueryChange: function (q) {
              circState.borrow.readerQuery = q;
            },
            onSelectionChange: function (selectedId, item) {
              circState.selectionSeq += 1;
              circState.borrow.readerId = selectedId;
              circState.borrow.readerItem = item || null;
              if (!selectedId) {
                // 保留用户正在输入的 query，绝不在 input/compositionstart 回调中重建或清空输入节点
                clearBorrowPreview();
                updateBorrowPreviewSlot();
                return;
              }
              circState.borrow.readerQuery = item ? ('#' + item.id + ' ' + item.name) : ('#' + selectedId);
              if (circState.borrow.copyId > 0) {
                fetchBorrowPreview(selectedId, circState.borrow.copyId);
              } else {
                updateBorrowPreviewSlot();
              }
            }
          });
        }

        var bbEl = document.getElementById('real-borrow-book-picker');
        if (bbEl && global.LibraryBookPicker) {
          pickers.borrowBook = global.LibraryBookPicker.create({
            mountEl: bbEl,
            inputId: 'real-borrow-book-input',
            listId: 'real-borrow-book-listbox',
            clearBtnId: 'real-borrow-book-clear-btn',
            statusId: 'real-borrow-book-status',
            labelText: '2. 搜索并选定书籍（支持书名、作者或书籍编号）',
            initialBookId: circState.borrow.bookId,
            initialQuery: circState.borrow.bookQuery,
            initialItem: circState.borrow.bookItem,
            asyncSearch: function (kw, done) {
              httpApi.searchBooksForPicker(kw).then(function (items) {
                done(null, items || []);
              }).catch(function (err) {
                done(err);
              });
            },
            onQueryChange: function (q) {
              circState.borrow.bookQuery = q;
            },
            onSelectionChange: function (selectedId, item) {
              circState.selectionSeq += 1;
              circState.borrow.bookId = selectedId;
              circState.borrow.bookItem = item || null;
              circState.borrow.copyId = null;
              if (selectedId && item) {
                circState.borrow.bookQuery = '#' + item.id + ' 《' + item.title + '》';
              }
              fetchBorrowBookDetail(selectedId, 0);
            }
          });
        }
      } else if (circState.tab === 'return' && circState.returnTab.lookupMode === 'byReader') {
        var rrEl = document.getElementById('real-return-reader-picker');
        if (rrEl && global.LibraryReaderPicker) {
          pickers.returnReader = global.LibraryReaderPicker.create({
            mountEl: rrEl,
            inputId: 'real-return-reader-input',
            listId: 'real-return-reader-listbox',
            clearBtnId: 'real-return-reader-clear-btn',
            statusId: 'real-return-reader-status',
            mode: 'borrow',
            labelText: '搜索并选择要归还图书的读者',
            initialReaderId: circState.returnTab.readerId,
            initialQuery: circState.returnTab.readerQuery,
            initialItem: circState.returnTab.readerItem,
            asyncSearch: function (kw, done) {
              httpApi.listReaders({ keyword: kw, filter: 'all' }).then(function (data) {
                done(null, data.items || []);
              }).catch(function (err) {
                done(err);
              });
            },
            onQueryChange: function (q) {
              circState.returnTab.readerQuery = q;
            },
            onSelectionChange: function (selectedId, item) {
              circState.selectionSeq += 1;
              circState.returnTab.readerId = selectedId;
              circState.returnTab.readerItem = item || null;
              if (!selectedId) {
                invalidateReturnLookupState();
                updateReturnResultSlot();
                return;
              }
              circState.returnTab.readerQuery = item ? ('#' + item.id + ' ' + item.name) : ('#' + selectedId);
              runReturnLookup('byReader', selectedId);
            }
          });
        }
      } else if (circState.tab === 'renew') {
        var rnEl = document.getElementById('real-renew-reader-picker');
        if (rnEl && global.LibraryReaderPicker) {
          pickers.renewReader = global.LibraryReaderPicker.create({
            mountEl: rnEl,
            inputId: 'real-renew-reader-input',
            listId: 'real-renew-reader-listbox',
            clearBtnId: 'real-renew-reader-clear-btn',
            statusId: 'real-renew-reader-status',
            mode: 'renew',
            labelText: '搜索并选择需要续借的读者',
            initialReaderId: circState.renewTab.readerId,
            initialQuery: circState.renewTab.readerQuery,
            initialItem: circState.renewTab.readerItem,
            asyncSearch: function (kw, done) {
              httpApi.listReaders({ keyword: kw, filter: 'all' }).then(function (data) {
                done(null, data.items || []);
              }).catch(function (err) {
                done(err);
              });
            },
            onQueryChange: function (q) {
              circState.renewTab.readerQuery = q;
            },
            onSelectionChange: function (selectedId, item) {
              circState.selectionSeq += 1;
              circState.renewTab.readerId = selectedId;
              circState.renewTab.readerItem = item || null;
              if (!selectedId) {
                fetchRenewLoans(0);
                return;
              }
              circState.renewTab.readerQuery = item ? ('#' + item.id + ' ' + item.name) : ('#' + selectedId);
              fetchRenewLoans(selectedId);
            }
          });
        }
      }
    }

    function bindBorrowCopySelectEvent() {
      var copySel = document.getElementById('real-borrow-copy-select');
      if (copySel && !copySel._circChangeBound) {
        copySel._circChangeBound = true;
        copySel.addEventListener('change', function () {
          var nextCopyId = parsePositiveInt(copySel.value);
          circState.borrow.copyId = nextCopyId > 0 ? nextCopyId : null;
          if (circState.borrow.readerId > 0 && circState.borrow.copyId > 0) {
            fetchBorrowPreview(circState.borrow.readerId, circState.borrow.copyId);
          } else {
            clearBorrowPreview();
            updateBorrowPreviewSlot();
          }
        });
      }
    }

    function bindPageEvents() {
      bindBorrowCopySelectEvent();

      var returnInput = document.getElementById('real-return-query-input');
      if (returnInput && !returnInput._circInputBound) {
        returnInput._circInputBound = true;
        var handleReturnInputEdit = function () {
          circState.returnTab.queryInput = returnInput.value;
          // 编号变更或组合输入时立即作废旧结果与选中借阅，绝不重建输入节点或丢失正在输入的文字
          invalidateReturnLookupState();
          updateReturnResultSlot();
        };
        returnInput.addEventListener('input', handleReturnInputEdit);
        returnInput.addEventListener('compositionstart', handleReturnInputEdit);
      }
    }

    function handleSubmit(target) {
      if (!target || !host.isPageActive()) {
        return false;
      }
      if (target.id === 'real-return-lookup-form') {
        var inputEl = document.getElementById('real-return-query-input');
        if (inputEl) {
          circState.returnTab.queryInput = trimSpaces(inputEl.value);
        }
        runReturnLookup(circState.returnTab.lookupMode, circState.returnTab.queryInput);
        return true;
      }
      return false;
    }

    function renderPage() {
      destroyPickers();
      var initErr = host.getInitError();
      var activeErr = circState.healthError || initErr;
      if (activeErr) {
        var missingNotice = activeErr.code === 'FileNotFound'
          ? '<div style="margin-top:12px;display:flex;gap:10px;flex-wrap:wrap;align-items:center;">' +
              '<button type="button" class="btn btn-secondary btn-sm" data-jump-books-page="1">前往「图书与馆藏」新建首次书库</button>' +
              '<span class="field-hint">借还页不会在缺库时自动建空库。</span>' +
            '</div>'
          : '';
        var corruptNotice = activeErr.code === 'InvalidDataFile'
          ? '<p style="margin:10px 0 0;font-size:12.5px;color:var(--danger-text);font-weight:600;">数据文件损坏或未通过校验时，系统不会按空库覆盖或创建借还记录，请修复后再重试。</p>'
          : '';
        dom.contentPane.innerHTML =
          '<div class="panel-card">' +
            '<div class="section-header">' +
              '<h3 class="section-title">本机借还工作台初始化失败</h3>' +
              '<button type="button" class="btn btn-primary btn-sm" id="retry-real-circ-health-btn">重试连接</button>' +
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

      var tabBar =
        '<div class="panel-card" style="margin-bottom:14px;">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">' +
            '<div role="tablist" aria-label="借还办理工作模式" style="display:flex;gap:8px;flex-wrap:wrap;">' +
              '<button type="button" role="tab" aria-selected="' + (circState.tab === 'borrow' ? 'true' : 'false') + '" class="btn ' + (circState.tab === 'borrow' ? 'btn-primary' : 'btn-secondary') + '" data-circ-tab="borrow">借书</button>' +
              '<button type="button" role="tab" aria-selected="' + (circState.tab === 'return' ? 'true' : 'false') + '" class="btn ' + (circState.tab === 'return' ? 'btn-primary' : 'btn-secondary') + '" data-circ-tab="return">还书</button>' +
              '<button type="button" role="tab" aria-selected="' + (circState.tab === 'renew' ? 'true' : 'false') + '" class="btn ' + (circState.tab === 'renew' ? 'btn-primary' : 'btn-secondary') + '" data-circ-tab="renew">续借</button>' +
            '</div>' +
            '<div style="display:flex;gap:8px;align-items:center;">' +
              '<span id="real-circ-date-badge" class="badge badge-neutral mono">后台日期：' + esc(circState.localDate || '待核对') + '</span>' +
              '<button type="button" class="btn btn-secondary btn-sm" id="refresh-real-circ-btn">刷新当前状态</button>' +
            '</div>' +
          '</div>' +
        '</div>';

      var activeBody = '';
      if (circState.tab === 'borrow') {
        activeBody = buildBorrowTabHtml();
      } else if (circState.tab === 'return') {
        activeBody = buildReturnTabHtml();
      } else {
        activeBody = buildRenewTabHtml();
      }

      dom.contentPane.innerHTML = tabBar + activeBody;
      mountPickers();
      bindPageEvents();
    }

    // ==================== 共享确认弹窗（借书／还书／续借） ====================
    function summarizeReturnOutcome(result, s) {
      var r = result || {};
      var retLoan = r.loan || {};
      var retFine = retLoan.fine || {};
      var readerElig = (r.reader && r.reader.eligibility) ? r.reader.eligibility : null;
      var loanFineValid = Boolean(retFine.fineValid);
      var loanUnpaidCents = loanFineValid && typeof retFine.unpaidCents === 'number' ? retFine.unpaidCents : null;
      var loanHasUnpaid = Boolean(loanFineValid && loanUnpaidCents > 0);
      var loanYuan = loanFineValid
        ? (retFine.unpaidYuan || httpApi.formatYuan(loanUnpaidCents || 0))
        : '暂无法判定（待核对）';

      var readerEvalValid = Boolean(readerElig && readerElig.evaluationValid);
      var readerStatus = (readerElig && readerElig.status) ? readerElig.status : 'InvalidDate';
      var readerTotalCents = readerEvalValid && typeof readerElig.unpaidFineCents === 'number'
        ? readerElig.unpaidFineCents
        : null;
      var readerOverdueCount = readerEvalValid && typeof readerElig.overdueCount === 'number'
        ? readerElig.overdueCount
        : null;
      var readerActiveCount = readerElig && typeof readerElig.activeCount === 'number'
        ? readerElig.activeCount
        : null;
      var readerMaxLoans = readerElig && typeof readerElig.maxActiveLoans === 'number'
        ? readerElig.maxActiveLoans
        : 3;
      var readerTotalYuan = readerEvalValid
        ? httpApi.formatYuan(readerTotalCents || 0)
        : '暂无法判定（待核对）';

      var loanDebtSummary = !loanFineValid
        ? '待核对（本笔存在异常日期或金额边界，暂无法判定本笔欠费）'
        : (loanHasUnpaid
            ? (loanYuan + '（已随本次归还停止继续计费，仍待缴清）')
            : (readerEvalValid && readerTotalCents === 0 && (readerOverdueCount || 0) === 0
                ? '¥0.00（本笔无未结清逾期费用）'
                : '¥0.00（仅本笔未产生逾期欠费）'));

      var readerDebtSummary = '';
      var eligibilitySummary = '';
      var hasAnyWarning = !loanFineValid || loanHasUnpaid || !readerEvalValid;

      if (!readerEvalValid) {
        readerDebtSummary = '待核对（读者整体费用暂无法判定，请检查异常日期或缴费记录）';
        eligibilitySummary = (readerElig && readerElig.reasonText) ||
          '借阅资格暂无法判定，核对确认前暂不可借新书或续借。';
      } else if (readerStatus === 'HasOverdueAndUnpaidFine') {
        hasAnyWarning = true;
        readerDebtSummary = '合计未结清 ' + readerTotalYuan + '（正常还书不会自动减免或缴清其他在借／历史欠费）';
        eligibilitySummary = '借阅受限：另有 ' + readerOverdueCount + ' 册逾期未还，且整体仍欠 ' + readerTotalYuan + '，归还并缴清前暂不可借书或续借。';
      } else if (readerStatus === 'HasUnpaidFine') {
        hasAnyWarning = true;
        readerDebtSummary = '合计未结清 ' + readerTotalYuan + '（含其他已还／历史欠费，正常还书不会自动缴清）';
        eligibilitySummary = (readerActiveCount === 0
          ? '名下图书已全部归还（在借 0 / ' + readerMaxLoans + ' 册），但仍有未结清欠费 ' + readerTotalYuan + '，缴清前暂不可借书或续借。'
          : '借阅受限：仍有未结清欠费 ' + readerTotalYuan + '（在借 ' + readerActiveCount + ' / ' + readerMaxLoans + ' 册），缴清前暂不可借书或续借。');
      } else if (readerStatus === 'HasOverdue') {
        hasAnyWarning = true;
        readerDebtSummary = '¥0.00（整体费用已结清）';
        eligibilitySummary = '借阅受限：整体欠费虽已结清，但仍有 ' + readerOverdueCount + ' 册逾期未还，归还全部逾期图书前暂不可借书或续借。';
      } else if (readerStatus === 'LimitReached') {
        hasAnyWarning = true;
        readerDebtSummary = '¥0.00（读者名下无未结清逾期费用）';
        eligibilitySummary = '借阅受限：当前在借已满上限（' + readerActiveCount + ' / ' + readerMaxLoans + ' 册），请先归还其他在借图书后才可再借。';
      } else if (readerStatus === 'ReaderDisabled') {
        hasAnyWarning = true;
        readerDebtSummary = readerTotalCents > 0
          ? ('合计未结清 ' + readerTotalYuan + '（读者已停用，仍可办理还书与缴费）')
          : '¥0.00（读者名下无未结清逾期费用）';
        eligibilitySummary = (readerElig && readerElig.reasonText) ||
          '该读者当前已被停用，重新启用前暂不可借新书或续借。';
      } else {
        readerDebtSummary = '¥0.00（读者名下无未结清逾期费用）';
        eligibilitySummary = '资格正常（在借 ' + (readerActiveCount != null ? readerActiveCount : 0) + ' / ' + readerMaxLoans + ' 册，无逾期且无欠费）';
      }

      var noticeTitle = hasAnyWarning
        ? ('已办理归还（借阅 #' + r.loanId + '）· ' +
            (!loanFineValid || !readerEvalValid ? '费用与资格待核对' : '请留意读者整体欠费／借阅资格'))
        : ('已办理归还（借阅 #' + r.loanId + '）');

      var noticeMessage =
        '《' + s.bookTitle + '》（馆藏 #' + s.copyId + '）已于 ' + r.returnedOn + ' 归还入架。' +
        '本笔借阅欠费：' + loanDebtSummary + '；读者整体未结清欠费：' + readerDebtSummary + '；当前资格：' + eligibilitySummary;

      return {
        toneWarn: hasAnyWarning,
        showJumpFees: Boolean(!loanFineValid || loanHasUnpaid || !readerEvalValid || (readerTotalCents || 0) > 0),
        loanDebtSummary: loanDebtSummary,
        readerDebtSummary: readerDebtSummary,
        eligibilitySummary: eligibilitySummary,
        noticeTitle: noticeTitle,
        noticeMessage: noticeMessage
      };
    }

    function renderModal() {
      var m = circState.modal;
      if (!m.open || !dom.writeModalBackdrop) return;
      var s = m.snapshot || {};
      var actionLabel = m.action === 'borrow' ? '确认办理借书' : (m.action === 'return' ? '确认办理还书' : '确认办理续借');

      if (m.step === 'submitting') {
        dom.writeModalKicker.className = 'badge badge-warn';
        dom.writeModalKicker.textContent = '正在提交写入本机 library.txt';
        dom.writeModalTitle.textContent = actionLabel + ' · 保存中';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-neutral">' +
            '<strong>正在等待本机 C++ 后台写盘并确认…</strong><br>' +
            '写入完成前请勿关闭窗口，系统已锁定防重复提交。' +
          '</div>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-primary" disabled>保存写入中…</button>';
        return;
      }

      if (m.step === 'success') {
        var r = m.result || {};
        dom.writeModalKicker.className = 'badge badge-ok';
        dom.writeModalKicker.textContent = '已持久化保存';
        if (m.action === 'borrow') {
          dom.writeModalTitle.textContent = '借书成功 · 借阅 #' + r.loanId;
          dom.writeModalBody.innerHTML =
            '<div class="callout callout-ok" style="margin-bottom:12px;">' +
              '<strong>新借阅记录已写入 library.txt</strong><br>' +
              '读者 #' + esc(s.readerId) + ' ' + esc(s.readerName) + ' 已借出《' + esc(s.bookTitle) + '》（馆藏 #' + esc(s.copyId) + '）。' +
            '</div>' +
            '<div class="kv-grid">' +
              '<span class="kv-label">借阅编号</span><span class="kv-value mono">#' + esc(r.loanId) + '</span>' +
              '<span class="kv-label">借出日期</span><span class="kv-value mono">' + esc(r.borrowedOn) + '</span>' +
              '<span class="kv-label">应还日期</span><span class="kv-value mono">' + esc(r.dueOn) + '</span>' +
            '</div>';
        } else if (m.action === 'return') {
          var retSummary = summarizeReturnOutcome(r, s);
          var jumpFeesModalBtn = (retSummary.showJumpFees && s.readerId > 0)
            ? '<div style="margin-top:8px;"><button type="button" class="btn btn-secondary btn-sm" id="circ-return-jump-fees-btn" data-real-jump-fees-reader="' + esc(s.readerId) + '">前往费用页核对／缴费</button></div>'
            : '';
          var extraFineNote = retSummary.toneWarn
            ? '<div class="callout callout-warn" style="margin-top:12px;">' +
                '<strong>读者整体欠费与资格提示</strong><br>' +
                esc(retSummary.eligibilitySummary) +
                jumpFeesModalBtn +
              '</div>'
            : '';
          dom.writeModalTitle.textContent = '还书成功 · 借阅 #' + r.loanId;
          dom.writeModalBody.innerHTML =
            '<div class="callout callout-ok" style="margin-bottom:12px;">' +
              '<strong>归还记录已写入 library.txt</strong><br>' +
              '《' + esc(s.bookTitle) + '》（馆藏 #' + esc(s.copyId) + '）已于 ' + esc(r.returnedOn) + ' 归还入架。' +
            '</div>' +
            '<div class="kv-grid">' +
              '<span class="kv-label">借阅编号</span><span class="kv-value mono">#' + esc(r.loanId) + '</span>' +
              '<span class="kv-label">归还日期</span><span class="kv-value mono">' + esc(r.returnedOn) + '</span>' +
              '<span class="kv-label">本笔借阅欠费</span><span class="kv-value mono">' + esc(retSummary.loanDebtSummary) + '</span>' +
              '<span class="kv-label">读者整体欠费</span><span class="kv-value mono">' + esc(retSummary.readerDebtSummary) + '</span>' +
              '<span class="kv-label">当前借阅资格</span><span class="kv-value">' + esc(retSummary.eligibilitySummary) + '</span>' +
            '</div>' +
            extraFineNote;
        } else {
          dom.writeModalTitle.textContent = '续借成功 · 借阅 #' + r.loanId;
          dom.writeModalBody.innerHTML =
            '<div class="callout callout-ok" style="margin-bottom:12px;">' +
              '<strong>续借记录已写入 library.txt</strong><br>' +
              '《' + esc(s.bookTitle) + '》（借阅 #' + esc(r.loanId) + '）应还日期已从 ' + esc(r.previousDueOn) + ' 顺延至 ' + esc(r.newDueOn) + '。' +
            '</div>' +
            '<div class="kv-grid">' +
              '<span class="kv-label">原应还日期</span><span class="kv-value mono">' + esc(r.previousDueOn) + '</span>' +
              '<span class="kv-label">新应还日期</span><span class="kv-value mono">' + esc(r.newDueOn) + '</span>' +
              '<span class="kv-label">累计续借次数</span><span class="kv-value mono">' + esc(r.renewalCount) + ' / ' + esc(s.maxRenewals || 2) + '</span>' +
            '</div>';
        }
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-primary" id="circ-modal-done-btn">完成</button>';
        return;
      }

      if (m.step === 'stale') {
        var stErr = m.error || {};
        dom.writeModalKicker.className = 'badge badge-warn';
        dom.writeModalKicker.textContent = '确认状态已变化（409 StaleConfirmation）';
        dom.writeModalTitle.textContent = '当前状态与确认弹窗不一致，未写入';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-warn">' +
            '<strong>' + esc(stErr.code || 'StaleConfirmation') + '</strong><br>' +
            esc(stErr.message || '后台基准日期或借阅状态已发生变化，系统已拒绝本次旧快照写入。') +
          '</div>' +
          '<p class="field-hint" style="margin-top:10px;">本弹窗不会自动重试；请点击下方按钮重新拉取最新数据并核对后再决定是否提交。</p>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="circ-modal-cancel-btn">取消关闭</button>' +
          '<button type="button" class="btn btn-primary" id="circ-modal-refresh-stale-btn">刷新最新状态再核对</button>';
        return;
      }

      if (m.step === 'ambiguous') {
        var ambErr = m.error || {};
        dom.writeModalKicker.className = 'badge badge-warn';
        dom.writeModalKicker.textContent = '结果未明（禁止自动重发）';
        dom.writeModalTitle.textContent = actionLabel + ' · 请求超时或连接中断';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-warn">' +
            '<strong>' + esc(ambErr.code || 'WriteTimeout') + '</strong><br>' +
            esc(ambErr.message || '写请求超时或网络状态未明，后台可能已保存或未保存。为防重复提交，系统不会自动重发 POST。') +
          '</div>' +
          '<p class="field-hint" style="margin-top:10px;">请点击“刷新核对最新借还状态”，先以实盘查询为准。</p>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="circ-modal-cancel-btn">关闭</button>' +
          '<button type="button" class="btn btn-primary" id="circ-modal-refresh-stale-btn">刷新核对最新借还状态</button>';
        return;
      }

      if (m.step === 'error') {
        var err = m.error || {};
        dom.writeModalKicker.className = 'badge badge-danger';
        dom.writeModalKicker.textContent = '后台规则拦截或保存失败';
        dom.writeModalTitle.textContent = actionLabel + ' · 未保存';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-danger">' +
            '<strong>' + esc(err.code || 'OperationRejected') + '</strong><br>' +
            esc(err.message || '操作未完成，请核对后台状态后重试。') +
          '</div>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="circ-modal-cancel-btn">关闭</button>' +
          '<button type="button" class="btn btn-primary" id="circ-modal-refresh-stale-btn">刷新最新状态</button>';
        return;
      }

      // confirm step
      dom.writeModalKicker.className = 'badge badge-ok';
      dom.writeModalKicker.textContent = '真实写入确认 · ' + esc(s.expectedAsOf || circState.localDate || '');
      dom.writeModalTitle.textContent = actionLabel;

      if (m.action === 'borrow') {
        dom.writeModalBody.innerHTML =
          '<p style="margin:0 0 10px;">确认把下列实体馆藏正式借出给读者并持久化写入本机文件？</p>' +
          '<div class="kv-grid">' +
            '<span class="kv-label">借阅读者</span><span class="kv-value">#' + esc(s.readerId) + ' ' + esc(s.readerName) + '</span>' +
            '<span class="kv-label">借出书籍</span><span class="kv-value">《' + esc(s.bookTitle) + '》</span>' +
            '<span class="kv-label">馆藏副本</span><span class="kv-value mono">#' + esc(s.copyId) + '（' + esc(s.copyLocationText) + '）</span>' +
            '<span class="kv-label">借出日期</span><span class="kv-value mono">' + esc(s.proposedBorrowedOn) + '</span>' +
            '<span class="kv-label">应还日期</span><span class="kv-value mono">' + esc(s.proposedDueOn) + '（30 天）</span>' +
          '</div>';
      } else if (m.action === 'return') {
        var f = s.fine || {};
        var returnNote = f.fineValid && f.unpaidCents > 0
          ? '<div class="callout callout-warn" style="margin-top:10px;">归还后读者仍欠逾期费 ' + esc(f.unpaidYuan) + '，可后续结清。</div>'
          : '';
        dom.writeModalBody.innerHTML =
          '<p style="margin:0 0 10px;">确认将下列在借馆藏正式办理归还并写入本机文件？</p>' +
          '<div class="kv-grid">' +
            '<span class="kv-label">借阅编号</span><span class="kv-value mono">#' + esc(s.loanId) + '</span>' +
            '<span class="kv-label">借阅读者</span><span class="kv-value">#' + esc(s.readerId) + ' ' + esc(s.readerName) + '</span>' +
            '<span class="kv-label">归还馆藏</span><span class="kv-value">#' + esc(s.copyId) + ' 《' + esc(s.bookTitle) + '》</span>' +
            '<span class="kv-label">借出／应还</span><span class="kv-value mono">' + esc(s.borrowedOn) + ' → ' + esc(s.expectedDueOn) + '</span>' +
            '<span class="kv-label">归还日期</span><span class="kv-value mono">' + esc(s.expectedAsOf) + '</span>' +
          '</div>' +
          returnNote;
      } else {
        dom.writeModalBody.innerHTML =
          '<p style="margin:0 0 10px;">确认将下列在借记录顺延续借 30 天并写入本机文件？</p>' +
          '<div class="kv-grid">' +
            '<span class="kv-label">借阅编号</span><span class="kv-value mono">#' + esc(s.loanId) + '</span>' +
            '<span class="kv-label">借阅读者</span><span class="kv-value">#' + esc(s.readerId) + ' ' + esc(s.readerName) + '</span>' +
            '<span class="kv-label">续借图书</span><span class="kv-value">#' + esc(s.copyId) + ' 《' + esc(s.bookTitle) + '》</span>' +
            '<span class="kv-label">已续借次数</span><span class="kv-value mono">' + esc(s.expectedRenewalCount) + ' → ' + esc(Number(s.expectedRenewalCount) + 1) + ' / ' + esc(s.maxRenewals || 2) + '</span>' +
            '<span class="kv-label">原应还 → 新应还</span><span class="kv-value mono">' + esc(s.expectedDueOn) + ' → ' + esc(s.proposedNewDueOn) + '</span>' +
          '</div>';
      }

      dom.writeModalFooter.innerHTML =
        '<button type="button" class="btn btn-secondary" id="circ-modal-cancel-btn">取消</button>' +
        '<button type="button" class="btn btn-primary" id="circ-modal-submit-btn">' + esc(actionLabel) + '</button>';
    }

    function openConfirmModal(action, snapshot) {
      circState.modal = {
        open: true,
        action: action,
        step: 'confirm',
        snapshot: snapshot,
        result: null,
        error: null
      };
      renderModal();
      host.showSharedModal();
    }

    function closeModal(force) {
      if (!circState.modal.open) return;
      if (!force && circState.modal.step === 'submitting') return;
      circState.modal = {
        open: false,
        action: '',
        step: 'confirm',
        snapshot: null,
        result: null,
        error: null
      };
      host.hideSharedModal();
      updateBorrowConfirmButtonState();
    }

    function reloadAfterWriteOrStale() {
      circState.postSaveSeq += 1;
      var action = circState.modal.action;

      if (action === 'borrow') {
        if (circState.borrow.readerId > 0) {
          fetchBorrowReader(circState.borrow.readerId);
        }
        if (circState.borrow.bookId > 0) {
          fetchBorrowBookDetail(circState.borrow.bookId, circState.borrow.copyId);
        }
      } else if (action === 'return') {
        var rt = circState.returnTab;
        if (rt.lookupMode === 'byReader' && rt.readerId > 0) {
          runReturnLookup('byReader', rt.readerId);
        } else if (rt.lookupMode === 'byCopy' && parsePositiveInt(rt.queryInput) > 0) {
          runReturnLookup('byCopy', rt.queryInput);
        } else if (rt.lookupMode === 'byLoan' && parsePositiveInt(rt.queryInput) > 0) {
          runReturnLookup('byLoan', rt.queryInput);
        } else {
          updateReturnNoticeSlot();
          updateReturnResultSlot();
        }
      } else if (action === 'renew') {
        if (circState.renewTab.readerId > 0) {
          fetchRenewLoans(circState.renewTab.readerId);
        }
      }
    }

    function getWriteTimeoutOpt() {
      if (typeof global.__LIBRARY_WRITE_TIMEOUT_MS__ === 'number' &&
          isFinite(global.__LIBRARY_WRITE_TIMEOUT_MS__) &&
          global.__LIBRARY_WRITE_TIMEOUT_MS__ > 0) {
        return { timeoutMs: global.__LIBRARY_WRITE_TIMEOUT_MS__ };
      }
      return undefined;
    }

    function submitModal() {
      var m = circState.modal;
      if (!m.open || m.step !== 'confirm') return;
      var s = m.snapshot;
      if (!s) return;

      m.step = 'submitting';
      m.error = null;
      renderModal();

      var writeOpts = getWriteTimeoutOpt();
      var postPromise;
      if (m.action === 'borrow') {
        postPromise = httpApi.borrowLoan({
          readerId: s.readerId,
          copyId: s.copyId,
          expectedAsOf: s.expectedAsOf
        }, writeOpts);
      } else if (m.action === 'return') {
        postPromise = httpApi.returnLoan(s.loanId, {
          expectedAsOf: s.expectedAsOf,
          expectedDueOn: s.expectedDueOn,
          expectedRenewalCount: s.expectedRenewalCount
        }, writeOpts);
      } else {
        postPromise = httpApi.renewLoan(s.loanId, {
          expectedAsOf: s.expectedAsOf,
          expectedDueOn: s.expectedDueOn,
          expectedRenewalCount: s.expectedRenewalCount
        }, writeOpts);
      }

      return postPromise.then(function (result) {
        if (!circState.modal.open || circState.modal.snapshot !== s) return;
        circState.modal.step = 'success';
        circState.modal.result = result;
        circState.modal.error = null;
        notifyLocalDate(result.asOf);
        if (typeof host.markCrossPageDirty === 'function') {
          host.markCrossPageDirty({ books: true, readers: true, fees: true, statistics: true });
        }

        if (circState.modal.action === 'return') {
          var returnSummary = summarizeReturnOutcome(result, s);
          circState.returnTab.lastReturnedNotice = {
            hasUnpaidFine: returnSummary.toneWarn,
            showJumpFees: returnSummary.showJumpFees,
            readerId: s.readerId,
            title: returnSummary.noticeTitle,
            message: returnSummary.noticeMessage
          };
          circState.returnTab.selectedLoanId = null;
          updateReturnNoticeSlot();
        }

        renderModal();
        reloadAfterWriteOrStale();
        announce(s.bookTitle ? ('借还办理成功：' + s.bookTitle) : '借还办理成功');
      }).catch(function (err) {
        if (!circState.modal.open || circState.modal.snapshot !== s) return;
        var code = err && err.code ? err.code : 'OperationFailed';
        if (code === 'StaleConfirmation') {
          circState.modal.step = 'stale';
        } else if (code === 'WriteTimeout' || code === 'NetworkUncertain') {
          circState.modal.step = 'ambiguous';
        } else {
          circState.modal.step = 'error';
        }
        circState.modal.error = err || { code: code, message: '提交保存失败。' };
        renderModal();
      });
    }

    function findSelectedReturnLoan() {
      var rt = circState.returnTab;
      if (!rt.lookupResult || rt.lookupResult.mode !== rt.lookupMode || !(rt.selectedLoanId > 0)) return null;
      var res = rt.lookupResult;
      if (res.mode === 'byCopy') {
        return (res.activeLoan && res.activeLoan.loanId === rt.selectedLoanId) ? res.activeLoan : null;
      }
      if (res.mode === 'byLoan') {
        return (!res.alreadyReturned && res.loan && res.loan.loanId === rt.selectedLoanId) ? res.loan : null;
      }
      if (res.mode === 'byReader') {
        return (res.items || []).find(function (l) { return l.loanId === rt.selectedLoanId; }) || null;
      }
      return null;
    }

    function handleClick(target) {
      if (!target) return false;

      if (target.id === 'circ-modal-cancel-btn' || target.id === 'circ-modal-done-btn') {
        closeModal(false);
        return true;
      }
      if (target.id === 'circ-modal-submit-btn') {
        submitModal();
        return true;
      }
      if (target.id === 'circ-modal-refresh-stale-btn') {
        var action = circState.modal.action;
        closeModal(true);
        circState.dirty = true;
        circState.modal.action = '';
        if (action === 'borrow') {
          if (circState.borrow.readerId > 0) fetchBorrowReader(circState.borrow.readerId);
          if (circState.borrow.bookId > 0) fetchBorrowBookDetail(circState.borrow.bookId, circState.borrow.copyId);
        } else if (action === 'return') {
          var rt = circState.returnTab;
          runReturnLookup(rt.lookupMode, rt.lookupMode === 'byReader' ? rt.readerId : rt.queryInput);
        } else if (action === 'renew') {
          if (circState.renewTab.readerId > 0) fetchRenewLoans(circState.renewTab.readerId);
        }
        loadHealth();
        return true;
      }

      if (!host.isPageActive()) {
        return false;
      }

      if (target.id === 'retry-real-circ-health-btn' || target.id === 'refresh-real-circ-btn') {
        circState.dirty = true;
        loadHealth();
        syncIfDirty();
        return true;
      }

      var tabBtn = target.closest('[data-circ-tab]');
      if (tabBtn) {
        var nextTab = tabBtn.getAttribute('data-circ-tab');
        if (nextTab === 'borrow' || nextTab === 'return' || nextTab === 'renew') {
          if (circState.tab === 'return' && nextTab !== 'return') {
            invalidateReturnLookupState();
          }
          circState.tab = nextTab;
          forceFullShellRender();
        }
        return true;
      }

      if (target.id === 'retry-real-borrow-preview-btn') {
        fetchBorrowPreview(circState.borrow.readerId, circState.borrow.copyId);
        return true;
      }

      if (target.id === 'open-real-borrow-confirm-btn') {
        var pv = circState.borrow.previewData;
        if (pv && pv.allowed) {
          openConfirmModal('borrow', {
            expectedAsOf: pv.asOf,
            readerId: pv.reader.id,
            readerName: pv.reader.name,
            copyId: pv.copy.id,
            bookTitle: pv.book.title,
            copyLocationText: pv.copy.locationText,
            proposedBorrowedOn: pv.proposedBorrowedOn,
            proposedDueOn: pv.proposedDueOn
          });
        }
        return true;
      }

      var returnModeBtn = target.closest('[data-real-return-mode]');
      if (returnModeBtn) {
        var mode = returnModeBtn.getAttribute('data-real-return-mode');
        if (mode === 'byCopy' || mode === 'byLoan' || mode === 'byReader') {
          invalidateReturnLookupState();
          circState.returnTab.lookupMode = mode;
          forceFullShellRender();
        }
        return true;
      }

      var pickReturnBtn = target.closest('[data-real-pick-return-loan]');
      if (pickReturnBtn) {
        var loanId = parsePositiveInt(pickReturnBtn.getAttribute('data-real-pick-return-loan'));
        if (loanId > 0) {
          circState.returnTab.selectedLoanId = loanId;
          updateReturnResultSlot();
        }
        return true;
      }

      if (target.id === 'open-real-return-confirm-btn') {
        var targetLoan = findSelectedReturnLoan();
        if (targetLoan) {
          var returnAsOf = (circState.returnTab.lookupResult && circState.returnTab.lookupResult.asOf) || circState.localDate;
          openConfirmModal('return', {
            loanId: targetLoan.loanId,
            readerId: targetLoan.readerId,
            readerName: targetLoan.readerName,
            copyId: targetLoan.copyId,
            bookTitle: targetLoan.bookTitle,
            borrowedOn: targetLoan.borrowedOn,
            expectedAsOf: returnAsOf,
            expectedDueOn: targetLoan.dueOn,
            expectedRenewalCount: targetLoan.renewalCount,
            fine: targetLoan.fine
          });
        }
        return true;
      }

      var renewBtn = target.closest('[data-open-real-renew-confirm]');
      if (renewBtn) {
        var renewLoanId = parsePositiveInt(renewBtn.getAttribute('data-open-real-renew-confirm'));
        var data = circState.renewTab.data;
        if (renewLoanId > 0 && data && data.items) {
          var found = data.items.find(function (l) { return l.loanId === renewLoanId; });
          if (found && found.renewal && found.renewal.eligible) {
            openConfirmModal('renew', {
              loanId: found.loanId,
              readerId: found.readerId,
              readerName: found.readerName,
              copyId: found.copyId,
              bookTitle: found.bookTitle,
              expectedAsOf: data.asOf || circState.localDate,
              expectedDueOn: found.dueOn,
              expectedRenewalCount: found.renewalCount,
              maxRenewals: found.maxRenewals,
              proposedNewDueOn: found.renewal.newDueOn
            });
          }
        }
        return true;
      }

      return false;
    }

    return {
      renderPage: renderPage,
      handleClick: handleClick,
      handleSubmit: handleSubmit,
      destroyPickers: destroyPickers,
      cancelPendingRequests: cancelPendingRequests,
      markDirty: markDirty,
      syncIfDirty: syncIfDirty,
      loadHealth: loadHealth,
      resetForRestore: function () {
        cancelPendingRequests();
        circState.borrow.readerId = 0;
        circState.borrow.readerQuery = '';
        circState.borrow.bookId = 0;
        circState.borrow.bookQuery = '';
        circState.borrow.copyId = null;
        circState.borrow.bookDetail = null;
        circState.borrow.previewData = null;
        circState.borrow.previewError = null;
        circState.returnTab.queryInput = '';
        circState.returnTab.selectedLoanId = 0;
        circState.returnTab.lookupData = null;
        circState.returnTab.lookupError = null;
        circState.renewTab.readerId = 0;
        circState.renewTab.readerQuery = '';
        circState.renewTab.data = null;
        circState.renewTab.error = null;
        circState.lastActionNotice = null;
        circState.dirty = true;
        if (host.isPageActive()) {
          loadHealth();
          syncIfDirty();
          host.onStateChange();
        }
      },
      openBorrowPreset: openBorrowPreset,
      openReturnPreset: openReturnPreset,
      openRenewPreset: openRenewPreset,
      isModalOpen: function () { return Boolean(circState.modal.open); },
      closeModal: closeModal,
      getStateSnapshot: function () {
        return {
          tab: circState.tab,
          dirty: circState.dirty,
          localDate: circState.localDate,
          borrow: {
            readerId: circState.borrow.readerId,
            bookId: circState.borrow.bookId,
            copyId: circState.borrow.copyId,
            previewAllowed: Boolean(circState.borrow.previewData && circState.borrow.previewData.allowed)
          },
          returnTab: {
            lookupMode: circState.returnTab.lookupMode,
            queryInput: circState.returnTab.queryInput,
            selectedLoanId: circState.returnTab.selectedLoanId
          },
          renewTab: {
            readerId: circState.renewTab.readerId
          },
          modalOpen: circState.modal.open,
          modalStep: circState.modal.step
        };
      }
    };
  }

  global.LibraryCirculationView = {
    create: createCirculationView
  };
})(window);
