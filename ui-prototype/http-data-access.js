(function (global) {
  'use strict';

  function trimSpaces(str) {
    return String(str || '').replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
  }

  function buildStockBadge(book) {
    var avail = book && book.availability ? book.availability : { total: 0, borrowed: 0, available: 0, withdrawn: 0 };
    var total = avail.total || 0;
    var borrowed = avail.borrowed || 0;
    var withdrawn = avail.withdrawn || 0;
    var available = avail.available != null ? avail.available : 0;
    if (book.stockState === 'NoCopies' || total === 0) {
      return {
        code: 'NoCopies',
        text: '本馆暂未收藏',
        tone: 'neutral'
      };
    }
    if (book.stockState === 'AllWithdrawn' || (total > 0 && available === 0 && borrowed === 0 && withdrawn >= total)) {
      return {
        code: 'AllWithdrawn',
        text: '已全部下架（暂无可借）',
        tone: 'neutral'
      };
    }
    if (book.stockState === 'BorrowedAndWithdrawn' || (available === 0 && borrowed > 0 && withdrawn > 0)) {
      return {
        code: 'BorrowedAndWithdrawn',
        text: '在借与下架（暂无可借）',
        tone: 'warn'
      };
    }
    if (book.stockState === 'AllBorrowed' || available === 0) {
      return {
        code: 'AllBorrowed',
        text: '当前暂无可借馆藏',
        tone: 'warn'
      };
    }
    return {
      code: 'Available',
      text: '可借 ' + available + ' 册',
      tone: 'ok'
    };
  }

  function enrichBook(book) {
    var avail = book && book.availability ? book.availability : { total: 0, borrowed: 0, available: 0, withdrawn: 0 };
    var withdrawnCount = avail.withdrawn || 0;
    return {
      id: book.id,
      categoryId: book.categoryId,
      categoryLabel: book.categoryLabel || '',
      title: book.title || '',
      author: book.author || '',
      isbn: book.isbn || '',
      customCover: book.customCover || null,
      availability: {
        total: avail.total || 0,
        borrowed: avail.borrowed || 0,
        available: avail.available || 0,
        withdrawn: withdrawnCount
      },
      stockState: book.stockState || 'NoCopies',
      stockBadge: buildStockBadge(book),
      summaryText:
        '馆藏 ' + (avail.total || 0) +
        ' 册' + (withdrawnCount > 0 ? ('（含下架 ' + withdrawnCount + ' 册）') : '') +
        '，已借出 ' + (avail.borrowed || 0) +
        ' 册，可借 ' + (avail.available || 0) + ' 册'
    };
  }

  function enrichCopy(copy, serverLocalDate) {
    var receivedOn = copy.receivedOn || '';
    var location = trimSpaces(copy.location || '');
    var onLoan = Boolean(copy.onLoan);
    var withdrawn = Boolean(copy.withdrawn);
    var dueOn = copy.dueOn || '';
    return {
      id: copy.id,
      bookId: copy.bookId,
      receivedOn: receivedOn,
      receivedOnText: receivedOn ? receivedOn : '入库日期未登记',
      location: location,
      locationText: location ? location : '存放位置未登记',
      withdrawn: withdrawn,
      onLoan: onLoan,
      statusText: withdrawn ? '已下架' : (onLoan ? '已借出' : '可借'),
      activeLoanId: copy.activeLoanId != null ? copy.activeLoanId : null,
      borrowerId: copy.borrowerId != null ? copy.borrowerId : null,
      borrowerName: copy.borrowerName || '',
      dueOn: dueOn,
      isOverdue: Boolean(!withdrawn && onLoan && dueOn && serverLocalDate && dueOn < serverLocalDate)
    };
  }

  function createHttpError(code, message, httpStatus, isNetworkError, isAmbiguousOutcome) {
    var err = new Error(message || '请求失败');
    err.code = code || 'RequestFailed';
    err.httpStatus = typeof httpStatus === 'number' ? httpStatus : 0;
    err.isNetworkError = Boolean(isNetworkError);
    err.isAmbiguousOutcome = Boolean(isAmbiguousOutcome);
    return err;
  }

  function parseJsonResponsePromise(response, isWriteRequest) {
    return response.text().then(
      function (rawText) {
        var payload = null;
        try {
          payload = rawText ? JSON.parse(rawText) : null;
        } catch (_parseErr) {
          throw createHttpError(
            isWriteRequest ? 'NetworkUncertain' : 'InvalidResponse',
            isWriteRequest
              ? '未收到有效的 JSON 保存回执（HTTP ' + response.status + '），无法确认是否已写入，请刷新核对。'
              : '本机服务返回了无效的 JSON 响应（HTTP ' + response.status + '）。',
            response.status,
            false,
            isWriteRequest
          );
        }

        if (!response.ok || !payload || payload.ok === false) {
          var errObj = (payload && payload.error) ? payload.error : {};
          throw createHttpError(
            errObj.code || ('Http' + response.status),
            errObj.message || ('请求失败（HTTP ' + response.status + '）。'),
            response.status,
            false,
            false
          );
        }

        return payload;
      },
      function () {
        throw createHttpError(
          isWriteRequest ? 'NetworkUncertain' : 'NetworkError',
          isWriteRequest
            ? '读取保存回执时连接中断，无法确认是否已保存，请刷新列表核对。'
            : '读取本机服务响应失败。',
          response.status,
          true,
          isWriteRequest
        );
      }
    );
  }

  function fetchJson(url, options) {
    var opts = options || {};
    var fetchOpts = {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json'
      }
    };
    if (opts.signal) {
      fetchOpts.signal = opts.signal;
    }

    return global.fetch(url, fetchOpts).then(
      function (response) {
        return parseJsonResponsePromise(response, false);
      },
      function (err) {
        if (err && err.name === 'AbortError') {
          var aborted = new Error('请求已取消');
          aborted.aborted = true;
          throw aborted;
        }
        throw createHttpError(
          'NetworkError',
          '无法连接本机只读／工作台服务（请检查 library_web.exe 是否仍在运行）。',
          0,
          true,
          false
        );
      }
    );
  }

  var DEFAULT_WRITE_TIMEOUT_MS = 30000;
  var adapterConfig = global.LibraryHttpDataAccessConfig || {
    writeTimeoutMs: DEFAULT_WRITE_TIMEOUT_MS
  };
  global.LibraryHttpDataAccessConfig = adapterConfig;

  var contextState = {
    generation: null,
    dataPath: '',
    stale: false,
    expectedGeneration: null,
    observedServerGeneration: '',
    healthSeq: 0,
    onStaleGeneration: null
  };

  function setStaleGenerationListener(cb) {
    contextState.onStaleGeneration = typeof cb === 'function' ? cb : null;
  }

  function getContextGeneration() {
    return contextState.generation;
  }

  function getContextDataPath() {
    return contextState.dataPath;
  }

  function isGenerationStale() {
    return Boolean(contextState.stale);
  }

  function resetContextGeneration(nextGeneration) {
    contextState.healthSeq += 1;
    contextState.generation = nextGeneration || null;
    contextState.stale = false;
    contextState.expectedGeneration = null;
    contextState.observedServerGeneration = nextGeneration || '';
  }

  function triggerStaleGeneration(serverGen, expectedGen) {
    contextState.stale = true;
    contextState.expectedGeneration = expectedGen != null ? expectedGen : contextState.generation;
    if (serverGen) {
      contextState.observedServerGeneration = serverGen;
    }
    if (contextState.onStaleGeneration) {
      try {
        contextState.onStaleGeneration({
          expectedGeneration: contextState.expectedGeneration,
          serverGeneration: contextState.observedServerGeneration
        });
      } catch (_ignore) {}
    }
  }

  function resolveWriteTimeoutMs(options) {
    if (options && typeof options.timeoutMs === 'number' && isFinite(options.timeoutMs) && options.timeoutMs > 0) {
      return Math.floor(options.timeoutMs);
    }
    if (adapterConfig && typeof adapterConfig.writeTimeoutMs === 'number' && isFinite(adapterConfig.writeTimeoutMs) && adapterConfig.writeTimeoutMs > 0) {
      return Math.floor(adapterConfig.writeTimeoutMs);
    }
    if (typeof global.__LIBRARY_WRITE_TIMEOUT_MS__ === 'number' && isFinite(global.__LIBRARY_WRITE_TIMEOUT_MS__) && global.__LIBRARY_WRITE_TIMEOUT_MS__ > 0) {
      return Math.floor(global.__LIBRARY_WRITE_TIMEOUT_MS__);
    }
    return DEFAULT_WRITE_TIMEOUT_MS;
  }

  function postFormJson(url, fields, options) {
    var opts = options || {};
    var bodyParams = new global.URLSearchParams();
    Object.keys(fields || {}).forEach(function (k) {
      if (fields[k] !== undefined && fields[k] !== null) {
        bodyParams.set(k, String(fields[k]));
      }
    });

    var timeoutMs = resolveWriteTimeoutMs(opts);
    var controller = typeof global.AbortController === 'function' ? new global.AbortController() : null;
    var externalSignal = opts.signal || null;

    var writeHeaders = {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Library-Write': '1',
      Accept: 'application/json'
    };
    if (opts.generation != null) {
      writeHeaders['X-Library-Data-Generation'] = String(opts.generation);
    } else if (contextState.generation) {
      writeHeaders['X-Library-Data-Generation'] = String(contextState.generation);
    }

    var fetchOpts = {
      method: 'POST',
      cache: 'no-store',
      headers: writeHeaders,
      body: bodyParams.toString()
    };
    if (controller) {
      fetchOpts.signal = controller.signal;
    } else if (externalSignal) {
      fetchOpts.signal = externalSignal;
    }

    return new Promise(function (resolve, reject) {
      var settled = false;
      var timedOut = false;
      var timerId = null;

      function cleanup() {
        if (timerId !== null) {
          global.clearTimeout(timerId);
          timerId = null;
        }
        if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
      }

      function settleResolve(val) {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      }

      function settleReject(err) {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      }

      function onTimeout() {
        if (settled) return;
        timedOut = true;
        if (controller && typeof controller.abort === 'function') {
          try {
            controller.abort();
          } catch (_ignore) {}
        }
        var secsLabel = timeoutMs >= 1000
          ? (Math.round(timeoutMs / 100) / 10) + ' 秒'
          : (timeoutMs + ' 毫秒');
        settleReject(createHttpError(
          'WriteTimeout',
          '等待本机服务响应超时（超过 ' + secsLabel + '），无法确认此次保存是否已写入磁盘，请刷新列表核对，切勿盲目重复提交。',
          0,
          true,
          true
        ));
      }

      function onExternalAbort() {
        if (controller && typeof controller.abort === 'function') {
          try {
            controller.abort();
          } catch (_ignore) {}
        }
        settleReject(createHttpError(
          'NetworkUncertain',
          '保存请求已取消，无法确认后台是否已完成保存，请刷新书目列表核对。',
          0,
          true,
          true
        ));
      }

      if (externalSignal) {
        if (externalSignal.aborted) {
          onExternalAbort();
          return;
        }
        if (typeof externalSignal.addEventListener === 'function') {
          externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
      }

      // 定时器覆盖从发出请求到完整读取 response.text() 的全过程；任何正常或失败结束都会清理。
      timerId = global.setTimeout(onTimeout, timeoutMs);

      var fetchPromise;
      try {
        fetchPromise = global.fetch(url, fetchOpts);
      } catch (syncErr) {
        settleReject(createHttpError(
          'NetworkUncertain',
          '发起保存请求失败，请检查服务连接后再试。',
          0,
          true,
          true
        ));
        return;
      }

      Promise.resolve(fetchPromise)
        .then(function (response) {
          if (settled) return;
          return parseJsonResponsePromise(response, true);
        })
        .then(
          function (payload) {
            if (settled) return;
            settleResolve(payload);
          },
          function (err) {
            if (settled || timedOut) return;
            if (err && err.name === 'AbortError') {
              settleReject(createHttpError(
                'NetworkUncertain',
                '保存请求等待已超时或被取消，无法确认后台是否已完成保存，请刷新书目列表核对。',
                0,
                true,
                true
              ));
              return;
            }
            if (err && err.code) {
              if (err.code === 'StaleGeneration') {
                triggerStaleGeneration('', writeHeaders['X-Library-Data-Generation'] || contextState.generation);
              }
              settleReject(err);
              return;
            }
            settleReject(createHttpError(
              'NetworkUncertain',
              '发送或接收保存请求时连接中断，无法确认是否已写入，请刷新列表核对，切勿盲目重复提交。',
              0,
              true,
              true
            ));
          }
        );
    });
  }

  function getHealth(options) {
    var seq = ++contextState.healthSeq;
    return fetchJson('/api/health', options).then(function (data) {
      if (data && data.dataPath) {
        contextState.dataPath = String(data.dataPath);
      }
      if (seq === contextState.healthSeq && data && typeof data.generation === 'string' && data.generation) {
        if (contextState.generation === null) {
          contextState.generation = data.generation;
          contextState.observedServerGeneration = data.generation;
          contextState.stale = false;
        } else if (data.generation !== contextState.generation) {
          // 严禁把旧上下文悄悄换成新 generation 继续提交；先标脏使旧确认失效！
          triggerStaleGeneration(data.generation, contextState.generation);
        }
      }
      return data;
    });
  }

  function listCategories(options) {
    return fetchJson('/api/categories', options).then(function (data) {
      var catRaw = data.catalog || {};
      return {
        catalog: {
          id: 0,
          name: catRaw.scopeName || '全部',
          isOverview: true,
          bookCount: catRaw.bookCount || 0,
          copyCount: catRaw.copyCount || 0,
          borrowedCount: catRaw.borrowedCount || 0,
          availableCount: catRaw.availableCount || 0,
          withdrawnCount: catRaw.withdrawnCount || 0
        },
        categories: (data.categories || []).map(function (c) {
          return {
            id: c.id,
            name: c.name,
            isOverview: false,
            bookCount: c.bookCount || 0,
            copyCount: c.copyCount || 0,
            borrowedCount: c.borrowedCount || 0,
            availableCount: c.availableCount || 0,
            withdrawnCount: c.withdrawnCount || 0
          };
        })
      };
    });
  }

  function listBooks(params, options) {
    var p = params || {};
    var qs = new global.URLSearchParams();
    var scopeId = typeof p.categoryId === 'number' ? p.categoryId : 0;
    qs.set('scopeCategoryId', String(scopeId));
    if (p.keyword != null && String(p.keyword) !== '') {
      qs.set('keyword', String(p.keyword));
    }

    return fetchJson('/api/books?' + qs.toString(), options).then(function (data) {
      var summary = data.scopeSummary || {};
      return {
        scopeCategoryId: data.scopeCategoryId != null ? data.scopeCategoryId : scopeId,
        scopeName: data.scopeName || '全部',
        keyword: data.keyword || '',
        scopeSummary: {
          bookCount: summary.bookCount || 0,
          copyCount: summary.copyCount || 0,
          borrowedCount: summary.borrowedCount || 0,
          availableCount: summary.availableCount || 0,
          withdrawnCount: summary.withdrawnCount || 0
        },
        matchedCount: data.matchedCount != null ? data.matchedCount : (data.items || []).length,
        items: (data.items || []).map(enrichBook)
      };
    });
  }

  function getBookDetail(bookId, serverLocalDate, options) {
    var safeId = encodeURIComponent(String(bookId));
    return fetchJson('/api/books/' + safeId, options).then(function (data) {
      var book = enrichBook(data.book || {});
      book.copies = (data.copies || []).map(function (c) {
        return enrichCopy(c, serverLocalDate || '');
      });
      return book;
    });
  }

  function listCovers(options) {
    return fetchJson('/api/books/covers', options).then(function (data) {
      return (data && data.covers && typeof data.covers === 'object') ? data.covers : {};
    });
  }

  function setBookCover(bookId, payload, options) {
    var safeId = encodeURIComponent(String(bookId));
    var p = payload || {};
    var fields = {
      mode: p.mode != null ? String(p.mode) : 'auto'
    };
    if (p.presetId != null && p.presetId !== '') {
      fields.presetId = String(p.presetId);
    }
    if (p.imageBase64 != null && p.imageBase64 !== '') {
      fields.imageBase64 = String(p.imageBase64);
    }
    return postFormJson('/api/books/' + safeId + '/cover', fields, options).then(function (data) {
      return {
        bookId: data && data.bookId != null ? data.bookId : Number(bookId),
        cover: (data && data.cover) || { mode: 'auto' }
      };
    });
  }

  // 供新增馆藏页选书组件使用：同时支持书名／作者关键词与纯数字书籍编号精确命中并去重排序
  function searchBooksForPicker(keyword, options) {
    var kwTrim = trimSpaces(keyword || '');
    var isPositiveInt = /^[0-9]+$/.test(kwTrim) && parseInt(kwTrim, 10) > 0 && parseInt(kwTrim, 10) <= 2147483647;
    var numericId = isPositiveInt ? parseInt(kwTrim, 10) : null;

    var listPromise = listBooks({ categoryId: 0, keyword: kwTrim }, options);
    var detailPromise = numericId
      ? getBookDetail(numericId, '', options).then(
          function (b) { return b; },
          function (err) {
            if (err && (err.code === 'BookNotFound' || err.httpStatus === 404)) {
              return null;
            }
            throw err;
          }
        )
      : Promise.resolve(null);

    return Promise.all([listPromise, detailPromise]).then(function (results) {
      var listItems = results[0].items || [];
      var exactBook = results[1];
      var byId = {};
      var merged = [];

      if (exactBook && exactBook.id > 0) {
        byId[exactBook.id] = true;
        merged.push(exactBook);
      }
      listItems.forEach(function (b) {
        if (!byId[b.id]) {
          byId[b.id] = true;
          merged.push(b);
        }
      });
      merged.sort(function (a, b) {
        return a.id - b.id;
      });
      return merged;
    });
  }

  function createBook(payload, options) {
    var p = payload || {};
    var fields = {
      title: p.title != null ? String(p.title) : '',
      author: p.author != null ? String(p.author) : '',
      isbn: p.isbn != null ? String(p.isbn) : '',
      categoryId: p.categoryId != null ? String(p.categoryId) : '1',
      createIfMissing: p.createIfMissing ? '1' : '0'
    };
    return postFormJson('/api/books', fields, options).then(function (data) {
      return {
        createdLibrary: Boolean(data.createdLibrary),
        bookId: data.bookId,
        book: enrichBook(data.book || {})
      };
    });
  }

  function createBookCopy(bookId, payload, serverLocalDate, options) {
    var safeId = encodeURIComponent(String(bookId));
    var p = payload || {};
    var fields = {
      receivedOn: p.receivedOn != null ? String(p.receivedOn) : '',
      location: p.location != null ? String(p.location) : ''
    };
    return postFormJson('/api/books/' + safeId + '/copies', fields, options).then(function (data) {
      return {
        copyId: data.copyId,
        bookId: data.bookId,
        book: enrichBook(data.book || {}),
        copy: enrichCopy(data.copy || {}, serverLocalDate || '')
      };
    });
  }

  function normalizeCentsString(raw) {
    if (raw === null || raw === undefined || raw === '') {
      return null;
    }
    if (typeof raw === 'string') {
      if (!/^\d+$/.test(raw)) {
        return null;
      }
      var stripped = raw.replace(/^0+/, '');
      return stripped === '' ? '0' : stripped;
    }
    if (typeof raw === 'number' && isFinite(raw) && raw >= 0 && Math.floor(raw) === raw) {
      return String(raw);
    }
    return null;
  }

  function compareCentsStrings(left, right) {
    var a = normalizeCentsString(left);
    var b = normalizeCentsString(right);
    if (a === null || b === null) {
      return null;
    }
    if (a.length !== b.length) {
      return a.length < b.length ? -1 : 1;
    }
    if (a === b) {
      return 0;
    }
    return a < b ? -1 : 1;
  }

  function isPositiveCentsString(raw) {
    var s = normalizeCentsString(raw);
    return Boolean(s !== null && s !== '0');
  }

  function formatCentsStringYuan(raw) {
    var s = normalizeCentsString(raw);
    if (s === null) {
      return '暂无法判定';
    }
    while (s.length < 3) {
      s = '0' + s;
    }
    return '¥' + s.slice(0, -2) + '.' + s.slice(-2);
  }

  function formatYuan(cents) {
    if (typeof cents === 'string') {
      return formatCentsStringYuan(cents);
    }
    if (cents == null || isNaN(Number(cents))) {
      return '暂无法判定';
    }
    return '¥' + (Number(cents) / 100).toFixed(2);
  }

  function buildReaderEligibilityReason(rawElig) {
    var status = rawElig.status || 'InvalidDate';
    var evaluationValid = rawElig.evaluationValid !== false && status !== 'InvalidDate' && status !== 'ReaderNotFound';
    if (!evaluationValid) {
      return rawElig.errorMessage || '历史借还或缴费日期晚于当前服务器日期，暂无法判定借阅资格。';
    }
    var activeCount = rawElig.activeCount || 0;
    var maxLoans = rawElig.maxActiveLoans != null ? rawElig.maxActiveLoans : 3;
    var overdueCount = rawElig.overdueCount || 0;
    var unpaidCents = rawElig.unpaidFineCents != null ? rawElig.unpaidFineCents : 0;
    switch (status) {
      case 'Ok':
        return '可正常借阅（在借 ' + activeCount + ' / ' + maxLoans + ' 册）';
      case 'ReaderDisabled':
        return rawElig.errorMessage || '该读者已停用，暂停借书与续借';
      case 'LimitReached':
        return '已借满上限（' + activeCount + ' / ' + maxLoans + ' 册），请先归还后再借';
      case 'HasOverdue':
        return '有 ' + overdueCount + ' 册逾期未还（费用已结清），归还前暂停借书与续借';
      case 'HasUnpaidFine':
        return '仍有未结清逾期费用 ' + formatYuan(unpaidCents) + '，结清后恢复借阅资格';
      case 'HasOverdueAndUnpaidFine':
        return '存在 ' + overdueCount + ' 册逾期未还，且有未结清逾期费用 ' + formatYuan(unpaidCents);
      default:
        return '暂无法判定借阅资格。';
    }
  }

  function enrichReader(rawReader) {
    var r = rawReader || {};
    var c = r.contact || {};
    var phoneTrim = trimSpaces(c.phone || '');
    var emailTrim = trimSpaces(c.email || '');
    var legacyTrim = trimSpaces(c.legacyContact || '');
    var last4 = c.phoneLast4 != null && c.phoneLast4 !== ''
      ? String(c.phoneLast4)
      : (phoneTrim.length >= 4 ? phoneTrim.slice(-4) : phoneTrim);
    var hasPhone = Boolean(c.hasPhone || phoneTrim.length > 0);
    var hasEmail = Boolean(c.hasEmail || emailTrim.length > 0);
    var hasLegacy = Boolean(c.hasLegacy || legacyTrim.length > 0);

    var rawElig = r.eligibility || {};
    var evaluationValid = rawElig.evaluationValid !== false &&
      rawElig.status !== 'InvalidDate' &&
      rawElig.status !== 'ReaderNotFound';

    var enabled = r.enabled !== false;
    return {
      id: r.id,
      name: r.name || '',
      enabled: enabled,
      statusText: enabled ? '正常启用' : '已停用',
      contact: {
        hasPhone: hasPhone,
        phone: phoneTrim,
        phoneLast4: last4,
        phoneShortText: hasPhone ? ('尾号 ' + last4) : '手机号待补齐',
        phoneText: hasPhone ? phoneTrim : '手机号待补齐',
        hasEmail: hasEmail,
        email: emailTrim,
        emailText: hasEmail ? emailTrim : '未填写',
        hasLegacy: hasLegacy,
        legacyContact: legacyTrim,
        legacyText: hasLegacy ? (legacyTrim + '（旧联系资料，待核实）') : ''
      },
      eligibility: {
        evaluationValid: evaluationValid,
        status: rawElig.status || 'InvalidDate',
        maxActiveLoans: rawElig.maxActiveLoans != null ? rawElig.maxActiveLoans : 3,
        activeCount: rawElig.activeCount != null ? rawElig.activeCount : 0,
        overdueCount: evaluationValid ? (rawElig.overdueCount || 0) : null,
        unpaidFineCents: evaluationValid ? (rawElig.unpaidFineCents || 0) : null,
        canBorrow: Boolean(evaluationValid && rawElig.canBorrow),
        errorMessage: rawElig.errorMessage || '',
        reasonText: buildReaderEligibilityReason(rawElig)
      }
    };
  }

  function enrichReaderActiveLoan(rawLoan) {
    var l = rawLoan || {};
    return {
      loanId: l.loanId,
      copyId: l.copyId,
      bookId: l.bookId || 0,
      bookTitle: l.bookTitle || '未知书籍',
      borrowedOn: l.borrowedOn || '',
      dueOn: l.dueOn || '',
      renewalCount: l.renewalCount != null ? l.renewalCount : 0,
      displayState: l.displayState || 'InvalidDate'
    };
  }

  function listReaders(params, options) {
    var p = params || {};
    var qs = new global.URLSearchParams();
    var filterMode = p.filter || 'all';
    qs.set('filter', String(filterMode));
    if (p.keyword != null && String(p.keyword) !== '') {
      qs.set('keyword', String(p.keyword));
    }
    return fetchJson('/api/readers?' + qs.toString(), options).then(function (data) {
      return {
        asOf: data.asOf || '',
        keyword: data.keyword || '',
        filter: data.filter || filterMode,
        totalReaders: data.totalReaders != null ? data.totalReaders : 0,
        matchedCount: data.matchedCount != null ? data.matchedCount : (data.items || []).length,
        items: (data.items || []).map(enrichReader)
      };
    });
  }

  function getReaderDetail(readerId, options) {
    var safeId = encodeURIComponent(String(readerId));
    return fetchJson('/api/readers/' + safeId, options).then(function (data) {
      return {
        asOf: data.asOf || '',
        reader: enrichReader(data.reader || {}),
        activeLoans: (data.activeLoans || []).map(enrichReaderActiveLoan)
      };
    });
  }

  function createReader(payload, options) {
    var p = payload || {};
    var fields = {
      name: p.name != null ? String(p.name) : '',
      phone: p.phone != null ? String(p.phone) : '',
      email: p.email != null ? String(p.email) : ''
    };
    return postFormJson('/api/readers', fields, options).then(function (data) {
      return {
        asOf: data.asOf || '',
        readerId: data.readerId,
        reader: enrichReader(data.reader || {})
      };
    });
  }

  function updateReaderContact(readerId, payload, options) {
    var safeId = encodeURIComponent(String(readerId));
    var p = payload || {};
    var fields = {
      phone: p.phone != null ? String(p.phone) : '',
      email: p.email != null ? String(p.email) : ''
    };
    return postFormJson('/api/readers/' + safeId + '/contact', fields, options).then(function (data) {
      return {
        asOf: data.asOf || '',
        readerId: data.readerId,
        changed: Boolean(data.changed),
        reader: enrichReader(data.reader || {})
      };
    });
  }

  function enrichLoanRecord(raw) {
    var item = raw || {};
    var f = item.fine || {};
    var r = item.renewal || {};
    var fineValid = f.fineValid !== false;
    var overdueDays = fineValid ? (f.overdueDays != null ? f.overdueDays : 0) : null;
    var accruedCents = fineValid ? (f.accruedCents != null ? f.accruedCents : 0) : null;
    var paidCents = fineValid ? (f.paidCents != null ? f.paidCents : 0) : null;
    var unpaidCents = fineValid ? (f.unpaidCents != null ? f.unpaidCents : 0) : null;
    var evalValid = r.evaluationValid !== false;
    return {
      loanId: item.loanId,
      readerId: item.readerId,
      readerName: item.readerName || '',
      readerEnabled: item.readerEnabled !== false,
      readerHasPhone: Boolean(item.readerHasPhone),
      readerPhoneLast4: item.readerPhoneLast4 || '',
      copyId: item.copyId,
      copyWithdrawn: Boolean(item.copyWithdrawn),
      bookId: item.bookId,
      bookTitle: item.bookTitle || '未知书籍',
      bookAuthor: item.bookAuthor || '',
      bookIsbn: item.bookIsbn || '',
      copyLocation: trimSpaces(item.copyLocation || ''),
      copyLocationText: trimSpaces(item.copyLocation || '') || '存放位置未登记',
      borrowedOn: item.borrowedOn || '',
      dueOn: item.dueOn || '',
      returnedOn: item.returnedOn || '',
      displayState: item.displayState || 'InvalidDate',
      daysDelta: item.daysDelta != null ? item.daysDelta : null,
      renewalCount: item.renewalCount != null ? item.renewalCount : 0,
      maxRenewals: item.maxRenewals != null ? item.maxRenewals : 2,
      renewals: (item.renewals || []).map(function (entry) {
        return {
          renewedOn: entry.renewedOn || '',
          previousDueOn: entry.previousDueOn || '',
          newDueOn: entry.newDueOn || ''
        };
      }),
      fine: {
        fineValid: fineValid,
        fineApplicable: Boolean(fineValid && f.fineApplicable),
        overdueDays: overdueDays,
        accruedCents: accruedCents,
        accruedYuan: accruedCents != null ? formatYuan(accruedCents) : '暂无法判定',
        paidCents: paidCents,
        paidYuan: paidCents != null ? formatYuan(paidCents) : '暂无法判定',
        unpaidCents: unpaidCents,
        unpaidYuan: unpaidCents != null ? formatYuan(unpaidCents) : '暂无法判定',
        errorMessage: f.errorMessage || ''
      },
      renewal: {
        evaluationValid: evalValid,
        eligible: Boolean(evalValid && r.eligible),
        status: r.status || 'InvalidDate',
        renewalCount: r.renewalCount != null ? r.renewalCount : (item.renewalCount != null ? item.renewalCount : 0),
        maxRenewals: r.maxRenewals != null ? r.maxRenewals : (item.maxRenewals != null ? item.maxRenewals : 2),
        currentDueOn: r.currentDueOn || item.dueOn || '',
        newDueOn: r.newDueOn || '',
        openOn: r.openOn || '',
        daysUntilDue: r.daysUntilDue != null ? r.daysUntilDue : null,
        reasonMessage: r.reasonMessage || ''
      }
    };
  }

  function listLoansByReader(readerId, stateMode, options) {
    var qs = new global.URLSearchParams();
    qs.set('readerId', String(readerId));
    qs.set('state', stateMode === 'all' ? 'all' : 'active');
    return fetchJson('/api/loans?' + qs.toString(), options).then(function (data) {
      return {
        asOf: data.asOf || '',
        queryType: data.queryType || 'reader',
        state: data.state || 'active',
        reader: enrichReader(data.reader || {}),
        totalActiveCount: data.totalActiveCount != null ? data.totalActiveCount : 0,
        matchedCount: data.matchedCount != null ? data.matchedCount : (data.items || []).length,
        items: (data.items || []).map(enrichLoanRecord)
      };
    });
  }

  function findActiveLoanByCopy(copyId, options) {
    var qs = new global.URLSearchParams();
    qs.set('copyId', String(copyId));
    qs.set('state', 'active');
    return fetchJson('/api/loans?' + qs.toString(), options).then(function (data) {
      var rawCopy = data.copy || {};
      return {
        asOf: data.asOf || '',
        queryType: data.queryType || 'copy',
        state: data.state || 'active',
        copy: {
          id: rawCopy.id,
          bookId: rawCopy.bookId,
          bookTitle: rawCopy.bookTitle || '未知书籍',
          bookAuthor: rawCopy.bookAuthor || '',
          location: trimSpaces(rawCopy.location || ''),
          locationText: trimSpaces(rawCopy.location || '') || '存放位置未登记',
          withdrawn: Boolean(rawCopy.withdrawn),
          onLoan: Boolean(rawCopy.onLoan)
        },
        matchedCount: data.matchedCount != null ? data.matchedCount : (data.items || []).length,
        items: (data.items || []).map(enrichLoanRecord)
      };
    });
  }

  function getLoanDetail(loanId, options) {
    var safeId = encodeURIComponent(String(loanId));
    return fetchJson('/api/loans/' + safeId, options).then(function (data) {
      return {
        asOf: data.asOf || '',
        loan: enrichLoanRecord(data.loan || {}),
        reader: enrichReader(data.reader || {}),
        book: enrichBook(data.book || {})
      };
    });
  }

  function previewBorrow(readerId, copyId, options) {
    var qs = new global.URLSearchParams();
    qs.set('readerId', String(readerId));
    qs.set('copyId', String(copyId));
    return fetchJson('/api/circulation/borrow-preview?' + qs.toString(), options).then(function (data) {
      var asOf = data.asOf || '';
      return {
        asOf: asOf,
        allowed: Boolean(data.allowed),
        reasonCode: data.reasonCode || 'InvalidDate',
        reasonMessage: data.reasonMessage || '',
        proposedBorrowedOn: data.proposedBorrowedOn || '',
        proposedDueOn: data.proposedDueOn || '',
        loanTermDays: data.loanTermDays != null ? data.loanTermDays : 30,
        reader: enrichReader(data.reader || {}),
        book: enrichBook(data.book || {}),
        copy: enrichCopy(data.copy || {}, asOf)
      };
    });
  }

  function borrowLoan(payload, options) {
    var p = payload || {};
    var fields = {
      readerId: p.readerId != null ? String(p.readerId) : '',
      copyId: p.copyId != null ? String(p.copyId) : '',
      expectedAsOf: p.expectedAsOf != null ? String(p.expectedAsOf) : ''
    };
    return postFormJson('/api/loans', fields, options).then(function (data) {
      return {
        asOf: data.asOf || '',
        loanId: data.loanId,
        borrowedOn: data.borrowedOn || '',
        dueOn: data.dueOn || '',
        loan: enrichLoanRecord(data.loan || {}),
        reader: enrichReader(data.reader || {}),
        book: enrichBook(data.book || {})
      };
    });
  }

  function returnLoan(loanId, payload, options) {
    var safeId = encodeURIComponent(String(loanId));
    var p = payload || {};
    var fields = {
      expectedAsOf: p.expectedAsOf != null ? String(p.expectedAsOf) : '',
      expectedDueOn: p.expectedDueOn != null ? String(p.expectedDueOn) : '',
      expectedRenewalCount: p.expectedRenewalCount != null ? String(p.expectedRenewalCount) : ''
    };
    return postFormJson('/api/loans/' + safeId + '/return', fields, options).then(function (data) {
      return {
        asOf: data.asOf || '',
        loanId: data.loanId,
        returnedOn: data.returnedOn || '',
        loan: enrichLoanRecord(data.loan || {}),
        reader: enrichReader(data.reader || {}),
        book: enrichBook(data.book || {})
      };
    });
  }

  function renewLoan(loanId, payload, options) {
    var safeId = encodeURIComponent(String(loanId));
    var p = payload || {};
    var fields = {
      expectedAsOf: p.expectedAsOf != null ? String(p.expectedAsOf) : '',
      expectedDueOn: p.expectedDueOn != null ? String(p.expectedDueOn) : '',
      expectedRenewalCount: p.expectedRenewalCount != null ? String(p.expectedRenewalCount) : ''
    };
    return postFormJson('/api/loans/' + safeId + '/renew', fields, options).then(function (data) {
      return {
        asOf: data.asOf || '',
        loanId: data.loanId,
        previousDueOn: data.previousDueOn || '',
        newDueOn: data.newDueOn || '',
        renewalCount: data.renewalCount != null ? data.renewalCount : 0,
        loan: enrichLoanRecord(data.loan || {}),
        reader: enrichReader(data.reader || {})
      };
    });
  }

  function enrichFineSummaryBlock(rawSummary, valid) {
    var sum = rawSummary || {};
    if (!valid) {
      return {
        overdueLoanCount: null,
        totalAccruedCentsStr: null,
        totalAccruedYuan: '暂无法判定',
        totalPaidCentsStr: null,
        totalPaidYuan: '暂无法判定',
        totalUnpaidCentsStr: null,
        totalUnpaidYuan: '暂无法判定'
      };
    }
    var accruedStr = normalizeCentsString(sum.totalAccruedCents);
    var paidStr = normalizeCentsString(sum.totalPaidCents);
    var unpaidStr = normalizeCentsString(sum.totalUnpaidCents);
    return {
      overdueLoanCount: sum.overdueLoanCount != null ? sum.overdueLoanCount : 0,
      totalAccruedCentsStr: accruedStr,
      totalAccruedYuan: formatCentsStringYuan(accruedStr),
      totalPaidCentsStr: paidStr,
      totalPaidYuan: formatCentsStringYuan(paidStr),
      totalUnpaidCentsStr: unpaidStr,
      totalUnpaidYuan: formatCentsStringYuan(unpaidStr)
    };
  }

  function enrichFineLoanItem(raw) {
    var item = raw || {};
    var accruedStr = normalizeCentsString(item.accruedCents);
    var paidStr = normalizeCentsString(item.paidCents);
    var unpaidStr = normalizeCentsString(item.unpaidCents);
    return {
      loanId: item.loanId,
      copyId: item.copyId,
      bookId: item.bookId || 0,
      bookTitle: item.bookTitle || '未知书籍',
      dueOn: item.dueOn || '',
      returnedOn: item.returnedOn || '',
      fineApplicable: item.fineApplicable !== false,
      overdueCurrently: Boolean(item.overdueCurrently),
      fineStatus: item.fineStatus || 'NoFine',
      overdueDays: item.overdueDays != null ? item.overdueDays : 0,
      accruedCentsStr: accruedStr,
      accruedYuan: formatCentsStringYuan(accruedStr),
      paidCentsStr: paidStr,
      paidYuan: formatCentsStringYuan(paidStr),
      unpaidCentsStr: unpaidStr,
      unpaidYuan: formatCentsStringYuan(unpaidStr)
    };
  }

  function enrichPaymentRecord(raw) {
    var p = raw || {};
    var totalStr = normalizeCentsString(p.totalCents);
    return {
      paymentId: p.paymentId,
      readerId: p.readerId,
      paidOn: p.paidOn || '',
      totalCentsStr: totalStr,
      totalYuan: formatCentsStringYuan(totalStr),
      allocations: (p.allocations || []).map(function (a) {
        var amtStr = normalizeCentsString(a.amountCents);
        return {
          loanId: a.loanId,
          amountCentsStr: amtStr,
          amountYuan: formatCentsStringYuan(amtStr)
        };
      })
    };
  }

  function getReaderFines(readerId, options) {
    var safeId = encodeURIComponent(String(readerId));
    return fetchJson('/api/readers/' + safeId + '/fines', options).then(function (data) {
      var valid = data.evaluationValid !== false && data.calculationStatus === 'Ok';
      return {
        asOf: data.asOf || '',
        evaluationValid: valid,
        calculationStatus: data.calculationStatus || 'InvalidDate',
        errorMessage: data.errorMessage || '',
        canSettle: Boolean(valid && data.canSettle),
        reader: enrichReader(data.reader || {}),
        summary: enrichFineSummaryBlock(data.summary, valid),
        items: valid ? (data.items || []).map(enrichFineLoanItem) : [],
        payments: valid ? (data.payments || []).map(enrichPaymentRecord) : []
      };
    });
  }

  function getUnpaidFinesOverview(options) {
    return fetchJson('/api/fines/unpaid', options).then(function (data) {
      var valid = data.evaluationValid !== false && data.calculationStatus === 'Ok';
      var totalStr = valid ? normalizeCentsString(data.totalUnpaidCents) : null;
      return {
        asOf: data.asOf || '',
        evaluationValid: valid,
        calculationStatus: data.calculationStatus || 'InvalidDate',
        errorMessage: data.errorMessage || '',
        unpaidReaderCount: valid ? (data.unpaidReaderCount != null ? data.unpaidReaderCount : 0) : null,
        totalUnpaidCentsStr: totalStr,
        totalUnpaidYuan: valid ? formatCentsStringYuan(totalStr) : '暂无法判定',
        items: valid ? (data.items || []).map(function (it) {
          var phoneTrim = trimSpaces(it.phone || '');
          var emailTrim = trimSpaces(it.email || '');
          var legacyTrim = trimSpaces(it.legacyContact || '');
          var hasPhone = Boolean(it.hasPhone || phoneTrim.length > 0);
          var last4 = it.phoneLast4 != null && it.phoneLast4 !== ''
            ? String(it.phoneLast4)
            : (phoneTrim.length >= 4 ? phoneTrim.slice(-4) : phoneTrim);
          var unpaidStr = normalizeCentsString(it.unpaidCents);
          return {
            readerId: it.readerId,
            readerName: it.readerName || '',
            hasPhone: hasPhone,
            phone: phoneTrim,
            phoneLast4: last4,
            phoneShortText: hasPhone ? ('尾号 ' + last4) : '手机号待补齐',
            phoneText: hasPhone ? phoneTrim : '手机号待补齐',
            hasEmail: Boolean(it.hasEmail || emailTrim.length > 0),
            email: emailTrim,
            emailText: emailTrim || '未填写',
            hasLegacy: Boolean(it.hasLegacy || legacyTrim.length > 0),
            legacyContact: legacyTrim,
            overdueCount: it.overdueCount != null ? it.overdueCount : 0,
            unpaidCentsStr: unpaidStr,
            unpaidYuan: formatCentsStringYuan(unpaidStr)
          };
        }) : []
      };
    });
  }

  function settleReaderFines(readerId, payload, options) {
    var safeId = encodeURIComponent(String(readerId));
    var p = payload || {};
    var expectedStr = normalizeCentsString(p.expectedTotalUnpaidCents);
    var fields = {
      expectedAsOf: p.expectedAsOf != null ? String(p.expectedAsOf) : '',
      expectedTotalUnpaidCents: expectedStr != null
        ? expectedStr
        : (p.expectedTotalUnpaidCents != null ? String(p.expectedTotalUnpaidCents) : '')
    };
    return postFormJson('/api/readers/' + safeId + '/payments', fields, options).then(function (data) {
      var rawSummary = data.fineSummary || {};
      var validAfter = rawSummary.evaluationValid !== false && rawSummary.calculationStatus === 'Ok';
      var totalStr = normalizeCentsString(data.totalCents);
      return {
        asOf: data.asOf || '',
        paymentId: data.paymentId,
        paidOn: data.paidOn || '',
        totalCentsStr: totalStr,
        totalYuan: formatCentsStringYuan(totalStr),
        payment: enrichPaymentRecord(data.payment || {}),
        fineSummary: enrichFineSummaryBlock(rawSummary, validAfter),
        fineSummaryValid: validAfter,
        fineCalculationStatus: rawSummary.calculationStatus || 'InvalidDate',
        reader: enrichReader(data.reader || {})
      };
    });
  }

  function enrichOverdueContact(raw) {
    var c = (raw && raw.contact) ? raw.contact : {};
    var phoneTrim = trimSpaces(c.phone || '');
    var emailTrim = trimSpaces(c.email || '');
    var legacyTrim = trimSpaces(c.legacyContact || '');
    var hasPhone = Boolean(c.hasPhone || phoneTrim.length > 0);
    var hasEmail = Boolean(c.hasEmail || emailTrim.length > 0);
    var hasLegacy = Boolean(c.hasLegacy || legacyTrim.length > 0);
    var last4 = c.phoneLast4 != null && c.phoneLast4 !== ''
      ? String(c.phoneLast4)
      : (phoneTrim.length >= 4 ? phoneTrim.slice(-4) : phoneTrim);
    return {
      readerId: raw.readerId,
      readerName: raw.readerName || '',
      overdueCount: raw.overdueCount != null ? raw.overdueCount : 0,
      earliestDueOn: raw.earliestDueOn || '',
      contact: {
        hasPhone: hasPhone,
        phone: phoneTrim,
        phoneLast4: last4,
        phoneShortText: hasPhone ? ('尾号 ' + last4) : '手机号待补齐',
        phoneText: hasPhone ? phoneTrim : '手机号待补齐',
        hasEmail: hasEmail,
        email: emailTrim,
        emailText: emailTrim || '未填写',
        hasLegacy: hasLegacy,
        legacyContact: legacyTrim,
        legacyText: hasLegacy ? (legacyTrim + '（旧联系资料，待核实）') : ''
      }
    };
  }

  function enrichStatisticsSnapshot(data) {
    var d = data || {};
    var ov = d.activeOverview || {};
    var ovValid = ov.evaluationValid !== false && ov.status === 'Ok';
    var ovSummary = ov.summary || {};

    var rk = d.ranking || {};
    var rkValid = rk.evaluationValid !== false && rk.status === 'Ok';

    return {
      asOf: d.asOf || '',
      activeOverview: {
        evaluationValid: ovValid,
        status: ov.status || 'InvalidDate',
        errorMessage: ov.errorMessage || '',
        asOf: ov.asOf || d.asOf || '',
        overdueOnly: Boolean(ov.overdueOnly),
        summary: {
          activeLoanCount: ovValid && ovSummary.activeLoanCount != null ? ovSummary.activeLoanCount : null,
          activeReaderCount: ovValid && ovSummary.activeReaderCount != null ? ovSummary.activeReaderCount : null,
          overdueLoanCount: ovValid && ovSummary.overdueLoanCount != null ? ovSummary.overdueLoanCount : null,
          overdueReaderCount: ovValid && ovSummary.overdueReaderCount != null ? ovSummary.overdueReaderCount : null
        },
        matchedCount: ovValid && ov.matchedCount != null ? ov.matchedCount : null,
        items: ovValid ? (ov.items || []).map(function (it) {
          return {
            loanId: it.loanId,
            readerId: it.readerId,
            readerName: it.readerName || '',
            copyId: it.copyId,
            bookId: it.bookId,
            bookTitle: it.bookTitle || '未知书籍',
            borrowedOn: it.borrowedOn || '',
            dueOn: it.dueOn || '',
            overdue: Boolean(it.overdue),
            daysDelta: it.daysDelta != null ? it.daysDelta : 0
          };
        }) : [],
        overdueContacts: ovValid ? (ov.overdueContacts || []).map(enrichOverdueContact) : []
      },
      ranking: {
        evaluationValid: rkValid,
        status: rk.status || 'InvalidDate',
        errorMessage: rk.errorMessage || '',
        asOf: rk.asOf || d.asOf || '',
        scope: rk.scope === 'last30Days' ? 'last30Days' : 'allTime',
        scopeLabel: rk.scope === 'last30Days' ? '最近 30 天借阅排行榜' : '全库累计借阅排行榜',
        rangeStart: rkValid ? (rk.rangeStart || null) : null,
        rangeEnd: rkValid ? (rk.rangeEnd || null) : null,
        matchedBookCount: rkValid && rk.matchedBookCount != null ? rk.matchedBookCount : null,
        totalBorrowCount: rkValid && rk.totalBorrowCount != null ? rk.totalBorrowCount : null,
        items: rkValid ? (rk.items || []).map(function (item, idx) {
          var avRaw = item.availability || { total: 0, borrowed: 0, available: 0, withdrawn: 0 };
          var av = {
            total: avRaw.total || 0,
            borrowed: avRaw.borrowed || 0,
            available: avRaw.available != null ? avRaw.available : 0,
            withdrawn: avRaw.withdrawn || 0
          };
          var stateKey = 'NoCopies';
          if (av.total > 0) {
            if (av.available > 0) stateKey = 'Available';
            else if (av.withdrawn >= av.total && av.borrowed === 0) stateKey = 'AllWithdrawn';
            else if (av.withdrawn > 0) stateKey = 'BorrowedAndWithdrawn';
            else stateKey = 'AllBorrowed';
          }
          return {
            rank: item.rank != null ? item.rank : (idx + 1),
            bookId: item.bookId,
            title: item.title || '未命名书籍',
            author: item.author || '',
            borrowCount: item.borrowCount != null ? item.borrowCount : 0,
            availability: av,
            stockState: stateKey,
            stockBadge: buildStockBadge({ stockState: stateKey, availability: av })
          };
        }) : []
      }
    };
  }

  function getStatistics(params, options) {
    var p = params || {};
    var qs = new global.URLSearchParams();
    qs.set('scope', p.scope === 'last30Days' ? 'last30Days' : 'allTime');
    qs.set('overdueOnly', p.overdueOnly ? '1' : '0');
    return fetchJson('/api/statistics?' + qs.toString(), options).then(enrichStatisticsSnapshot);
  }

  function enrichHistoryLoanItem(raw) {
    var item = raw || {};
    var f = item.fine || {};
    var fineValid = f.fineValid !== false;
    var accruedStr = fineValid ? normalizeCentsString(f.accruedCents) : null;
    var paidStr = fineValid ? normalizeCentsString(f.paidCents) : null;
    var unpaidStr = fineValid ? normalizeCentsString(f.unpaidCents) : null;
    return {
      loanId: item.loanId,
      readerId: item.readerId,
      readerName: item.readerName || '',
      readerEnabled: item.readerEnabled !== false,
      copyId: item.copyId,
      copyWithdrawn: Boolean(item.copyWithdrawn),
      bookId: item.bookId,
      bookTitle: item.bookTitle || '未知书籍',
      bookAuthor: item.bookAuthor || '',
      bookIsbn: item.bookIsbn || '',
      copyLocation: trimSpaces(item.copyLocation || ''),
      copyLocationText: trimSpaces(item.copyLocation || '') || '存放位置未登记',
      borrowedOn: item.borrowedOn || '',
      dueOn: item.dueOn || '',
      returnedOn: item.returnedOn || '',
      displayState: item.displayState || 'InvalidDate',
      daysDelta: item.daysDelta != null ? item.daysDelta : null,
      renewalCount: item.renewalCount != null ? item.renewalCount : 0,
      maxRenewals: item.maxRenewals != null ? item.maxRenewals : 2,
      renewals: (item.renewals || []).map(function (ren) {
        return {
          renewedOn: ren.renewedOn || '',
          previousDueOn: ren.previousDueOn || '',
          newDueOn: ren.newDueOn || ''
        };
      }),
      fine: {
        fineValid: fineValid,
        fineApplicable: Boolean(fineValid && f.fineApplicable),
        overdueDays: fineValid && f.overdueDays != null ? f.overdueDays : null,
        accruedCentsStr: accruedStr,
        accruedYuan: accruedStr != null ? formatCentsStringYuan(accruedStr) : '暂无法判定',
        paidCentsStr: paidStr,
        paidYuan: paidStr != null ? formatCentsStringYuan(paidStr) : '暂无法判定',
        unpaidCentsStr: unpaidStr,
        unpaidYuan: unpaidStr != null ? formatCentsStringYuan(unpaidStr) : '暂无法判定',
        errorMessage: f.errorMessage || ''
      },
      paymentAllocations: (item.paymentAllocations || []).map(function (a) {
        var amt = normalizeCentsString(a.amountCents);
        var ptot = normalizeCentsString(a.paymentTotalCents);
        return {
          paymentId: a.paymentId,
          paidOn: a.paidOn || '',
          amountCentsStr: amt,
          amountYuan: formatCentsStringYuan(amt),
          paymentTotalCentsStr: ptot,
          paymentTotalYuan: formatCentsStringYuan(ptot)
        };
      })
    };
  }

  function getReaderHistory(readerId, options) {
    var safeId = encodeURIComponent(String(readerId));
    return fetchJson('/api/history/readers/' + safeId, options).then(function (data) {
      return {
        asOf: data.asOf || '',
        sortRule: data.sortRule || 'loanIdDesc',
        reader: enrichReader(data.reader || {}),
        summary: data.summary || { totalLoans: 0, activeLoans: 0, overdueLoans: 0, returnedLoans: 0, totalPayments: 0 },
        items: (data.items || []).map(enrichHistoryLoanItem),
        payments: (data.payments || []).map(enrichPaymentRecord)
      };
    });
  }

  function getBookHistory(bookId, options) {
    var safeId = encodeURIComponent(String(bookId));
    return fetchJson('/api/history/books/' + safeId, options).then(function (data) {
      var asOf = data.asOf || '';
      return {
        asOf: asOf,
        sortRule: data.sortRule || 'loanIdDesc',
        book: enrichBook(data.book || {}),
        copies: (data.copies || []).map(function (c) { return enrichCopy(c, asOf); }),
        summary: data.summary || { totalLoans: 0, activeLoans: 0, overdueLoans: 0, returnedLoans: 0 },
        items: (data.items || []).map(enrichHistoryLoanItem)
      };
    });
  }

  function getCopyHistory(copyId, options) {
    var safeId = encodeURIComponent(String(copyId));
    return fetchJson('/api/history/copies/' + safeId, options).then(function (data) {
      var asOf = data.asOf || '';
      return {
        asOf: asOf,
        sortRule: data.sortRule || 'loanIdDesc',
        book: enrichBook(data.book || {}),
        copy: enrichCopy(data.copy || {}, asOf),
        summary: data.summary || { totalLoans: 0, activeLoans: 0, overdueLoans: 0, returnedLoans: 0 },
        items: (data.items || []).map(enrichHistoryLoanItem)
      };
    });
  }

  function createCategory(payload, options) {
    var p = payload || {};
    return postFormJson('/api/categories', {
      name: p.name != null ? String(p.name) : ''
    }, options);
  }

  function renameCategory(categoryId, payload, options) {
    var p = payload || {};
    return postFormJson('/api/categories/' + encodeURIComponent(String(categoryId)) + '/rename', {
      name: p.name != null ? String(p.name) : '',
      expectedName: p.expectedName != null ? String(p.expectedName) : ''
    }, options);
  }

  function getCategoryDeleteImpact(categoryId, options) {
    return fetchJson('/api/categories/' + encodeURIComponent(String(categoryId)) + '/delete-impact', options);
  }

  function deleteCategory(categoryId, payload, options) {
    var p = payload || {};
    return postFormJson('/api/categories/' + encodeURIComponent(String(categoryId)) + '/delete', {
      targetCategoryId: p.targetCategoryId != null ? String(p.targetCategoryId) : '0',
      expectedBookCount: p.expectedBookCount != null ? String(p.expectedBookCount) : '0',
      expectedCopyCount: p.expectedCopyCount != null ? String(p.expectedCopyCount) : '0'
    }, options);
  }

  function updateBook(bookId, payload, options) {
    var p = payload || {};
    return postFormJson('/api/books/' + encodeURIComponent(String(bookId)) + '/update', {
      title: p.title != null ? String(p.title) : '',
      author: p.author != null ? String(p.author) : '',
      isbn: p.isbn != null ? String(p.isbn) : '',
      categoryId: p.categoryId != null ? String(p.categoryId) : '1',
      expectedTitle: p.expectedTitle != null ? String(p.expectedTitle) : '',
      expectedAuthor: p.expectedAuthor != null ? String(p.expectedAuthor) : '',
      expectedIsbn: p.expectedIsbn != null ? String(p.expectedIsbn) : '',
      expectedCategoryId: p.expectedCategoryId != null ? String(p.expectedCategoryId) : '1'
    }, options).then(function (data) {
      return {
        changed: Boolean(data.changed),
        book: enrichBook(data.book || {})
      };
    });
  }

  function updateCopy(copyId, payload, options) {
    var p = payload || {};
    return postFormJson('/api/copies/' + encodeURIComponent(String(copyId)) + '/update', {
      receivedOn: p.receivedOn != null ? String(p.receivedOn) : '',
      location: p.location != null ? String(p.location) : '',
      expectedReceivedOn: p.expectedReceivedOn != null ? String(p.expectedReceivedOn) : '',
      expectedLocation: p.expectedLocation != null ? String(p.expectedLocation) : ''
    }, options).then(function (data) {
      return {
        changed: Boolean(data.changed),
        book: enrichBook(data.book || {}),
        copy: enrichCopy(data.copy || {}, '')
      };
    });
  }

  function setCopyWithdrawn(copyId, payload, options) {
    var p = payload || {};
    return postFormJson('/api/copies/' + encodeURIComponent(String(copyId)) + '/status', {
      withdrawn: p.withdrawn ? '1' : '0',
      expectedWithdrawn: p.expectedWithdrawn ? '1' : '0'
    }, options).then(function (data) {
      return {
        changed: Boolean(data.changed),
        book: enrichBook(data.book || {}),
        copy: enrichCopy(data.copy || {}, '')
      };
    });
  }

  function renameReader(readerId, payload, options) {
    var p = payload || {};
    return postFormJson('/api/readers/' + encodeURIComponent(String(readerId)) + '/rename', {
      name: p.name != null ? String(p.name) : '',
      expectedName: p.expectedName != null ? String(p.expectedName) : ''
    }, options).then(function (data) {
      return {
        asOf: data.asOf || '',
        changed: Boolean(data.changed),
        reader: enrichReader(data.reader || {})
      };
    });
  }

  function setReaderEnabled(readerId, payload, options) {
    var p = payload || {};
    return postFormJson('/api/readers/' + encodeURIComponent(String(readerId)) + '/status', {
      enabled: p.enabled ? '1' : '0',
      expectedEnabled: p.expectedEnabled ? '1' : '0'
    }, options).then(function (data) {
      return {
        asOf: data.asOf || '',
        changed: Boolean(data.changed),
        reader: enrichReader(data.reader || {})
      };
    });
  }

  function listBackups(options) {
    return fetchJson('/api/backups', options).then(function (data) {
      if (data && data.dataPath) {
        contextState.dataPath = String(data.dataPath);
      }
      return data;
    });
  }

  function createBackup(options) {
    return postFormJson('/api/backups', {}, options);
  }

  function previewRestore(backupId, options) {
    return fetchJson('/api/backups/' + encodeURIComponent(String(backupId)) + '/preview', options);
  }

  function restoreBackup(backupId, payload, options) {
    var p = payload || {};
    return postFormJson('/api/backups/' + encodeURIComponent(String(backupId)) + '/restore', {
      expectedAsOf: p.expectedAsOf != null ? String(p.expectedAsOf) : '',
      expectedBackupSha256: p.expectedBackupSha256 != null ? String(p.expectedBackupSha256) : '',
      expectedCurrentState: p.expectedCurrentState != null ? String(p.expectedCurrentState) : '',
      expectedCurrentSha256: p.expectedCurrentSha256 != null ? String(p.expectedCurrentSha256) : ''
    }, options).then(function (data) {
      if (data && typeof data.generation === 'string' && data.generation) {
        resetContextGeneration(data.generation);
      }
      return data;
    });
  }

  global.LibraryHttpDataAccess = {
    getContextGeneration: getContextGeneration,
    getContextDataPath: getContextDataPath,
    isGenerationStale: isGenerationStale,
    resetContextGeneration: resetContextGeneration,
    setStaleGenerationListener: setStaleGenerationListener,
    getHealth: getHealth,
    listCategories: listCategories,
    listBooks: listBooks,
    listCovers: listCovers,
    setBookCover: setBookCover,
    getBookDetail: getBookDetail,
    searchBooksForPicker: searchBooksForPicker,
    createBook: createBook,
    createBookCopy: createBookCopy,
    updateBook: updateBook,
    updateCopy: updateCopy,
    setCopyWithdrawn: setCopyWithdrawn,
    createCategory: createCategory,
    renameCategory: renameCategory,
    getCategoryDeleteImpact: getCategoryDeleteImpact,
    deleteCategory: deleteCategory,
    listReaders: listReaders,
    getReaderDetail: getReaderDetail,
    createReader: createReader,
    updateReaderContact: updateReaderContact,
    renameReader: renameReader,
    setReaderEnabled: setReaderEnabled,
    listLoansByReader: listLoansByReader,
    findActiveLoanByCopy: findActiveLoanByCopy,
    getLoanDetail: getLoanDetail,
    previewBorrow: previewBorrow,
    borrowLoan: borrowLoan,
    returnLoan: returnLoan,
    renewLoan: renewLoan,
    getReaderFines: getReaderFines,
    getUnpaidFinesOverview: getUnpaidFinesOverview,
    settleReaderFines: settleReaderFines,
    getStatistics: getStatistics,
    getReaderHistory: getReaderHistory,
    getBookHistory: getBookHistory,
    getCopyHistory: getCopyHistory,
    listBackups: listBackups,
    createBackup: createBackup,
    previewRestore: previewRestore,
    restoreBackup: restoreBackup,
    normalizeCentsString: normalizeCentsString,
    compareCentsStrings: compareCentsStrings,
    isPositiveCentsString: isPositiveCentsString,
    formatCentsStringYuan: formatCentsStringYuan,
    formatYuan: formatYuan
  };
})(window);
