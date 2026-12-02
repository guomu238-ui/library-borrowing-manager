(function (global) {
  'use strict';

  function trimSpaces(str) {
    return String(str == null ? '' : str).replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
  }

  function formatDateYmd(d) {
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function isValidYmd(str) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
    var parts = str.split('-');
    var y = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10);
    var d = parseInt(parts[2], 10);
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    var dt = new Date(Date.UTC(y, m - 1, d));
    return (
      dt.getUTCFullYear() === y &&
      dt.getUTCMonth() === m - 1 &&
      dt.getUTCDate() === d
    );
  }

  function create(host) {
    var dom = host.dom;
    var httpApi = host.httpApi;
    var esc = host.esc;
    var badgeHtml = host.badgeHtml;
    var announce = host.announce;

    var lastFocused = null;
    var modalState = {
      open: false,
      type: '', // 'editBook' | 'editCopy' | 'toggleCopy' | 'renameReader' | 'toggleReader' | 'categoryManager'
      step: 'form', // 'form' | 'confirm' | 'submitting' | 'ambiguous' | 'success' | 'catList' | 'catCreateConfirm' | 'catRenameForm' | 'catRenameConfirm' | 'catDeleteLoading' | 'catDeleteConfirm' | 'catSubmitting' | 'catResult'
      editBook: null,
      editCopy: null,
      toggleCopy: null,
      renameReader: null,
      toggleReader: null,
      catMgr: null
    };

    function getWriteTimeoutOpt() {
      if (typeof global.__LIBRARY_WRITE_TIMEOUT_MS__ === 'number' && global.__LIBRARY_WRITE_TIMEOUT_MS__ > 0) {
        return { timeoutMs: global.__LIBRARY_WRITE_TIMEOUT_MS__ };
      }
      return {};
    }

    function openBackdrop() {
      if (!dom.writeModalBackdrop) return;
      lastFocused = document.activeElement;
      if (dom.appShell) {
        dom.appShell.setAttribute('aria-hidden', 'true');
        if ('inert' in dom.appShell) dom.appShell.inert = true;
      }
      dom.writeModalBackdrop.hidden = false;
      var firstFocusable = dom.writeModalDialog && dom.writeModalDialog.querySelector('input:not([disabled]), select:not([disabled]), button:not([disabled])');
      if (firstFocusable && typeof firstFocusable.focus === 'function') {
        firstFocusable.focus();
      } else if (dom.writeModalCloseBtn) {
        dom.writeModalCloseBtn.focus();
      }
    }

    function closeModal(force) {
      if (!modalState.open) return;
      if ((modalState.step === 'submitting' || modalState.step === 'catSubmitting') && !force) return;
      modalState.open = false;
      modalState.type = '';
      modalState.step = 'form';
      if (dom.writeModalBackdrop) {
        dom.writeModalBackdrop.hidden = true;
      }
      if (dom.appShell) {
        dom.appShell.removeAttribute('aria-hidden');
        if ('inert' in dom.appShell) dom.appShell.inert = false;
      }
      if (lastFocused && typeof lastFocused.focus === 'function') {
        try {
          lastFocused.focus();
        } catch (_err) {
          // 忽略聚焦失败
        }
      }
      lastFocused = null;
    }

    function getCategoryDisplayName(catId) {
      if (catId === 1) return '暂不指定（在全部中显示）';
      var cats = host.getCategories ? host.getCategories() : [];
      var found = cats.find(function (c) { return c.id === catId; });
      return found ? found.name : ('分类 #' + catId);
    }

    // ==================== 1. 修改书籍资料 ====================
    function openEditBookModal(book) {
      if (!book) return;
      host.ensureWriteModalExclusive('management');
      modalState.open = true;
      modalState.type = 'editBook';
      modalState.step = 'form';
      modalState.editBook = {
        bookId: book.id,
        expectedTitle: book.title || '',
        expectedAuthor: book.author || '',
        expectedIsbn: book.isbn || '',
        expectedCategoryId: book.categoryId || 1,
        title: book.title || '',
        author: book.author || '',
        isbn: book.isbn || '',
        categoryId: book.categoryId || 1,
        fieldErrors: {},
        topError: '',
        result: null,
        refreshWarning: ''
      };
      renderModal();
      openBackdrop();
    }

    // ==================== 2. 修改馆藏副本元数据 ====================
    function openEditCopyModal(book, copy) {
      if (!book || !copy) return;
      host.ensureWriteModalExclusive('management');
      var today = host.getLocalDate ? host.getLocalDate() : formatDateYmd(new Date());
      modalState.open = true;
      modalState.type = 'editCopy';
      modalState.step = 'form';
      modalState.editCopy = {
        book: book,
        copyId: copy.id,
        withdrawn: Boolean(copy.withdrawn),
        expectedReceivedOn: copy.receivedOn || '',
        expectedLocation: copy.location || '',
        receivedOn: copy.receivedOn || '',
        location: copy.location || '',
        suggestedToday: today,
        fieldErrors: {},
        topError: '',
        result: null,
        refreshWarning: ''
      };
      renderModal();
      openBackdrop();
    }

    // ==================== 3. 馆藏下架 / 恢复上架 ====================
    function openToggleCopyStatusModal(book, copy) {
      if (!book || !copy) return;
      host.ensureWriteModalExclusive('management');
      var currentlyWithdrawn = Boolean(copy.withdrawn);
      modalState.open = true;
      modalState.type = 'toggleCopy';
      modalState.step = 'confirm';
      modalState.toggleCopy = {
        book: book,
        copy: copy,
        expectedWithdrawn: currentlyWithdrawn,
        nextWithdrawn: !currentlyWithdrawn,
        topError: '',
        result: null,
        refreshWarning: ''
      };
      renderModal();
      openBackdrop();
    }

    // ==================== 4. 读者改名 ====================
    function openRenameReaderModal(reader) {
      if (!reader) return;
      host.ensureWriteModalExclusive('management');
      modalState.open = true;
      modalState.type = 'renameReader';
      modalState.step = 'form';
      modalState.renameReader = {
        reader: reader,
        expectedName: reader.name || '',
        name: reader.name || '',
        fieldErrors: {},
        topError: '',
        result: null,
        refreshWarning: ''
      };
      renderModal();
      openBackdrop();
    }

    // ==================== 5. 读者停用 / 重新启用 ====================
    function openToggleReaderStatusModal(reader) {
      if (!reader) return;
      host.ensureWriteModalExclusive('management');
      var currentlyEnabled = reader.enabled !== false;
      modalState.open = true;
      modalState.type = 'toggleReader';
      modalState.step = 'confirm';
      modalState.toggleReader = {
        reader: reader,
        expectedEnabled: currentlyEnabled,
        nextEnabled: !currentlyEnabled,
        topError: '',
        result: null,
        refreshWarning: ''
      };
      renderModal();
      openBackdrop();
    }

    // ==================== 6. 分类维护 ====================
    function openCategoryManagerModal() {
      host.ensureWriteModalExclusive('management');
      modalState.open = true;
      modalState.type = 'categoryManager';
      modalState.step = 'catList';
      modalState.catMgr = {
        categories: host.getCategories ? host.getCategories().slice() : [],
        createName: '',
        createError: '',
        topError: '',
        targetCategory: null,
        renameName: '',
        renameError: '',
        deleteImpact: null,
        deleteTargetId: 1,
        resultNotice: '',
        refreshWarning: '',
        loadingCategories: false
      };
      renderModal();
      openBackdrop();
      refreshCategoriesInModal();
    }

    function refreshCategoriesInModal() {
      if (!httpApi || !modalState.open || modalState.type !== 'categoryManager') return;
      var cm = modalState.catMgr;
      cm.loadingCategories = true;
      httpApi.listCategories().then(
        function (res) {
          if (!modalState.open || modalState.type !== 'categoryManager') return;
          cm.loadingCategories = false;
          cm.categories = res.categories || [];
          if (host.onCategoriesSynced) host.onCategoriesSynced(res);
          if (modalState.step === 'catList') renderModal();
        },
        function (err) {
          if (!modalState.open || modalState.type !== 'categoryManager') return;
          cm.loadingCategories = false;
          cm.topError = (err && err.message) || '刷新分类列表失败。';
          if (modalState.step === 'catList') renderModal();
        }
      );
    }

    function captureFormValues() {
      if (modalState.type === 'editBook' && modalState.editBook) {
        var tEl = document.getElementById('mgmt-book-title');
        var aEl = document.getElementById('mgmt-book-author');
        var iEl = document.getElementById('mgmt-book-isbn');
        var cEl = document.getElementById('mgmt-book-category');
        if (tEl) modalState.editBook.title = tEl.value;
        if (aEl) modalState.editBook.author = aEl.value;
        if (iEl) modalState.editBook.isbn = iEl.value;
        if (cEl) modalState.editBook.categoryId = parseInt(cEl.value, 10) || 1;
      } else if (modalState.type === 'editCopy' && modalState.editCopy) {
        var rEl = document.getElementById('mgmt-copy-received');
        var lEl = document.getElementById('mgmt-copy-location');
        if (rEl) modalState.editCopy.receivedOn = rEl.value;
        if (lEl) modalState.editCopy.location = lEl.value;
      } else if (modalState.type === 'renameReader' && modalState.renameReader) {
        var nEl = document.getElementById('mgmt-reader-name');
        if (nEl) modalState.renameReader.name = nEl.value;
      } else if (modalState.type === 'categoryManager' && modalState.catMgr) {
        var cm = modalState.catMgr;
        var createEl = document.getElementById('mgmt-cat-create-input');
        if (createEl) cm.createName = createEl.value;
        var renEl = document.getElementById('mgmt-cat-rename-input');
        if (renEl) cm.renameName = renEl.value;
        var delSel = document.getElementById('mgmt-cat-delete-target');
        if (delSel) cm.deleteTargetId = parseInt(delSel.value, 10) || 1;
      }
    }

    function buildModalErrorBox(msg) {
      if (!msg) return '';
      return '<div class="callout callout-danger" style="margin-bottom:12px;">' + esc(msg) + '</div>';
    }

    function renderEditBookModal() {
      var m = modalState.editBook;
      var step = modalState.step;
      var busy = step === 'submitting';
      dom.writeModalKicker.textContent = '书籍资料修改 · #' + m.bookId;

      if (step === 'form') {
        var cats = host.getCategories ? host.getCategories() : [];
        var catOpts = '<option value="1"' + (m.categoryId === 1 ? ' selected' : '') + '>暂不指定（在全部中显示）</option>' +
          cats.filter(function (c) { return c.id > 1; }).map(function (c) {
            return '<option value="' + esc(c.id) + '"' + (m.categoryId === c.id ? ' selected' : '') + '>' + esc(c.name) + '</option>';
          }).join('');
        dom.writeModalTitle.textContent = '修改书籍 #' + m.bookId + ' 资料';
        dom.writeModalBody.innerHTML =
          buildModalErrorBox(m.topError) +
          '<div style="display:flex;justify-content:flex-end;margin-bottom:10px;">' +
            '<button type="button" class="btn btn-ghost btn-sm" data-open-edit-cover="' + esc(m.bookId) + '">修改本书封面 / 图片 →</button>' +
          '</div>' +
          '<form id="mgmt-write-modal-form" class="modal-form">' +
            '<div class="field-row">' +
              '<label class="field-label" for="mgmt-book-title">书名（必填）</label>' +
              '<input id="mgmt-book-title" class="text-input' + (m.fieldErrors.title ? ' is-invalid' : '') + '" type="text" value="' + esc(m.title) + '">' +
              (m.fieldErrors.title ? '<div class="field-error">' + esc(m.fieldErrors.title) + '</div>' : '') +
            '</div>' +
            '<div class="field-row">' +
              '<label class="field-label" for="mgmt-book-author">作者（必填）</label>' +
              '<input id="mgmt-book-author" class="text-input' + (m.fieldErrors.author ? ' is-invalid' : '') + '" type="text" value="' + esc(m.author) + '">' +
              (m.fieldErrors.author ? '<div class="field-error">' + esc(m.fieldErrors.author) + '</div>' : '') +
            '</div>' +
            '<div class="field-row">' +
              '<label class="field-label" for="mgmt-book-isbn">ISBN（必填，允许保留本书原 ISBN，不可与其他书冲突）</label>' +
              '<input id="mgmt-book-isbn" class="text-input mono' + (m.fieldErrors.isbn ? ' is-invalid' : '') + '" type="text" value="' + esc(m.isbn) + '">' +
              (m.fieldErrors.isbn ? '<div class="field-error">' + esc(m.fieldErrors.isbn) + '</div>' : '') +
            '</div>' +
            '<div class="field-row">' +
              '<label class="field-label" for="mgmt-book-category">所属分类</label>' +
              '<select id="mgmt-book-category" class="select-input">' + catOpts + '</select>' +
            '</div>' +
          '</form>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="mgmt-cancel-btn">取消</button>' +
          '<button type="submit" form="mgmt-write-modal-form" class="btn btn-primary" id="mgmt-next-btn">下一步：确认变更</button>';
        return;
      }

      if (step === 'confirm' || step === 'submitting') {
        var unchanged =
          trimSpaces(m.title) === trimSpaces(m.expectedTitle) &&
          trimSpaces(m.author) === trimSpaces(m.expectedAuthor) &&
          trimSpaces(m.isbn) === trimSpaces(m.expectedIsbn) &&
          m.categoryId === m.expectedCategoryId;
        dom.writeModalTitle.textContent = busy ? '正在保存书籍变更...' : '确认修改书籍资料';
        dom.writeModalBody.innerHTML =
          (unchanged ? '<div class="callout callout-warn" style="margin-bottom:12px;">当前填写值与原资料一致；提交后后台将判定为无变更（不重写文件）。</div>' : '') +
          '<dl class="slip-list">' +
            '<dt>书籍编号</dt><dd class="mono">#' + esc(m.bookId) + '（保持不变）</dd>' +
            '<dt>书名</dt><dd>' + esc(trimSpaces(m.expectedTitle)) + ' → <strong>' + esc(trimSpaces(m.title)) + '</strong></dd>' +
            '<dt>作者</dt><dd>' + esc(trimSpaces(m.expectedAuthor)) + ' → <strong>' + esc(trimSpaces(m.author)) + '</strong></dd>' +
            '<dt>ISBN</dt><dd class="mono">' + esc(trimSpaces(m.expectedIsbn)) + ' → <strong>' + esc(trimSpaces(m.isbn)) + '</strong></dd>' +
            '<dt>所属分类</dt><dd>' + esc(getCategoryDisplayName(m.expectedCategoryId)) + ' → <strong>' + esc(getCategoryDisplayName(m.categoryId)) + '</strong></dd>' +
          '</dl>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="mgmt-back-btn"' + (busy ? ' disabled' : '') + '>返回修改</button>' +
          '<button type="button" class="btn btn-primary" id="mgmt-confirm-submit-btn"' + (busy ? ' disabled' : '') + '>' + (busy ? '保存中...' : '确认保存') + '</button>';
        return;
      }

      if (step === 'ambiguous') {
        dom.writeModalTitle.textContent = '书籍修改结果待核对';
        dom.writeModalBody.innerHTML =
          buildModalErrorBox(m.topError) +
          '<p class="field-hint">请关闭弹窗后刷新书籍详情，确认本机最新资料后再决定是否继续操作。</p>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-primary" id="mgmt-close-done-btn">关闭并核对</button>';
        return;
      }

      if (step === 'success' && m.result) {
        var r = m.result;
        dom.writeModalTitle.textContent = r.changed ? '书籍资料修改成功' : '无实质变更';
        dom.writeModalBody.innerHTML =
          '<div class="callout ' + (r.changed ? 'callout-ok' : 'callout-warn') + '" style="margin-bottom:12px;">' +
            (r.changed ? '已写入本机数据并保留书籍编号与全部馆藏/借阅历史。' : '输入资料与原记录相同，未执行磁盘重写。') +
          '</div>' +
          '<dl class="slip-list">' +
            '<dt>书籍编号</dt><dd class="mono">#' + esc(r.book.id) + '</dd>' +
            '<dt>当前书名</dt><dd>《' + esc(r.book.title) + '》</dd>' +
            '<dt>作者 ／ ISBN</dt><dd>' + esc(r.book.author) + ' · <span class="mono">' + esc(r.book.isbn) + '</span></dd>' +
            '<dt>所属分类</dt><dd>' + esc(r.book.categoryLabel || getCategoryDisplayName(r.book.categoryId)) + '</dd>' +
          '</dl>' +
          (m.refreshWarning ? '<div class="callout callout-warn" style="margin-top:12px;">' + esc(m.refreshWarning) + '</div>' : '');
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-primary" id="mgmt-close-done-btn">完成</button>';
      }
    }

    function renderEditCopyModal() {
      var m = modalState.editCopy;
      var step = modalState.step;
      var busy = step === 'submitting';
      dom.writeModalKicker.textContent = '馆藏元数据修改 · 副本 #' + m.copyId;

      if (step === 'form') {
        dom.writeModalTitle.textContent = '修改馆藏 #' + m.copyId + ' 元数据';
        dom.writeModalBody.innerHTML =
          buildModalErrorBox(m.topError) +
          '<div class="callout callout-neutral" style="margin-bottom:12px;">所属书籍：#' + esc(m.book.id) + ' 《' + esc(m.book.title) + '》' + (m.withdrawn ? ' · 当前已下架' : '') + '</div>' +
          '<form id="mgmt-write-modal-form" class="modal-form">' +
            '<div class="field-row">' +
              '<label class="field-label" for="mgmt-copy-received">入库日期（可选 YYYY-MM-DD，留空表示未登记）</label>' +
              '<div class="date-input-row">' +
                '<input id="mgmt-copy-received" class="text-input mono' + (m.fieldErrors.receivedOn ? ' is-invalid' : '') + '" type="text" value="' + esc(m.receivedOn) + '" placeholder="YYYY-MM-DD 或留空">' +
                '<button type="button" class="btn btn-secondary btn-sm" id="mgmt-copy-clear-date-btn">清空（未登记）</button>' +
              '</div>' +
              (m.fieldErrors.receivedOn ? '<div class="field-error">' + esc(m.fieldErrors.receivedOn) + '</div>' : '') +
            '</div>' +
            '<div class="field-row">' +
              '<label class="field-label" for="mgmt-copy-location">存放位置（可选，留空表示未登记）</label>' +
              '<input id="mgmt-copy-location" class="text-input' + (m.fieldErrors.location ? ' is-invalid' : '') + '" type="text" value="' + esc(m.location) + '" placeholder="例如：三楼西区-B12架">' +
              (m.fieldErrors.location ? '<div class="field-error">' + esc(m.fieldErrors.location) + '</div>' : '') +
            '</div>' +
          '</form>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="mgmt-cancel-btn">取消</button>' +
          '<button type="submit" form="mgmt-write-modal-form" class="btn btn-primary" id="mgmt-next-btn">下一步：确认修改</button>';
        return;
      }

      if (step === 'confirm' || step === 'submitting') {
        dom.writeModalTitle.textContent = busy ? '正在保存馆藏信息...' : '确认修改馆藏信息';
        dom.writeModalBody.innerHTML =
          '<dl class="slip-list">' +
            '<dt>馆藏编号</dt><dd class="mono">#' + esc(m.copyId) + '</dd>' +
            '<dt>入库日期</dt><dd class="mono">' + esc(m.expectedReceivedOn || '入库日期未登记') + ' → <strong>' + esc(trimSpaces(m.receivedOn) || '入库日期未登记') + '</strong></dd>' +
            '<dt>存放位置</dt><dd>' + esc(m.expectedLocation || '存放位置未登记') + ' → <strong>' + esc(trimSpaces(m.location) || '存放位置未登记') + '</strong></dd>' +
          '</dl>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="mgmt-back-btn"' + (busy ? ' disabled' : '') + '>返回修改</button>' +
          '<button type="button" class="btn btn-primary" id="mgmt-confirm-submit-btn"' + (busy ? ' disabled' : '') + '>' + (busy ? '保存中...' : '确认保存') + '</button>';
        return;
      }

      if (step === 'ambiguous') {
        dom.writeModalTitle.textContent = '馆藏修改结果待核对';
        dom.writeModalBody.innerHTML = buildModalErrorBox(m.topError);
        dom.writeModalFooter.innerHTML = '<button type="button" class="btn btn-primary" id="mgmt-close-done-btn">关闭并核对</button>';
        return;
      }

      if (step === 'success' && m.result) {
        var r = m.result;
        dom.writeModalTitle.textContent = r.changed ? '馆藏信息已更新' : '馆藏信息无变更';
        dom.writeModalBody.innerHTML =
          '<div class="callout ' + (r.changed ? 'callout-ok' : 'callout-warn') + '" style="margin-bottom:12px;">' +
            (r.changed ? '已写入本机数据，不影响在借记录或借阅历史。' : '与原记录一致，未重写文件。') +
          '</div>' +
          '<dl class="slip-list">' +
            '<dt>馆藏编号</dt><dd class="mono">#' + esc(r.copy.id) + '</dd>' +
            '<dt>入库日期</dt><dd class="mono">' + esc(r.copy.receivedOnText) + '</dd>' +
            '<dt>存放位置</dt><dd>' + esc(r.copy.locationText) + '</dd>' +
          '</dl>' +
          (m.refreshWarning ? '<div class="callout callout-warn" style="margin-top:12px;">' + esc(m.refreshWarning) + '</div>' : '');
        dom.writeModalFooter.innerHTML = '<button type="button" class="btn btn-primary" id="mgmt-close-done-btn">完成</button>';
      }
    }

    function renderToggleCopyModal() {
      var m = modalState.toggleCopy;
      var step = modalState.step;
      var busy = step === 'submitting';
      var actionLabel = m.nextWithdrawn ? '下架馆藏副本' : '恢复馆藏上架';
      dom.writeModalKicker.textContent = '馆藏状态维护 · 副本 #' + m.copy.id;

      if (step === 'confirm' || step === 'submitting') {
        var blockedByLoan = m.nextWithdrawn && m.copy.onLoan;
        dom.writeModalTitle.textContent = busy ? '正在提交状态变更...' : ('确认' + actionLabel);
        dom.writeModalBody.innerHTML =
          buildModalErrorBox(m.topError) +
          (blockedByLoan
            ? '<div class="callout callout-danger" style="margin-bottom:12px;"><strong>当前在借不可下架（CopyOnLoan）：</strong>该副本正由读者 #' + esc(m.copy.borrowerId) + ' 借阅中（应还 ' + esc(m.copy.dueOn) + '），请先办理还书后再下架。</div>'
            : '<div class="callout ' + (m.nextWithdrawn ? 'callout-warn' : 'callout-ok') + '" style="margin-bottom:12px;">' +
                (m.nextWithdrawn
                  ? '下架后该副本将计入“已下架”，不可再办理借出，但仍保留编号与全部历史借阅记录，日后可恢复上架。'
                  : '恢复上架后该副本将重新恢复为“在架可借”，并继续沿用原馆藏编号 #' + esc(m.copy.id) + '。') +
              '</div>') +
          '<dl class="slip-list">' +
            '<dt>所属书籍</dt><dd>#' + esc(m.book.id) + ' 《' + esc(m.book.title) + '》</dd>' +
            '<dt>馆藏副本</dt><dd class="mono">#' + esc(m.copy.id) + ' · ' + esc(m.copy.locationText) + '</dd>' +
            '<dt>当前状态</dt><dd>' + esc(m.copy.statusText) + '</dd>' +
            '<dt>目标状态</dt><dd><strong>' + esc(m.nextWithdrawn ? '已下架' : '在架可借') + '</strong></dd>' +
          '</dl>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="mgmt-cancel-btn"' + (busy ? ' disabled' : '') + '>取消</button>' +
          '<button type="button" class="btn ' + (m.nextWithdrawn ? 'btn-danger' : 'btn-primary') + '" id="mgmt-confirm-submit-btn"' +
            ((busy || blockedByLoan) ? ' disabled' : '') + '>' +
            (busy ? '处理中...' : (m.nextWithdrawn ? '确认下架' : '确认恢复上架')) +
          '</button>';
        return;
      }

      if (step === 'ambiguous') {
        dom.writeModalTitle.textContent = '馆藏状态结果待核对';
        dom.writeModalBody.innerHTML = buildModalErrorBox(m.topError);
        dom.writeModalFooter.innerHTML = '<button type="button" class="btn btn-primary" id="mgmt-close-done-btn">关闭并核对</button>';
        return;
      }

      if (step === 'success' && m.result) {
        var c = m.result.copy;
        dom.writeModalTitle.textContent = c.withdrawn ? '副本已下架' : '副本已恢复上架';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-ok" style="margin-bottom:12px;">' +
            '馆藏 #' + esc(c.id) + ' 当前状态已更新为：<strong>' + esc(c.statusText) + '</strong>。' +
          '</div>' +
          '<dl class="slip-list">' +
            '<dt>所属书籍</dt><dd>#' + esc(m.result.book.id) + ' 《' + esc(m.result.book.title) + '》</dd>' +
            '<dt>最新馆藏汇总</dt><dd>' + esc(m.result.book.summaryText) + '</dd>' +
          '</dl>' +
          (m.refreshWarning ? '<div class="callout callout-warn" style="margin-top:12px;">' + esc(m.refreshWarning) + '</div>' : '');
        dom.writeModalFooter.innerHTML = '<button type="button" class="btn btn-primary" id="mgmt-close-done-btn">完成</button>';
      }
    }

    function renderRenameReaderModal() {
      var m = modalState.renameReader;
      var step = modalState.step;
      var busy = step === 'submitting';
      var r = m.reader;
      dom.writeModalKicker.textContent = '读者姓名修改 · #' + r.id;

      if (step === 'form') {
        var c = r.contact || {};
        dom.writeModalTitle.textContent = '修改读者 #' + r.id + ' 姓名';
        dom.writeModalBody.innerHTML =
          buildModalErrorBox(m.topError) +
          '<div class="callout callout-neutral" style="margin-bottom:12px;">' +
            '改名仅修改读者姓名，不会清空或改动读者编号、手机号、邮箱、旧联系资料、在借与欠费账目。' +
            (c.hasLegacy ? ('<br>当前保留旧联系资料：<span class="mono">' + esc(c.legacyContact) + '</span>') : '') +
          '</div>' +
          '<form id="mgmt-write-modal-form" class="modal-form">' +
            '<div class="field-row">' +
              '<label class="field-label" for="mgmt-reader-name">新姓名（必填，允许含空格如英文名，不可全为空白）</label>' +
              '<input id="mgmt-reader-name" class="text-input' + (m.fieldErrors.name ? ' is-invalid' : '') + '" type="text" value="' + esc(m.name) + '">' +
              (m.fieldErrors.name ? '<div class="field-error">' + esc(m.fieldErrors.name) + '</div>' : '') +
            '</div>' +
          '</form>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="mgmt-cancel-btn">取消</button>' +
          '<button type="submit" form="mgmt-write-modal-form" class="btn btn-primary" id="mgmt-next-btn">下一步：确认改名</button>';
        return;
      }

      if (step === 'confirm' || step === 'submitting') {
        dom.writeModalTitle.textContent = busy ? '正在保存读者姓名...' : '确认修改读者姓名';
        dom.writeModalBody.innerHTML =
          '<dl class="slip-list">' +
            '<dt>读者编号</dt><dd class="mono">#' + esc(r.id) + '</dd>' +
            '<dt>原姓名</dt><dd>' + esc(m.expectedName) + '</dd>' +
            '<dt>新姓名</dt><dd><strong>' + esc(trimSpaces(m.name)) + '</strong></dd>' +
          '</dl>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="mgmt-back-btn"' + (busy ? ' disabled' : '') + '>返回修改</button>' +
          '<button type="button" class="btn btn-primary" id="mgmt-confirm-submit-btn"' + (busy ? ' disabled' : '') + '>' + (busy ? '保存中...' : '确认保存') + '</button>';
        return;
      }

      if (step === 'ambiguous') {
        dom.writeModalTitle.textContent = '读者改名结果待核对';
        dom.writeModalBody.innerHTML = buildModalErrorBox(m.topError);
        dom.writeModalFooter.innerHTML = '<button type="button" class="btn btn-primary" id="mgmt-close-done-btn">关闭并核对</button>';
        return;
      }

      if (step === 'success' && m.result) {
        dom.writeModalTitle.textContent = m.result.changed ? '读者姓名修改成功' : '读者姓名无变更';
        dom.writeModalBody.innerHTML =
          '<div class="callout ' + (m.result.changed ? 'callout-ok' : 'callout-warn') + '" style="margin-bottom:12px;">' +
            '当前读者：<strong>#' + esc(m.result.reader.id) + ' ' + esc(m.result.reader.name) + '</strong>。' +
          '</div>' +
          (m.refreshWarning ? '<div class="callout callout-warn" style="margin-top:12px;">' + esc(m.refreshWarning) + '</div>' : '');
        dom.writeModalFooter.innerHTML = '<button type="button" class="btn btn-primary" id="mgmt-close-done-btn">完成</button>';
      }
    }

    function renderToggleReaderModal() {
      var m = modalState.toggleReader;
      var step = modalState.step;
      var busy = step === 'submitting';
      var r = m.reader;
      dom.writeModalKicker.textContent = '读者启用状态维护 · #' + r.id;

      if (step === 'confirm' || step === 'submitting') {
        dom.writeModalTitle.textContent = busy
          ? '正在提交读者状态...'
          : (m.nextEnabled ? '确认重新启用读者' : '确认停用读者');
        dom.writeModalBody.innerHTML =
          buildModalErrorBox(m.topError) +
          '<div class="callout ' + (m.nextEnabled ? 'callout-ok' : 'callout-warn') + '" style="margin-bottom:12px;">' +
            (m.nextEnabled
              ? '重新启用后，读者将恢复正常借阅与续借资格检查（若仍有逾期或未结清欠费，仍会按对应规则拦截）。'
              : '停用后，该读者不可办理新借书与续借，但仍可正常办理还书、全额缴费、改名、修改联系方式，名下欠费、逾期与全部历史完整保留。') +
          '</div>' +
          '<dl class="slip-list">' +
            '<dt>读者</dt><dd>#' + esc(r.id) + ' ' + esc(r.name) + '</dd>' +
            '<dt>当前状态</dt><dd>' + esc(r.enabled !== false ? '已启用' : '已停用') + '</dd>' +
            '<dt>目标状态</dt><dd><strong>' + esc(m.nextEnabled ? '已启用' : '已停用') + '</strong></dd>' +
          '</dl>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="mgmt-cancel-btn"' + (busy ? ' disabled' : '') + '>取消</button>' +
          '<button type="button" class="btn ' + (m.nextEnabled ? 'btn-primary' : 'btn-danger') + '" id="mgmt-confirm-submit-btn"' + (busy ? ' disabled' : '') + '>' +
            (busy ? '处理中...' : (m.nextEnabled ? '确认重新启用' : '确认停用')) +
          '</button>';
        return;
      }

      if (step === 'ambiguous') {
        dom.writeModalTitle.textContent = '读者状态结果待核对';
        dom.writeModalBody.innerHTML = buildModalErrorBox(m.topError);
        dom.writeModalFooter.innerHTML = '<button type="button" class="btn btn-primary" id="mgmt-close-done-btn">关闭并核对</button>';
        return;
      }

      if (step === 'success' && m.result) {
        var updated = m.result.reader;
        dom.writeModalTitle.textContent = updated.enabled ? '读者已重新启用' : '读者已停用';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-ok" style="margin-bottom:12px;">' +
            '读者 #' + esc(updated.id) + ' ' + esc(updated.name) + ' 当前状态：<strong>' + (updated.enabled ? '已启用' : '已停用') + '</strong>。' +
          '</div>' +
          '<div class="callout callout-neutral">' + esc(updated.eligibility ? updated.eligibility.reasonText : '') + '</div>' +
          (m.refreshWarning ? '<div class="callout callout-warn" style="margin-top:12px;">' + esc(m.refreshWarning) + '</div>' : '');
        dom.writeModalFooter.innerHTML = '<button type="button" class="btn btn-primary" id="mgmt-close-done-btn">完成</button>';
      }
    }

    function renderCategoryManagerModal() {
      var cm = modalState.catMgr;
      var step = modalState.step;
      var busy = step === 'catSubmitting';
      dom.writeModalKicker.textContent = '图书分类维护';

      if (step === 'catList') {
        var ordinaryCats = (cm.categories || []).filter(function (c) { return c.id > 1; });
        var rowsHtml = (cm.categories || []).filter(function (c) { return c.id >= 1; }).map(function (c) {
          var isSystem = c.id === 1;
          var label = isSystem ? '暂不指定（在全部中显示）' : c.name;
          var actions = isSystem
            ? badgeHtml('neutral', '系统保留，不可改名/删除')
            : ('<button type="button" class="btn btn-secondary btn-sm" data-mgmt-cat-rename="' + esc(c.id) + '">重命名</button> ' +
               '<button type="button" class="btn btn-danger btn-sm" data-mgmt-cat-delete="' + esc(c.id) + '">删除并迁移</button>');
          return (
            '<tr>' +
              '<td class="mono">#' + esc(c.id) + '</td>' +
              '<td><strong>' + esc(label) + '</strong></td>' +
              '<td class="mono">' + esc(c.bookCount || 0) + ' 种 / ' + esc(c.copyCount || 0) + ' 册</td>' +
              '<td>' + actions + '</td>' +
            '</tr>'
          );
        }).join('');

        dom.writeModalTitle.textContent = '图书分类维护（共 ' + ordinaryCats.length + ' 个普通分类）';
        dom.writeModalBody.innerHTML =
          buildModalErrorBox(cm.topError) +
          (cm.resultNotice ? '<div class="callout callout-ok" style="margin-bottom:12px;">' + esc(cm.resultNotice) + '</div>' : '') +
          (cm.refreshWarning ? '<div class="callout callout-warn" style="margin-bottom:12px;">' + esc(cm.refreshWarning) + '</div>' : '') +
          '<form id="mgmt-cat-create-form" class="toolbar-row" style="margin-bottom:12px;gap:8px;">' +
            '<input id="mgmt-cat-create-input" class="text-input' + (cm.createError ? ' is-invalid' : '') + '" style="flex:1;" type="text" value="' + esc(cm.createName) + '" placeholder="输入新普通分类名称（如：计算机、文学）">' +
            '<button type="submit" class="btn btn-primary btn-sm" id="mgmt-cat-create-btn">+ 新增分类</button>' +
          '</form>' +
          (cm.createError ? '<div class="field-error" style="margin-bottom:10px;">' + esc(cm.createError) + '</div>' : '') +
          '<div class="table-wrap">' +
            '<table class="data-table">' +
              '<thead><tr><th>编号</th><th>分类名称</th><th>关联书目 / 馆藏</th><th>操作</th></tr></thead>' +
              '<tbody>' + rowsHtml + '</tbody>' +
            '</table>' +
          '</div>';
        dom.writeModalFooter.innerHTML = '<button type="button" class="btn btn-primary" id="mgmt-close-done-btn">完成并关闭</button>';
        return;
      }

      if (step === 'catCreateConfirm') {
        dom.writeModalTitle.textContent = '确认新增普通分类';
        dom.writeModalBody.innerHTML =
          '<dl class="slip-list">' +
            '<dt>新增分类名称</dt><dd><strong>' + esc(trimSpaces(cm.createName)) + '</strong></dd>' +
          '</dl>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="mgmt-cat-back-btn">返回</button>' +
          '<button type="button" class="btn btn-primary" id="mgmt-cat-submit-create-btn">确认新增</button>';
        return;
      }

      if (step === 'catRenameForm') {
        var target = cm.targetCategory;
        dom.writeModalTitle.textContent = '重命名分类 #' + target.id;
        dom.writeModalBody.innerHTML =
          buildModalErrorBox(cm.topError) +
          '<form id="mgmt-cat-rename-form" class="modal-form">' +
            '<div class="field-row">' +
              '<label class="field-label" for="mgmt-cat-rename-input">原名称：' + esc(target.name) + ' · 请输入新分类名称</label>' +
              '<input id="mgmt-cat-rename-input" class="text-input' + (cm.renameError ? ' is-invalid' : '') + '" type="text" value="' + esc(cm.renameName) + '">' +
              (cm.renameError ? '<div class="field-error">' + esc(cm.renameError) + '</div>' : '') +
            '</div>' +
          '</form>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="mgmt-cat-back-btn">返回列表</button>' +
          '<button type="submit" form="mgmt-cat-rename-form" class="btn btn-primary" id="mgmt-cat-rename-next-btn">下一步：确认改名</button>';
        return;
      }

      if (step === 'catRenameConfirm') {
        var rt = cm.targetCategory;
        dom.writeModalTitle.textContent = '确认重命名分类';
        dom.writeModalBody.innerHTML =
          '<dl class="slip-list">' +
            '<dt>分类编号</dt><dd class="mono">#' + esc(rt.id) + '</dd>' +
            '<dt>原名称</dt><dd>' + esc(rt.name) + '</dd>' +
            '<dt>新名称</dt><dd><strong>' + esc(trimSpaces(cm.renameName)) + '</strong></dd>' +
          '</dl>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="mgmt-cat-rename-back-btn">返回修改</button>' +
          '<button type="button" class="btn btn-primary" id="mgmt-cat-submit-rename-btn">确认保存</button>';
        return;
      }

      if (step === 'catDeleteLoading') {
        dom.writeModalTitle.textContent = '正在核对分类删除影响...';
        dom.writeModalBody.innerHTML = '<div class="callout">正在向本机后台查询该分类关联的书籍与馆藏册数...</div>';
        dom.writeModalFooter.innerHTML = '<button type="button" class="btn btn-secondary" id="mgmt-cat-back-btn">取消</button>';
        return;
      }

      if (step === 'catDeleteConfirm') {
        var imp = cm.deleteImpact;
        var dt = cm.targetCategory;
        var opts = (cm.categories || []).filter(function (c) {
          return c.id >= 1 && c.id !== dt.id;
        }).map(function (c) {
          var label = c.id === 1 ? '暂不指定（在全部中显示）' : c.name;
          return '<option value="' + esc(c.id) + '"' + (cm.deleteTargetId === c.id ? ' selected' : '') + '>' + esc(label) + ' (#' + esc(c.id) + ')</option>';
        }).join('');

        dom.writeModalTitle.textContent = '确认删除并迁移分类 #' + dt.id;
        dom.writeModalBody.innerHTML =
          buildModalErrorBox(cm.topError) +
          '<div class="callout callout-danger" style="margin-bottom:12px;">' +
            '将删除分类 <strong>“' + esc(dt.name) + '”</strong>；受影响的 <strong>' + esc(imp.bookCount) + '</strong> 种书籍与 <strong>' + esc(imp.copyCount) + '</strong> 册馆藏将原子迁移到下方指定目标分类。' +
          '</div>' +
          '<div class="field-row">' +
            '<label class="field-label" for="mgmt-cat-delete-target">迁移目标分类</label>' +
            '<select id="mgmt-cat-delete-target" class="select-input">' + opts + '</select>' +
          '</div>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="mgmt-cat-back-btn">返回列表</button>' +
          '<button type="button" class="btn btn-danger" id="mgmt-cat-submit-delete-btn">确认删除并迁移</button>';
        return;
      }

      if (busy) {
        dom.writeModalTitle.textContent = '正在保存分类变更...';
        dom.writeModalBody.innerHTML = '<div class="callout">正在原子写入本机数据并同步分类统计，请勿重复提交...</div>';
        dom.writeModalFooter.innerHTML = '<button type="button" class="btn btn-secondary" disabled>处理中...</button>';
      }
    }

    function renderModal() {
      if (!modalState.open) return;
      if (modalState.type === 'editBook') renderEditBookModal();
      else if (modalState.type === 'editCopy') renderEditCopyModal();
      else if (modalState.type === 'toggleCopy') renderToggleCopyModal();
      else if (modalState.type === 'renameReader') renderRenameReaderModal();
      else if (modalState.type === 'toggleReader') renderToggleReaderModal();
      else if (modalState.type === 'categoryManager') renderCategoryManagerModal();
    }

    function handlePostMutationRefresh(payload) {
      if (!host.onEntityMutated) return Promise.resolve({ warning: '' });
      return Promise.resolve(host.onEntityMutated(payload)).then(
        function (res) {
          return { warning: (res && res.warning) ? String(res.warning) : '' };
        },
        function (err) {
          return { warning: '已保存成功，但视图刷新失败：' + ((err && err.message) || '请手动刷新页面核对。') };
        }
      );
    }

    function submitCurrentModal() {
      if (!modalState.open || modalState.step === 'submitting') return;
      var opt = getWriteTimeoutOpt();

      if (modalState.type === 'editBook') {
        var eb = modalState.editBook;
        modalState.step = 'submitting';
        renderModal();
        httpApi.updateBook(eb.bookId, {
          title: trimSpaces(eb.title),
          author: trimSpaces(eb.author),
          isbn: trimSpaces(eb.isbn),
          categoryId: eb.categoryId,
          expectedTitle: eb.expectedTitle,
          expectedAuthor: eb.expectedAuthor,
          expectedIsbn: eb.expectedIsbn,
          expectedCategoryId: eb.expectedCategoryId
        }, opt).then(
          function (res) {
            eb.result = res;
            modalState.step = 'success';
            handlePostMutationRefresh({ kind: 'book', bookId: eb.bookId, res: res }).then(function (ref) {
              eb.refreshWarning = ref.warning;
              if (modalState.open && modalState.type === 'editBook') renderModal();
            });
            announce('书籍 #' + eb.bookId + ' 资料更新完成');
          },
          function (err) {
            if (err && err.isAmbiguousOutcome) {
              eb.topError = err.message;
              modalState.step = 'ambiguous';
            } else {
              eb.topError = (err && err.message) || '保存书籍资料失败。';
              modalState.step = 'form';
            }
            renderModal();
          }
        );
        return;
      }

      if (modalState.type === 'editCopy') {
        var ec = modalState.editCopy;
        modalState.step = 'submitting';
        renderModal();
        httpApi.updateCopy(ec.copyId, {
          receivedOn: trimSpaces(ec.receivedOn),
          location: trimSpaces(ec.location),
          expectedReceivedOn: ec.expectedReceivedOn,
          expectedLocation: ec.expectedLocation
        }, opt).then(
          function (res) {
            ec.result = res;
            modalState.step = 'success';
            handlePostMutationRefresh({ kind: 'copy', bookId: res.book.id, copyId: ec.copyId, res: res }).then(function (ref) {
              ec.refreshWarning = ref.warning;
              if (modalState.open && modalState.type === 'editCopy') renderModal();
            });
            announce('馆藏 #' + ec.copyId + ' 元数据更新完成');
          },
          function (err) {
            if (err && err.isAmbiguousOutcome) {
              ec.topError = err.message;
              modalState.step = 'ambiguous';
            } else {
              ec.topError = (err && err.message) || '保存馆藏信息失败。';
              modalState.step = 'form';
            }
            renderModal();
          }
        );
        return;
      }

      if (modalState.type === 'toggleCopy') {
        var tc = modalState.toggleCopy;
        modalState.step = 'submitting';
        renderModal();
        httpApi.setCopyWithdrawn(tc.copy.id, {
          withdrawn: tc.nextWithdrawn,
          expectedWithdrawn: tc.expectedWithdrawn
        }, opt).then(
          function (res) {
            tc.result = res;
            modalState.step = 'success';
            handlePostMutationRefresh({ kind: 'copy', bookId: res.book.id, copyId: tc.copy.id, res: res }).then(function (ref) {
              tc.refreshWarning = ref.warning;
              if (modalState.open && modalState.type === 'toggleCopy') renderModal();
            });
            announce('馆藏 #' + tc.copy.id + ' 状态已更新');
          },
          function (err) {
            if (err && err.isAmbiguousOutcome) {
              tc.topError = err.message;
              modalState.step = 'ambiguous';
            } else {
              tc.topError = (err && err.message) || '更新馆藏状态失败。';
              modalState.step = 'confirm';
            }
            renderModal();
          }
        );
        return;
      }

      if (modalState.type === 'renameReader') {
        var rr = modalState.renameReader;
        modalState.step = 'submitting';
        renderModal();
        httpApi.renameReader(rr.reader.id, {
          name: trimSpaces(rr.name),
          expectedName: rr.expectedName
        }, opt).then(
          function (res) {
            rr.result = res;
            modalState.step = 'success';
            handlePostMutationRefresh({ kind: 'reader', readerId: rr.reader.id, res: res }).then(function (ref) {
              rr.refreshWarning = ref.warning;
              if (modalState.open && modalState.type === 'renameReader') renderModal();
            });
            announce('读者 #' + rr.reader.id + ' 姓名已更新');
          },
          function (err) {
            if (err && err.isAmbiguousOutcome) {
              rr.topError = err.message;
              modalState.step = 'ambiguous';
            } else {
              rr.topError = (err && err.message) || '修改读者姓名失败。';
              modalState.step = 'form';
            }
            renderModal();
          }
        );
        return;
      }

      if (modalState.type === 'toggleReader') {
        var tr = modalState.toggleReader;
        modalState.step = 'submitting';
        renderModal();
        httpApi.setReaderEnabled(tr.reader.id, {
          enabled: tr.nextEnabled,
          expectedEnabled: tr.expectedEnabled
        }, opt).then(
          function (res) {
            tr.result = res;
            modalState.step = 'success';
            handlePostMutationRefresh({ kind: 'reader', readerId: tr.reader.id, res: res }).then(function (ref) {
              tr.refreshWarning = ref.warning;
              if (modalState.open && modalState.type === 'toggleReader') renderModal();
            });
            announce('读者 #' + tr.reader.id + ' 状态已更新');
          },
          function (err) {
            if (err && err.isAmbiguousOutcome) {
              tr.topError = err.message;
              modalState.step = 'ambiguous';
            } else {
              tr.topError = (err && err.message) || '更新读者状态失败。';
              modalState.step = 'confirm';
            }
            renderModal();
          }
        );
      }
    }

    function submitCategoryAction(action) {
      var cm = modalState.catMgr;
      if (!cm || modalState.step === 'catSubmitting') return;
      var opt = getWriteTimeoutOpt();
      cm.topError = '';
      cm.resultNotice = '';
      cm.refreshWarning = '';
      modalState.step = 'catSubmitting';
      renderModal();

      var reqPromise;
      var doneMsg = '';
      if (action === 'create') {
        var cName = trimSpaces(cm.createName);
        reqPromise = httpApi.createCategory({ name: cName }, opt);
        doneMsg = '已新增分类“' + cName + '”。';
      } else if (action === 'rename') {
        var rName = trimSpaces(cm.renameName);
        reqPromise = httpApi.renameCategory(cm.targetCategory.id, {
          name: rName,
          expectedName: cm.targetCategory.name
        }, opt);
        doneMsg = '分类 #' + cm.targetCategory.id + ' 已更新为“' + rName + '”。';
      } else if (action === 'delete') {
        reqPromise = httpApi.deleteCategory(cm.targetCategory.id, {
          targetCategoryId: cm.deleteTargetId,
          expectedBookCount: cm.deleteImpact.bookCount,
          expectedCopyCount: cm.deleteImpact.copyCount
        }, opt);
        doneMsg = '已删除分类“' + cm.targetCategory.name + '”，关联书籍与馆藏已完成原子迁移。';
      }

      reqPromise.then(
        function () {
          if (action === 'create') cm.createName = '';
          cm.resultNotice = doneMsg;
          modalState.step = 'catList';
          refreshCategoriesInModal();
          handlePostMutationRefresh({ kind: 'categories', deletedCategoryId: action === 'delete' ? cm.targetCategory.id : 0, targetCategoryId: action === 'delete' ? cm.deleteTargetId : 0 }).then(function (ref) {
            cm.refreshWarning = ref.warning;
            if (modalState.open && modalState.type === 'categoryManager') renderModal();
          });
          announce(doneMsg);
        },
        function (err) {
          cm.topError = (err && err.message) || '分类操作失败。';
          if (action === 'create') modalState.step = 'catList';
          else if (action === 'rename') modalState.step = 'catRenameForm';
          else modalState.step = 'catList';
          renderModal();
        }
      );
    }

    function handleSubmit(target) {
      if (!modalState.open) return false;
      captureFormValues();

      if (target.id === 'mgmt-write-modal-form') {
        if (modalState.type === 'editBook') {
          var eb = modalState.editBook;
          eb.fieldErrors = {};
          eb.topError = '';
          if (!trimSpaces(eb.title)) eb.fieldErrors.title = '书名不能为空。';
          if (!trimSpaces(eb.author)) eb.fieldErrors.author = '作者不能为空。';
          if (!trimSpaces(eb.isbn)) eb.fieldErrors.isbn = 'ISBN 不能为空。';
          if (Object.keys(eb.fieldErrors).length === 0) {
            modalState.step = 'confirm';
          }
          renderModal();
          return true;
        }
        if (modalState.type === 'editCopy') {
          var ec = modalState.editCopy;
          ec.fieldErrors = {};
          ec.topError = '';
          var dt = trimSpaces(ec.receivedOn);
          if (dt && !isValidYmd(dt)) {
            ec.fieldErrors.receivedOn = '请输入有效的 YYYY-MM-DD 日期，或点击清空表示未登记。';
          }
          if (Object.keys(ec.fieldErrors).length === 0) {
            modalState.step = 'confirm';
          }
          renderModal();
          return true;
        }
        if (modalState.type === 'renameReader') {
          var rr = modalState.renameReader;
          rr.fieldErrors = {};
          rr.topError = '';
          if (!trimSpaces(rr.name)) rr.fieldErrors.name = '读者姓名不能为空。';
          if (Object.keys(rr.fieldErrors).length === 0) {
            modalState.step = 'confirm';
          }
          renderModal();
          return true;
        }
      }

      if (target.id === 'mgmt-cat-create-form' && modalState.type === 'categoryManager') {
        var cm = modalState.catMgr;
        cm.createError = '';
        cm.topError = '';
        if (!trimSpaces(cm.createName)) {
          cm.createError = '新分类名称不能为空。';
          renderModal();
          return true;
        }
        modalState.step = 'catCreateConfirm';
        renderModal();
        return true;
      }

      if (target.id === 'mgmt-cat-rename-form' && modalState.type === 'categoryManager') {
        var cm2 = modalState.catMgr;
        cm2.renameError = '';
        cm2.topError = '';
        if (!trimSpaces(cm2.renameName)) {
          cm2.renameError = '分类名称不能为空。';
          renderModal();
          return true;
        }
        modalState.step = 'catRenameConfirm';
        renderModal();
        return true;
      }

      return false;
    }

    function handleClick(target) {
      if (!modalState.open) return false;

      if (target.id === 'mgmt-cancel-btn' || target.id === 'mgmt-close-done-btn') {
        closeModal(false);
        return true;
      }
      if (target.id === 'mgmt-back-btn') {
        modalState.step = 'form';
        renderModal();
        return true;
      }
      if (target.id === 'mgmt-copy-clear-date-btn' && modalState.editCopy) {
        var inp = document.getElementById('mgmt-copy-received');
        modalState.editCopy.receivedOn = '';
        if (inp) {
          inp.value = '';
          inp.focus();
        }
        return true;
      }
      if (target.id === 'mgmt-confirm-submit-btn') {
        submitCurrentModal();
        return true;
      }

      if (modalState.type === 'categoryManager' && modalState.catMgr) {
        var cm = modalState.catMgr;
        if (target.id === 'mgmt-cat-back-btn') {
          cm.topError = '';
          modalState.step = 'catList';
          renderModal();
          return true;
        }
        if (target.id === 'mgmt-cat-rename-back-btn') {
          modalState.step = 'catRenameForm';
          renderModal();
          return true;
        }
        if (target.id === 'mgmt-cat-submit-create-btn') {
          submitCategoryAction('create');
          return true;
        }
        if (target.id === 'mgmt-cat-submit-rename-btn') {
          submitCategoryAction('rename');
          return true;
        }
        if (target.id === 'mgmt-cat-submit-delete-btn') {
          captureFormValues();
          submitCategoryAction('delete');
          return true;
        }

        var renBtn = target.closest('[data-mgmt-cat-rename]');
        if (renBtn) {
          var rid = parseInt(renBtn.getAttribute('data-mgmt-cat-rename'), 10);
          var foundR = (cm.categories || []).find(function (c) { return c.id === rid; });
          if (foundR) {
            cm.targetCategory = foundR;
            cm.renameName = foundR.name;
            cm.renameError = '';
            cm.topError = '';
            modalState.step = 'catRenameForm';
            renderModal();
          }
          return true;
        }

        var delBtn = target.closest('[data-mgmt-cat-delete]');
        if (delBtn) {
          var did = parseInt(delBtn.getAttribute('data-mgmt-cat-delete'), 10);
          var foundD = (cm.categories || []).find(function (c) { return c.id === did; });
          if (foundD) {
            cm.targetCategory = foundD;
            cm.deleteImpact = null;
            cm.deleteTargetId = 1;
            cm.topError = '';
            modalState.step = 'catDeleteLoading';
            renderModal();
            httpApi.getCategoryDeleteImpact(did).then(
              function (imp) {
                if (!modalState.open || modalState.type !== 'categoryManager' || modalState.step !== 'catDeleteLoading') return;
                cm.deleteImpact = imp;
                modalState.step = 'catDeleteConfirm';
                renderModal();
              },
              function (err) {
                if (!modalState.open || modalState.type !== 'categoryManager') return;
                cm.topError = (err && err.message) || '读取删除影响范围失败。';
                modalState.step = 'catList';
                renderModal();
              }
            );
          }
          return true;
        }
      }

      return false;
    }

    return {
      isModalOpen: function () { return Boolean(modalState.open); },
      closeModal: closeModal,
      openEditBookModal: openEditBookModal,
      openEditCopyModal: openEditCopyModal,
      openToggleCopyStatusModal: openToggleCopyStatusModal,
      openRenameReaderModal: openRenameReaderModal,
      openToggleReaderStatusModal: openToggleReaderStatusModal,
      openCategoryManagerModal: openCategoryManagerModal,
      handleClick: handleClick,
      handleSubmit: handleSubmit
    };
  }

  global.LibraryManagementView = {
    create: create
  };
})(window);
