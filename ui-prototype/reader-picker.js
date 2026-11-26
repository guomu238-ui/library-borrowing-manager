(function (global) {
  'use strict';

  function esc(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // 通用可搜索且支持中文输入法组合防中断的选择引擎，同时服务“读者”与“书籍”选择场景，避免重复逻辑。
  function createSearchablePicker(config) {
    var mountEl = config.mountEl;
    var inputId = config.inputId;
    var listId = config.listId;
    var clearBtnId = config.clearBtnId;
    var statusId = config.statusId;

    var state = {
      queryText: config.initialQuery || '',
      selectedId: config.initialId > 0 ? config.initialId : null,
      isOpen: false,
      activeIndex: -1,
      isComposing: false,
      isSearching: false,
      searchError: '',
      results: []
    };
    var searchSeq = 0;

    if (state.selectedId && !state.queryText) {
      var initialItem = config.findById(state.selectedId);
      if (initialItem) {
        state.queryText = config.formatSelectedInput(initialItem);
      } else {
        state.selectedId = null;
      }
    }

    var lastNotifiedId = state.selectedId;
    if (!config.asyncSearch) {
      state.results = config.search(state.queryText);
    }

    mountEl.innerHTML =
      '<div class="reader-picker">' +
        '<label class="field-label" for="' + esc(inputId) + '">' + esc(config.labelText) + '</label>' +
        '<div class="picker-input-row">' +
          '<input id="' + esc(inputId) + '" class="text-input" type="text" role="combobox" ' +
            'aria-autocomplete="list" aria-expanded="false" aria-controls="' + esc(listId) + '" ' +
            'autocomplete="off" value="' + esc(state.queryText) + '" ' +
            'placeholder="' + esc(config.placeholder) + '">' +
          '<button type="button" class="btn btn-secondary btn-sm" id="' + esc(clearBtnId) + '">清空</button>' +
        '</div>' +
        '<div class="picker-status-line" id="' + esc(statusId) + '"></div>' +
        '<ul class="picker-listbox" id="' + esc(listId) + '" role="listbox" aria-label="' + esc(config.listAriaLabel) + '" hidden></ul>' +
      '</div>';

    var inputEl = document.getElementById(inputId);
    var clearBtn = document.getElementById(clearBtnId);
    var statusEl = document.getElementById(statusId);
    var listEl = document.getElementById(listId);

    function statusSummaryHtml() {
      if (state.selectedId) {
        var selectedItem = config.findById(state.selectedId);
        if (selectedItem) {
          return config.renderSelectedStatus(selectedItem);
        }
      }
      if (state.isComposing) {
        return '<span class="badge badge-warn">正在组合输入…</span> <span class="cell-sub">已清除旧选择；完成上屏后将按最终文字查找，再点击或回车选中。</span>';
      }
      if (state.queryText.trim()) {
        return '<span class="badge badge-warn">未确认选中</span> <span class="cell-sub">' + esc(config.pendingHintText) + '</span>';
      }
      return '<span class="badge badge-neutral">' + esc(config.unselectedBadgeText) + '</span> <span class="cell-sub">' + esc(config.emptySelectText) + '</span>';
    }

    function renderListOnly() {
      statusEl.innerHTML = statusSummaryHtml();
      inputEl.setAttribute('aria-expanded', state.isOpen ? 'true' : 'false');

      if (!state.isOpen) {
        listEl.hidden = true;
        inputEl.removeAttribute('aria-activedescendant');
        return;
      }

      listEl.hidden = false;
      if (state.isSearching) {
        listEl.innerHTML = '<li class="picker-empty" role="option" aria-disabled="true">' + esc(config.searchingText || '正在从本机服务检索书目…') + '</li>';
        inputEl.removeAttribute('aria-activedescendant');
        return;
      }
      if (state.searchError) {
        listEl.innerHTML = '<li class="picker-empty" role="option" aria-disabled="true">' + esc(state.searchError) + '</li>';
        inputEl.removeAttribute('aria-activedescendant');
        return;
      }
      if (state.results.length === 0) {
        listEl.innerHTML = '<li class="picker-empty" role="option" aria-disabled="true">' + esc(config.noMatchText) + '</li>';
        inputEl.removeAttribute('aria-activedescendant');
        return;
      }

      listEl.innerHTML = state.results.map(function (item, idx) {
        var isActive = idx === state.activeIndex;
        var isSelected = state.selectedId === item.id;
        var optId = listId + '-opt-' + item.id;
        return (
          '<li id="' + esc(optId) + '" class="picker-option' + (isActive ? ' is-highlighted' : '') + (isSelected ? ' is-selected' : '') + '" ' +
            'role="option" aria-selected="' + (isSelected ? 'true' : 'false') + '" data-picker-index="' + idx + '">' +
            config.renderOptionInner(item) +
          '</li>'
        );
      }).join('');

      if (state.activeIndex >= 0 && state.activeIndex < state.results.length) {
        var activeItem = state.results[state.activeIndex];
        var activeEl = document.getElementById(listId + '-opt-' + activeItem.id);
        if (activeEl) {
          inputEl.setAttribute('aria-activedescendant', activeEl.id);
          if (typeof activeEl.scrollIntoView === 'function') {
            activeEl.scrollIntoView({ block: 'nearest' });
          }
        }
      } else {
        inputEl.removeAttribute('aria-activedescendant');
      }
    }

    function notifySelectionIfChanged(nextId) {
      if (lastNotifiedId === nextId) {
        return;
      }
      lastNotifiedId = nextId;
      if (config.onSelectionChange) {
        config.onSelectionChange(nextId);
      }
    }

    function clearSelectionForEditing() {
      searchSeq += 1;
      state.isSearching = false;
      state.searchError = '';
      state.selectedId = null;
      state.activeIndex = -1;
      state.isOpen = false;
      renderListOnly();
      notifySelectionIfChanged(null);
    }

    function runSearch(query, openOnArrival) {
      if (!config.asyncSearch) {
        state.isSearching = false;
        state.searchError = '';
        state.results = config.search(query);
        if (openOnArrival) {
          state.isOpen = true;
        }
        renderListOnly();
        return;
      }

      var seq = ++searchSeq;
      state.isSearching = true;
      state.searchError = '';
      state.results = [];
      state.activeIndex = -1;
      if (openOnArrival) {
        state.isOpen = true;
      }
      renderListOnly();

      config.asyncSearch(query, function (err, items) {
        if (seq !== searchSeq || state.isComposing) {
          return;
        }
        state.isSearching = false;
        if (err) {
          state.searchError = err.message || '检索失败，请检查后台连接。';
          state.results = [];
        } else {
          state.searchError = '';
          state.results = items || [];
        }
        renderListOnly();
      });
    }

    function commitSelection(item) {
      if (state.isComposing) {
        return;
      }
      searchSeq += 1;
      state.isSearching = false;
      state.searchError = '';
      state.selectedId = item.id;
      state.queryText = config.formatSelectedInput(item);
      inputEl.value = state.queryText;
      state.isOpen = false;
      state.activeIndex = -1;
      state.results = [item];
      if (config.onQueryChange) config.onQueryChange(state.queryText);
      renderListOnly();
      notifySelectionIfChanged(item.id);
    }

    function handleTextUpdated(nextText) {
      state.queryText = nextText;
      state.selectedId = null;
      state.activeIndex = -1;
      if (config.onQueryChange) config.onQueryChange(nextText);
      notifySelectionIfChanged(null);
      runSearch(nextText, true);
    }

    inputEl.addEventListener('compositionstart', function () {
      state.isComposing = true;
      clearSelectionForEditing();
    });

    inputEl.addEventListener('compositionend', function () {
      state.isComposing = false;
      handleTextUpdated(inputEl.value);
    });

    inputEl.addEventListener('input', function (e) {
      if (state.isComposing || (e && e.isComposing)) {
        clearSelectionForEditing();
        return;
      }
      handleTextUpdated(inputEl.value);
    });

    inputEl.addEventListener('focus', function () {
      if (state.isComposing) {
        return;
      }
      var searchKey = state.selectedId ? '' : inputEl.value;
      state.activeIndex = -1;
      runSearch(searchKey, true);
    });

    inputEl.addEventListener('keydown', function (e) {
      if (state.isComposing || e.isComposing || e.keyCode === 229) {
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!state.isOpen) {
          runSearch(state.selectedId ? '' : inputEl.value, true);
        } else if (state.results.length > 0) {
          state.activeIndex = (state.activeIndex + 1) % state.results.length;
          renderListOnly();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (!state.isOpen) {
          runSearch(state.selectedId ? '' : inputEl.value, true);
        } else if (state.results.length > 0) {
          state.activeIndex = state.activeIndex <= 0 ? (state.results.length - 1) : (state.activeIndex - 1);
          renderListOnly();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (state.isOpen && state.activeIndex >= 0 && state.activeIndex < state.results.length) {
          commitSelection(state.results[state.activeIndex]);
        }
      } else if (e.key === 'Escape') {
        if (state.isOpen) {
          e.preventDefault();
          e.stopPropagation();
          state.isOpen = false;
          state.activeIndex = -1;
          renderListOnly();
        }
      }
    });

    listEl.addEventListener('mousedown', function (e) {
      var opt = e.target.closest('[data-picker-index]');
      if (!opt) return;
      e.preventDefault();
      if (state.isComposing) {
        return;
      }
      var idx = parseInt(opt.getAttribute('data-picker-index'), 10);
      if (idx >= 0 && idx < state.results.length) {
        commitSelection(state.results[idx]);
      }
    });

    clearBtn.addEventListener('click', function () {
      state.isComposing = false;
      state.selectedId = null;
      state.queryText = '';
      inputEl.value = '';
      state.activeIndex = -1;
      if (config.onQueryChange) config.onQueryChange('');
      notifySelectionIfChanged(null);
      runSearch('', true);
      inputEl.focus();
    });

    function onDocumentClick(e) {
      if (!mountEl.contains(e.target) && state.isOpen) {
        state.isOpen = false;
        state.activeIndex = -1;
        renderListOnly();
      }
    }
    document.addEventListener('mousedown', onDocumentClick);

    renderListOnly();

    return {
      destroy: function () {
        if (typeof document.removeEventListener === 'function') {
          document.removeEventListener('mousedown', onDocumentClick);
        }
      },
      syncSelectedItem: function (item) {
        if (!item || !(item.id > 0)) {
          return;
        }
        if (typeof config.cacheItem === 'function') {
          config.cacheItem(item);
        }
        // 只在尚未被用户输入覆盖且仍对应同一选中 ID 时同步展示文字，绝不篡改用户正在输入或组合中的文本
        if (state.isComposing || state.selectedId !== item.id) {
          return;
        }
        state.queryText = config.formatSelectedInput(item);
        inputEl.value = state.queryText;
        if (config.onQueryChange) {
          config.onQueryChange(state.queryText);
        }
        renderListOnly();
      },
      getState: function () {
        return {
          queryText: state.queryText,
          selectedId: state.selectedId,
          isOpen: state.isOpen,
          isComposing: state.isComposing,
          resultCount: state.results.length
        };
      }
    };
  }

  function createReaderPicker(options) {
    var dataAccess = options.dataAccess;
    var mode = options.mode === 'fee' ? 'fee' : (options.mode === 'renew' ? 'renew' : 'borrow');
    var itemsById = {};

    function cacheItems(list) {
      (list || []).forEach(function (item) {
        if (item && item.id > 0) {
          itemsById[item.id] = item;
        }
      });
    }

    if (options.initialItem && options.initialItem.id > 0) {
      itemsById[options.initialItem.id] = options.initialItem;
    }

    function isEligibilityDeterminable(elig) {
      if (!elig) return false;
      if (elig.evaluationValid === false) return false;
      if (elig.status === 'InvalidDate' || elig.status === 'ReaderNotFound') return false;
      return (
        typeof elig.unpaidFineCents === 'number' &&
        !isNaN(elig.unpaidFineCents) &&
        typeof elig.overdueCount === 'number' &&
        !isNaN(elig.overdueCount)
      );
    }

    function primaryBadge(item) {
      var elig = item.eligibility;
      var determinable = isEligibilityDeterminable(elig);
      if (mode === 'fee') {
        if (!determinable) {
          return { cls: 'badge-warn', text: '暂无法判定 / 费用待核对' };
        }
        if (elig.unpaidFineCents > 0) {
          return { cls: 'badge-danger', text: '未结清 ' + (item.unpaidYuan || formatReaderYuan(elig.unpaidFineCents)) };
        }
        if (elig.overdueCount > 0) {
          return { cls: 'badge-warn', text: '今日已结清（仍逾期 ' + elig.overdueCount + ' 册）' };
        }
        if (elig.status === 'ReaderDisabled') {
          return { cls: 'badge-neutral', text: '已停用 · 费用 ¥0.00' };
        }
        return { cls: 'badge-ok', text: '无未结清费用' };
      }
      if (!determinable) {
        return { cls: 'badge-warn', text: '暂无法判定' };
      }
      if (mode === 'renew') {
        if (elig.status === 'ReaderDisabled') {
          return { cls: 'badge-danger', text: '已停用（不可续借）' };
        }
        if (elig.activeCount === 0) {
          return { cls: 'badge-neutral', text: '暂无在借' };
        }
        if (typeof item.eligibleRenewCount === 'number' && item.eligibleRenewCount > 0) {
          return { cls: 'badge-ok', text: '在借 ' + elig.activeCount + ' 册 · ' + item.eligibleRenewCount + ' 册可续借' };
        }
        return { cls: 'badge-warn', text: '在借 ' + elig.activeCount + ' 册' + (typeof item.eligibleRenewCount === 'number' ? '（暂无可续借）' : '') };
      }
      var borrowOk = Boolean(elig.canBorrow && elig.status === 'Ok');
      return {
        cls: borrowOk ? 'badge-ok' : 'badge-danger',
        text: borrowOk ? '可借' : (elig.status === 'ReaderDisabled' ? '已停用' : '受限')
      };
    }

    function formatReaderYuan(cents) {
      if (cents == null || isNaN(Number(cents))) {
        return '暂无法判定';
      }
      if (dataAccess && typeof dataAccess.formatYuan === 'function') {
        return dataAccess.formatYuan(cents);
      }
      return '¥' + (Number(cents) / 100).toFixed(2);
    }

    function findReaderOptionById(readerId) {
      if (itemsById[readerId]) {
        return itemsById[readerId];
      }
      if (!dataAccess || typeof dataAccess.findReaders !== 'function') {
        return null;
      }
      var list = dataAccess.findReaders({ keyword: String(readerId) }).items;
      cacheItems(list);
      return itemsById[readerId] || null;
    }

    var asyncSearchFn = typeof options.asyncSearch === 'function'
      ? function (kw, done) {
          options.asyncSearch(kw, function (err, list) {
            if (!err) {
              cacheItems(list);
            }
            done(err, list);
          });
        }
      : null;

    return createSearchablePicker({
      mountEl: options.mountEl,
      inputId: options.inputId || 'borrow-reader-search-input',
      listId: options.listId || 'reader-picker-listbox',
      clearBtnId: options.clearBtnId || 'reader-picker-clear-btn',
      statusId: options.statusId || 'reader-picker-status',
      listAriaLabel: '匹配读者结果',
      labelText: options.labelText || '1. 搜索并明确选择借阅读者（支持中文／英文姓名或读者编号）',
      placeholder: options.placeholder || '输入读者编号（如 101）或姓名关键词（如 林清音 / Alice）',
      unselectedBadgeText: '未选择读者',
      emptySelectText: options.emptySelectText || '不默认选中首位读者；请输入姓名／编号或点击输入框从列表选择。',
      pendingHintText: '输入文字不算选中，请在下方结果中点击（或按 ↑↓ 后回车）确认具体读者。',
      searchingText: options.searchingText || '正在从本机服务检索读者…',
      noMatchText: '未找到匹配的读者（支持中文、英文忽略大小写及正整数读者编号）',
      initialId: options.initialReaderId,
      initialQuery: options.initialQuery,
      onQueryChange: options.onQueryChange,
      onSelectionChange: function (selectedId) {
        if (typeof options.onSelectionChange === 'function') {
          options.onSelectionChange(selectedId, selectedId ? (itemsById[selectedId] || null) : null);
        }
      },
      cacheItem: function (item) { cacheItems([item]); },
      findById: findReaderOptionById,
      asyncSearch: asyncSearchFn,
      search: function (kw) {
        if (!dataAccess || typeof dataAccess.findReaders !== 'function') {
          return [];
        }
        var list = dataAccess.findReaders({ keyword: kw }).items;
        cacheItems(list);
        return list;
      },
      formatSelectedInput: function (item) {
        return '#' + item.id + ' ' + item.name;
      },
      renderSelectedStatus: function (item) {
        var badge = primaryBadge(item);
        var elig = item.eligibility || {};
        var determinable = isEligibilityDeterminable(elig);
        var unpaidDisplay = determinable
          ? formatReaderYuan(elig.unpaidFineCents)
          : '暂无法判定 / 待核对';
        var activeDisplay = elig.activeCount != null ? esc(elig.activeCount) : '—';
        var maxDisplay = elig.maxActiveLoans != null ? esc(elig.maxActiveLoans) : '—';
        return (
          '<span class="badge ' + badge.cls + '">已选中 #' + esc(item.id) + ' ' + esc(item.name) + '（' + esc(badge.text) + '）</span> ' +
          '<span class="cell-sub">' + esc(item.contact.phoneShortText) + ' · 在借 ' + activeDisplay + '/' + maxDisplay + ' · 未结清 ' + esc(unpaidDisplay) + '</span>'
        );
      },
      renderOptionInner: function (item) {
        var badge = primaryBadge(item);
        var phoneTag = item.contact.hasPhone
          ? '<span class="mono">' + esc(item.contact.phoneShortText) + '</span>'
          : '<span class="badge badge-warn">手机号待补齐</span>';
        return (
          '<div class="picker-opt-main">' +
            '<span class="picker-opt-name"><strong>' + esc(item.name) + '</strong> <span class="mono">#' + esc(item.id) + '</span></span>' +
            '<span class="picker-opt-meta">' + phoneTag + ' <span class="badge ' + badge.cls + '">' + esc(badge.text) + '</span></span>' +
          '</div>' +
          '<div class="cell-sub">' + esc(item.eligibility.reasonText) + '</div>'
        );
      }
    });
  }

  function createBookPicker(options) {
    var dataAccess = options.dataAccess;
    var itemsById = {};

    function cacheItems(list) {
      (list || []).forEach(function (item) {
        if (item && item.id > 0) {
          itemsById[item.id] = item;
        }
      });
    }

    if (options.initialItem && options.initialItem.id > 0) {
      itemsById[options.initialItem.id] = options.initialItem;
    }

    function badgeToneClass(tone) {
      if (tone === 'ok') return 'badge-ok';
      if (tone === 'warn') return 'badge-warn';
      return 'badge-neutral';
    }

    function findBookById(bookId) {
      if (itemsById[bookId]) {
        return itemsById[bookId];
      }
      if (!dataAccess) {
        return null;
      }
      var list = dataAccess.findBooksForPicker({ keyword: String(bookId) }).items;
      cacheItems(list);
      return itemsById[bookId] || null;
    }

    var asyncSearchFn = typeof options.asyncSearch === 'function'
      ? function (kw, done) {
          options.asyncSearch(kw, function (err, list) {
            if (!err) {
              cacheItems(list);
            }
            done(err, list);
          });
        }
      : null;

    return createSearchablePicker({
      mountEl: options.mountEl,
      inputId: options.inputId || 'borrow-book-search-input',
      listId: options.listId || 'book-picker-listbox',
      clearBtnId: options.clearBtnId || 'book-picker-clear-btn',
      statusId: options.statusId || 'book-picker-status',
      listAriaLabel: '匹配书籍结果',
      labelText: options.labelText || '2. 搜索并选择书籍（支持书名、作者关键词或书籍编号）',
      placeholder: options.placeholder || '输入书籍编号（如 1）或书名／作者关键词（如 计算机 / Bryant）',
      unselectedBadgeText: '未选择书籍',
      emptySelectText: options.emptySelectText || '请输入书名／作者／编号或点击输入框从列表选择书籍。',
      pendingHintText: '输入文字不算选中，请在下方结果中点击（或按 ↑↓ 后回车）确认具体书籍。',
      noMatchText: '未找到匹配的书籍（支持书名、作者英文忽略大小写及正整数书籍编号）',
      initialId: options.initialBookId,
      initialQuery: options.initialQuery,
      onQueryChange: options.onQueryChange,
      onSelectionChange: function (selectedId) {
        if (typeof options.onSelectionChange === 'function') {
          options.onSelectionChange(selectedId, selectedId ? (itemsById[selectedId] || null) : null);
        }
      },
      cacheItem: function (item) { cacheItems([item]); },
      findById: findBookById,
      asyncSearch: asyncSearchFn,
      search: function (kw) {
        if (!dataAccess) {
          return [];
        }
        var list = dataAccess.findBooksForPicker({ keyword: kw }).items;
        cacheItems(list);
        return list;
      },
      formatSelectedInput: function (item) {
        return '#' + item.id + ' 《' + item.title + '》';
      },
      renderSelectedStatus: function (item) {
        return (
          '<span class="badge ' + badgeToneClass(item.stockBadge.tone) + '">已选中 #' + esc(item.id) + '（' + esc(item.stockBadge.text) + '）</span> ' +
          '<span class="cell-sub">' + esc(item.summaryText) + '</span>'
        );
      },
      renderOptionInner: function (item) {
        return (
          '<div class="picker-opt-main">' +
            '<span class="picker-opt-name"><strong>《' + esc(item.title) + '》</strong> <span class="mono">#' + esc(item.id) + '</span></span>' +
            '<span class="picker-opt-meta">' +
              (item.categoryLabel ? '<span class="badge badge-neutral">' + esc(item.categoryLabel) + '</span> ' : '') +
              '<span class="badge ' + badgeToneClass(item.stockBadge.tone) + '">' + esc(item.stockBadge.text) + '</span>' +
            '</span>' +
          '</div>' +
          '<div class="cell-sub">' + esc(item.author) + ' · ' + esc(item.summaryText) + '</div>'
        );
      }
    });
  }

  global.LibraryReaderPicker = {
    create: createReaderPicker
  };
  global.LibraryBookPicker = {
    create: createBookPicker
  };
})(window);
