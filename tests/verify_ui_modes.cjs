'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO_ROOT = path.resolve(__dirname, '..');
const UI_DIR = path.join(REPO_ROOT, 'ui-prototype');

function loadScriptIntoSandbox(sandbox, filename) {
  const filePath = path.join(UI_DIR, filename);
  const code = fs.readFileSync(filePath, 'utf8');
  vm.runInContext(code, sandbox, { filename });
}

function createFakeElement(id) {
  const listeners = {};
  const attrs = {};
  const classes = new Set();
  return {
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    hidden: false,
    disabled: false,
    style: {},
    classList: {
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
      },
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); }
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k] !== undefined ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    contains() { return false; },
    focus() {},
    _listeners: listeners
  };
}

function runAppHarness({
  protocol,
  search,
  hostname = "",
  authenticated = true,
  sharedStorage = null,
  includeLoginModule = true,
  includeDemoData = true,
  includeHttpAdapter = true,
  includeReadersModule = true,
  includeCirculationModule = true,
  includeFeesModule = true,
  includeStatisticsModule = true,
  includeManagementModule = true,
  includeHistoryModule = true,
  includeBackupModule = true,
  disableAbortController = false,
  fetchImpl = null,
  writeTimeoutMs
}) {
  const elements = {};
  const navBtnBooks = createFakeElement('');
  navBtnBooks.setAttribute('data-page', 'books');
  const navBtnCirc = createFakeElement('');
  navBtnCirc.setAttribute('data-page', 'circulation');
  const navBtnReaders = createFakeElement('');
  navBtnReaders.setAttribute('data-page', 'readers');
  const navBtnFees = createFakeElement('');
  navBtnFees.setAttribute('data-page', 'fees');
  const navBtnStats = createFakeElement('');
  navBtnStats.setAttribute('data-page', 'statistics');
  const navBtnHistory = createFakeElement('');
  navBtnHistory.setAttribute('data-page', 'history');
  const navBtnBackup = createFakeElement('');
  navBtnBackup.setAttribute('data-page', 'backup');

  const navEl = createFakeElement('main-nav');
  navEl.querySelectorAll = () => [navBtnBooks, navBtnReaders, navBtnCirc, navBtnFees, navBtnStats, navBtnHistory, navBtnBackup];

  const getEl = (id) => {
    if (id === 'main-nav') return navEl;
    if (!elements[id]) elements[id] = createFakeElement(id);
    return elements[id];
  };
  getEl('modal-backdrop').hidden = true;
  getEl('write-modal-backdrop').hidden = true;
  getEl('demo-modal-backdrop').hidden = true;

  const docListeners = {};
  const documentStub = {
    title: '',
    activeElement: null,
    getElementById: getEl,
    addEventListener(type, fn) {
      if (!docListeners[type]) docListeners[type] = [];
      docListeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!docListeners[type]) return;
      docListeners[type] = docListeners[type].filter((item) => item !== fn);
    }
  };

  const sandbox = vm.createContext({
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    AbortController: (!disableAbortController && typeof AbortController === 'function') ? AbortController : undefined,
    document: documentStub,
    location: {
      protocol,
      search,
      hostname,
      reloadCalled: false,
      reload() { this.reloadCalled = true; }
    },
    setTimeout,
    clearTimeout
  });
  sandbox.window = sandbox;
  const memoryStorage = () => { const map = new Map(); return { getItem: k => map.get(k) || null, setItem: (k,v) => map.set(k,String(v)), removeItem: k => map.delete(k) }; };
  sandbox.sessionStorage = memoryStorage();
  sandbox.localStorage = sharedStorage || memoryStorage();
  if (includeLoginModule) loadScriptIntoSandbox(sandbox, 'login-view.js');
  loadScriptIntoSandbox(sandbox, 'book-covers.js');
  if (authenticated && includeLoginModule) {
    const mode = sandbox.LibraryLoginView.resolveMode(sandbox.location);
    sandbox.sessionStorage.setItem('library_experience_session_v1_' + mode, JSON.stringify({ account: 'admin', mode }));
  }
  if (writeTimeoutMs !== undefined) {
    sandbox.__LIBRARY_WRITE_TIMEOUT_MS__ = writeTimeoutMs;
  }

  if (fetchImpl) {
    sandbox.fetch = fetchImpl;
  }

  if (includeDemoData) {
    loadScriptIntoSandbox(sandbox, 'mock-data.js');
    loadScriptIntoSandbox(sandbox, 'data-access.js');
    loadScriptIntoSandbox(sandbox, 'reader-picker.js');
  }
  if (includeHttpAdapter) {
    loadScriptIntoSandbox(sandbox, 'http-data-access.js');
  }
  if (includeReadersModule) {
    loadScriptIntoSandbox(sandbox, 'readers-view.js');
  }
  if (includeCirculationModule) {
    loadScriptIntoSandbox(sandbox, 'circulation-view.js');
  }
  if (includeFeesModule) {
    loadScriptIntoSandbox(sandbox, 'fees-view.js');
  }
  if (includeStatisticsModule) {
    loadScriptIntoSandbox(sandbox, 'statistics-view.js');
  }
  if (includeManagementModule) {
    loadScriptIntoSandbox(sandbox, 'management-view.js');
  }
  if (includeHistoryModule) {
    loadScriptIntoSandbox(sandbox, 'history-view.js');
  }
  if (includeBackupModule) {
    loadScriptIntoSandbox(sandbox, 'backup-view.js');
  }

  if (includeDemoData) loadScriptIntoSandbox(sandbox, 'demo-sandbox.js');

  // 不应抛出未捕获异常（即便依赖缺失也应由页面显式渲染初始化失败）
  loadScriptIntoSandbox(sandbox, 'app.js');

  function clickNav(pageId) {
    const btn = createFakeElement('');
    btn.setAttribute('data-page', pageId);
    const ev = {
      target: {
        closest(sel) {
          return sel === '[data-page]' ? btn : null;
        }
      }
    };
    (navEl._listeners.click || []).forEach((fn) => fn(ev));
  }

  function clickTarget(id, attrs = {}) {
    const el = createFakeElement(id);
    Object.keys(attrs).forEach((k) => el.setAttribute(k, attrs[k]));
    el.closest = (sel) => {
      const m = sel && sel.match(/^\[([^=\]]+)\]$/);
      if (m && el.getAttribute(m[1]) !== null) return el;
      return null;
    };
    (docListeners.click || []).forEach((fn) => fn({ target: el }));
  }

  function submitForm(id) {
    const el = getEl(id);
    let prevented = false;
    (docListeners.submit || []).forEach((fn) => fn({ target: el, preventDefault() { prevented = true; } }));
    return prevented;
  }

  return {
    sandbox,
    elements,
    document: documentStub,
    getElement: getEl,
    clickNav,
    clickTarget,
    submitForm
  };
}

async function flushMicrotasks() {
  await new Promise((r) => setTimeout(r, 30));
}

async function testModeAndInitBoundaries() {
  // 1. HTTP 默认真实模式（有 HTTP 适配器、甚至无演示数据接口时也能正常工作，且不加载演示流）
  const realOk = runAppHarness({
    protocol: 'http:',
    search: '',
    includeDemoData: false,
    includeHttpAdapter: true,
    fetchImpl: async (url) => {
      if (url === '/api/health') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, app: 'library-borrowing-manager', phase: 'phase12c', mode: 'local-readonly', localDate: '2026-11-27' })
        };
      }
      if (url === '/api/categories') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 }, categories: [] })
        };
      }
      if (url.startsWith('/api/books')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            scopeCategoryId: 0,
            scopeName: '全部',
            keyword: '',
            scopeSummary: { bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 },
            matchedCount: 1,
            items: [{ id: 88, categoryId: 1, categoryLabel: '', title: 'RealBookOnly', author: 'A', isbn: '1', availability: { total: 1, borrowed: 0, available: 1 }, stockState: 'Available' }]
          })
        };
      }
      throw new Error('Unexpected fetch URL ' + url);
    }
  });
  await flushMicrotasks();
  assert.strictEqual(realOk.elements['proto-banner'].textContent, '本机真实数据 · 图书/读者/借还/费用/统计与管理完善可用');
  assert(realOk.elements['demo-date-pill'].textContent.includes('2026-11-27'));
  assert(realOk.elements['content-pane'].innerHTML.includes('RealBookOnly'));

  // 2. HTTP 默认真实模式，但 HTTP 适配器缺失：必须留在真实模式并报错，绝不进入 mock 流程或开放演示 UI
  const realMissingAdapter = runAppHarness({
    protocol: 'http:',
    search: '',
    includeDemoData: true,
    includeHttpAdapter: false
  });
  await flushMicrotasks();
  assert.strictEqual(realMissingAdapter.elements['proto-banner'].textContent, '本机真实数据 · 初始化失败');
  assert(realMissingAdapter.elements['proto-banner'].classList.contains('is-offline'));
  assert(!realMissingAdapter.elements['demo-date-pill'].textContent.includes('2026-11-26'));
  assert(realMissingAdapter.elements['content-pane'].innerHTML.includes('HttpAdapterMissing'));
  assert(realMissingAdapter.elements['content-pane'].innerHTML.includes('reload-page-btn'));
  assert(!realMissingAdapter.elements['content-pane'].innerHTML.includes('深入理解计算机系统'), 'Must NOT render mock books');

  // 切换到“借还办理”“费用”“统计”均显示真实初始化失败，绝不开放演示 UI
  realMissingAdapter.clickNav('circulation');
  assert(realMissingAdapter.elements['content-pane'].innerHTML.includes('HttpAdapterMissing'));
  assert(!realMissingAdapter.elements['content-pane'].innerHTML.includes('open-borrow-preview-btn'));
  realMissingAdapter.clickNav('fees');
  assert(realMissingAdapter.elements['content-pane'].innerHTML.includes('HttpAdapterMissing'));
  realMissingAdapter.clickNav('statistics');
  assert(realMissingAdapter.elements['content-pane'].innerHTML.includes('HttpAdapterMissing'));
  assert(!realMissingAdapter.elements['content-pane'].innerHTML.includes('toggle-empty-stats-btn'));

  // 模块缺失保护：缺少 statistics-view.js 时显示 StatisticsViewMissing，不回退演示统计
  const realMissingStatsView = runAppHarness({
    protocol: 'http:',
    search: '',
    includeDemoData: true,
    includeHttpAdapter: true,
    includeStatisticsModule: false,
    fetchImpl: async (url) => {
      if (url === '/api/health') return makeOkJsonResponse({ ok: true, phase: 'phase12h', mode: 'local-workbench', localDate: '2026-11-27' });
      if (url === '/api/categories') return makeOkJsonResponse({ ok: true, catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, categories: [] });
      if (url.startsWith('/api/books?')) return makeOkJsonResponse({ ok: true, scopeCategoryId: 0, scopeName: '全部', keyword: '', scopeSummary: { bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, matchedCount: 0, items: [] });
      throw new Error('Unexpected fetch in realMissingStatsView: ' + url);
    }
  });
  await flushMicrotasks();
  realMissingStatsView.clickNav('statistics');
  assert(realMissingStatsView.elements['content-pane'].innerHTML.includes('StatisticsViewMissing'));
  assert(!realMissingStatsView.elements['content-pane'].innerHTML.includes('toggle-empty-stats-btn'));

  // 3. 显式 ?mode=real（哪怕在 file:// 下）缺少 HTTP 适配器：同样留在真实模式并报初始化失败，绝不回 demo
  const explicitRealMissing = runAppHarness({
    protocol: 'file:',
    search: '?mode=real',
    includeDemoData: true,
    includeHttpAdapter: false
  });
  await flushMicrotasks();
  assert.strictEqual(explicitRealMissing.elements['proto-banner'].textContent, '本机真实数据 · 初始化失败');
  assert(explicitRealMissing.elements['content-pane'].innerHTML.includes('HttpAdapterMissing'));
  explicitRealMissing.clickNav('readers');
  assert(explicitRealMissing.elements['content-pane'].innerHTML.includes('HttpAdapterMissing'));
  assert(!explicitRealMissing.elements['content-pane'].innerHTML.includes('林清音'));
  explicitRealMissing.clickNav('circulation');
  assert(explicitRealMissing.elements['content-pane'].innerHTML.includes('HttpAdapterMissing'));
  explicitRealMissing.clickNav('fees');
  assert(explicitRealMissing.elements['content-pane'].innerHTML.includes('HttpAdapterMissing'));
  explicitRealMissing.clickNav('statistics');
  assert(explicitRealMissing.elements['content-pane'].innerHTML.includes('HttpAdapterMissing'));

  // 4. 显式 ?mode=demo 且没有 HTTP 适配器：正常进入演示模式，不请求任何真实后端
  let demoFetchCount = 0;
  const explicitDemoNoHttp = runAppHarness({
    protocol: 'http:',
    search: '?mode=demo',
    includeDemoData: true,
    includeHttpAdapter: false,
    fetchImpl: () => {
      demoFetchCount += 1;
      throw new Error('Demo mode must never fetch');
    }
  });
  await flushMicrotasks();
  assert.strictEqual(demoFetchCount, 0);
  assert.strictEqual(explicitDemoNoHttp.elements['proto-banner'].textContent, '界面原型 · 演示数据');
  assert.strictEqual(explicitDemoNoHttp.elements['demo-date-pill'].textContent, '统计基准日：2026-11-26');
  assert(explicitDemoNoHttp.elements['content-pane'].innerHTML.includes('data-select-book="1"'));

  // 5. file:// 默认演示入口（无 ?mode）：正常进入演示模式
  const fileDefault = runAppHarness({
    protocol: 'file:',
    search: '',
    includeDemoData: true,
    includeHttpAdapter: true
  });
  await flushMicrotasks();
  assert.strictEqual(fileDefault.elements['proto-banner'].textContent, '界面原型 · 演示数据');
  assert.strictEqual(fileDefault.elements['demo-date-pill'].textContent, '统计基准日：2026-11-26');

  // 6. 真实模式 API 网络断连：留在真实模式并报服务未连接，绝不回退到 demo
  const realNetworkDown = runAppHarness({
    protocol: 'http:',
    search: '',
    includeDemoData: true,
    includeHttpAdapter: true,
    fetchImpl: async () => {
      throw new TypeError('Connection refused');
    }
  });
  await flushMicrotasks();
  assert.strictEqual(realNetworkDown.elements['proto-banner'].textContent, '本机真实数据 · 服务未连接');
  assert(realNetworkDown.elements['content-pane'].innerHTML.includes('NetworkError'));
  assert(!realNetworkDown.elements['demo-date-pill'].textContent.includes('2026-11-26'));
  assert(!realNetworkDown.elements['content-pane'].innerHTML.includes('data-select-book="1"'));
}

async function testHttpAdapterUnit() {
  const fetchCalls = [];
  let nextFetchImpl = null;
  let activeTimers = 0;

  const sandbox = vm.createContext({
    URLSearchParams,
    encodeURIComponent,
    AbortController: typeof AbortController === 'function' ? AbortController : undefined,
    setTimeout(fn, ms) {
      activeTimers += 1;
      return setTimeout(() => {
        activeTimers = Math.max(0, activeTimers - 1);
        fn();
      }, ms);
    },
    clearTimeout(handle) {
      if (handle) activeTimers = Math.max(0, activeTimers - 1);
      return clearTimeout(handle);
    },
    fetch: (url, opts) => {
      fetchCalls.push({ url, opts });
      return nextFetchImpl(url, opts);
    }
  });
  sandbox.window = sandbox;
  loadScriptIntoSandbox(sandbox, 'http-data-access.js');

  const httpApi = sandbox.LibraryHttpDataAccess;
  assert(httpApi, 'LibraryHttpDataAccess should register on window');
  assert.strictEqual(sandbox.LibraryHttpDataAccessConfig.writeTimeoutMs, 30000);

  nextFetchImpl = async () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        ok: true,
        catalog: {
          scopeCategoryId: 0,
          scopeName: '全部',
          bookCount: 2,
          copyCount: 3,
          borrowedCount: 1,
          availableCount: 2
        },
        categories: [
          { id: 2, name: '文学', bookCount: 1, copyCount: 2, borrowedCount: 1, availableCount: 1 }
        ]
      })
  });
  const cats = await httpApi.listCategories();
  assert.strictEqual(cats.catalog.id, 0);
  assert.strictEqual(cats.catalog.bookCount, 2);
  assert.strictEqual(cats.categories.length, 1);
  assert.strictEqual(fetchCalls[0].opts.cache, 'no-store');

  nextFetchImpl = async (url) => {
    assert(url.includes('scopeCategoryId=2'));
    assert(url.includes('keyword=1984'));
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          ok: true,
          scopeCategoryId: 2,
          scopeName: '文学',
          keyword: '1984',
          scopeSummary: { bookCount: 1, copyCount: 0, borrowedCount: 0, availableCount: 0 },
          matchedCount: 1,
          items: [
            {
              id: 10,
              categoryId: 2,
              categoryLabel: '文学',
              title: '1984',
              author: 'George Orwell',
              isbn: '978-0-452-28423-4',
              availability: { total: 0, borrowed: 0, available: 0 },
              stockState: 'NoCopies'
            }
          ]
        })
    };
  };
  const books = await httpApi.listBooks({ categoryId: 2, keyword: '1984' });
  assert.strictEqual(books.items.length, 1);
  assert.strictEqual(books.items[0].stockBadge.text, '本馆暂未收藏');

  nextFetchImpl = async () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        ok: true,
        book: {
          id: 10,
          categoryId: 2,
          categoryLabel: '文学',
          title: '1984',
          author: 'George Orwell',
          isbn: '978-0-452-28423-4',
          availability: { total: 2, borrowed: 1, available: 1 },
          stockState: 'Available'
        },
        copies: [
          {
            id: 101,
            bookId: 10,
            receivedOn: '',
            location: '',
            onLoan: true,
            activeLoanId: 501,
            borrowerId: 7,
            borrowerName: '李四',
            dueOn: '2026-10-15'
          }
        ]
      })
  });
  const detail = await httpApi.getBookDetail(10, '2026-11-26');
  assert.strictEqual(detail.copies[0].receivedOnText, '入库日期未登记');
  assert.strictEqual(detail.copies[0].locationText, '存放位置未登记');
  assert.strictEqual(detail.copies[0].isOverdue, true);

  nextFetchImpl = async () => ({
    ok: false,
    status: 503,
    text: async () =>
      JSON.stringify({
        ok: false,
        error: { code: 'InvalidDataFile', message: '坏数据文件' }
      })
  });
  await assert.rejects(
    () => httpApi.listBooks({ categoryId: 0, keyword: '' }),
    (err) => err.code === 'InvalidDataFile' && err.httpStatus === 503 && err.isNetworkError === false
  );

  nextFetchImpl = async () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(
    () => httpApi.getHealth(),
    (err) => err.code === 'NetworkError' && err.isNetworkError === true
  );

  // Write helpers: POST /api/books, POST /api/books/{id}/copies, searchBooksForPicker union, and ambiguous network failure
  nextFetchImpl = async (url, opts) => {
    assert.strictEqual(url, '/api/books');
    assert.strictEqual(opts.method, 'POST');
    assert.strictEqual(opts.headers['X-Library-Write'], '1');
    assert(opts.headers['Content-Type'].includes('application/x-www-form-urlencoded'));
    assert(opts.body.includes('title=1984'));
    assert(opts.body.includes('createIfMissing=1'));
    return {
      ok: true,
      status: 201,
      text: async () => JSON.stringify({
        ok: true,
        createdLibrary: true,
        bookId: 1,
        book: { id: 1, categoryId: 1, categoryLabel: '', title: '1984', author: 'Orwell', isbn: '978-0', availability: { total: 0, borrowed: 0, available: 0 }, stockState: 'NoCopies' }
      })
    };
  };
  const createdBook = await httpApi.createBook({ title: '1984', author: 'Orwell', isbn: '978-0', categoryId: 1, createIfMissing: true });
  assert.strictEqual(createdBook.bookId, 1);
  assert.strictEqual(createdBook.createdLibrary, true);

  nextFetchImpl = async (url, opts) => {
    assert.strictEqual(url, '/api/books/1/copies');
    assert.strictEqual(opts.method, 'POST');
    assert.strictEqual(opts.body, 'receivedOn=&location=A-1');
    return {
      ok: true,
      status: 201,
      text: async () => JSON.stringify({
        ok: true,
        copyId: 10,
        bookId: 1,
        book: { id: 1, categoryId: 1, categoryLabel: '', title: '1984', author: 'Orwell', isbn: '978-0', availability: { total: 1, borrowed: 0, available: 1 }, stockState: 'Available' },
        copy: { id: 10, bookId: 1, receivedOn: null, location: 'A-1', onLoan: false, activeLoanId: null, borrowerId: null, borrowerName: '', dueOn: null }
      })
    };
  };
  const createdCopy = await httpApi.createBookCopy(1, { receivedOn: '', location: 'A-1' }, '2026-11-26');
  assert.strictEqual(createdCopy.copyId, 10);
  assert.strictEqual(createdCopy.copy.receivedOnText, '入库日期未登记');

  nextFetchImpl = async () => {
    throw new TypeError('socket hang up');
  };
  await assert.rejects(
    () => httpApi.createBook({ title: 'X', author: 'Y', isbn: 'Z' }),
    (err) => err.code === 'NetworkUncertain' && err.isAmbiguousOutcome === true
  );

  // Bounded write timeout tests:
  // 1) fetch() hangs forever -> rejects with WriteTimeout, aborts controller, 0 retries, timer cleaned up
  let hangCalls = 0;
  let lastAbortSignal = null;
  nextFetchImpl = (_url, opts) => {
    hangCalls += 1;
    lastAbortSignal = opts.signal;
    return new Promise(() => {});
  };
  await assert.rejects(
    () => httpApi.createBook({ title: 'HangFetch', author: 'A', isbn: '978-hang-1' }, { timeoutMs: 35 }),
    (err) => err.code === 'WriteTimeout' && err.isNetworkError === true && err.isAmbiguousOutcome === true
  );
  assert.strictEqual(hangCalls, 1, 'WriteTimeout must never auto-retry POST');
  assert(lastAbortSignal && lastAbortSignal.aborted === true, 'Timeout must abort in-flight request');
  assert.strictEqual(activeTimers, 0);

  // 2) HTTP 201 headers return immediately, but response.text() stalls forever -> still enters WriteTimeout
  let textHangCalls = 0;
  nextFetchImpl = async (_url, opts) => {
    textHangCalls += 1;
    lastAbortSignal = opts.signal;
    return {
      ok: true,
      status: 201,
      text: () => new Promise(() => {})
    };
  };
  await assert.rejects(
    () => httpApi.createBookCopy(1, { receivedOn: '2026-11-26', location: 'A-1' }, '2026-11-26', { timeoutMs: 35 }),
    (err) => err.code === 'WriteTimeout' && err.isAmbiguousOutcome === true
  );
  assert.strictEqual(textHangCalls, 1);
  assert(lastAbortSignal && lastAbortSignal.aborted === true);
  assert.strictEqual(activeTimers, 0);

  // 3) Timely 201 clears timer immediately and settles cleanly without subsequent timeout
  nextFetchImpl = async () => {
    await new Promise((r) => setTimeout(r, 10));
    return {
      ok: true,
      status: 201,
      text: async () => JSON.stringify({
        ok: true,
        createdLibrary: false,
        bookId: 9,
        book: { id: 9, categoryId: 1, categoryLabel: '', title: 'Timely', author: 'A', isbn: '978-9', availability: { total: 0, borrowed: 0, available: 0 }, stockState: 'NoCopies' }
      })
    };
  };
  const timelyRes = await httpApi.createBook({ title: 'Timely', author: 'A', isbn: '978-9' }, { timeoutMs: 60 });
  assert.strictEqual(timelyRes.bookId, 9);
  assert.strictEqual(activeTimers, 0, 'Timely completion must clear timeout timer immediately');

  // 4) Backend 400 InvalidTitle stays definite validation error (not ambiguous)
  nextFetchImpl = async () => ({
    ok: false,
    status: 400,
    text: async () => JSON.stringify({
      ok: false,
      error: { code: 'InvalidTitle', message: '书名必须是单行文本' }
    })
  });
  await assert.rejects(
    () => httpApi.createBook({ title: 'A\nB', author: 'C', isbn: '978-1' }),
    (err) => err.code === 'InvalidTitle' && err.httpStatus === 400 && err.isNetworkError === false && err.isAmbiguousOutcome === false
  );
}

async function testWriteModalTimeoutAndValidationInApp() {
  let postBookImpl = null;
  let postCopyImpl = null;
  let postBookCount = 0;
  let postCopyCount = 0;

  const baseBookItem = {
    id: 11,
    categoryId: 2,
    categoryLabel: '文学',
    title: 'BaseBook',
    author: 'AuthorA',
    isbn: '978-0-11',
    availability: { total: 1, borrowed: 0, available: 1 },
    stockState: 'Available'
  };

  const harness = runAppHarness({
    protocol: 'http:',
    search: '',
    includeDemoData: false,
    includeHttpAdapter: true,
    writeTimeoutMs: 40,
    fetchImpl: async (url, opts) => {
      if (url === '/api/health') {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, localDate: '2026-11-26' }) };
      }
      if (url === '/api/categories') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 },
            categories: [{ id: 2, name: '文学', bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 }]
          })
        };
      }
      if (url.startsWith('/api/books?')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            scopeCategoryId: 0,
            scopeName: '全部',
            keyword: '',
            scopeSummary: { bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 },
            matchedCount: 1,
            items: [baseBookItem]
          })
        };
      }
      if (url === '/api/books/11') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            book: baseBookItem,
            copies: [{ id: 100, bookId: 11, receivedOn: '2026-11-26', location: 'A-1', onLoan: false, activeLoanId: null, borrowerId: null, borrowerName: '', dueOn: null }]
          })
        };
      }
      if (url === '/api/books' && opts && opts.method === 'POST') {
        postBookCount += 1;
        return postBookImpl(url, opts);
      }
      if (url === '/api/books/11/copies' && opts && opts.method === 'POST') {
        postCopyCount += 1;
        return postCopyImpl(url, opts);
      }
      throw new Error('Unexpected fetch in write modal test: ' + url);
    }
  });
  await flushMicrotasks();

  // 1) InvalidTitle returned from server maps to title field error and keeps typed form inputs
  postBookImpl = async () => ({
    ok: false,
    status: 400,
    text: async () => JSON.stringify({ ok: false, error: { code: 'InvalidTitle', message: '书名不能包含换行符' } })
  });
  harness.clickTarget('open-add-book-btn');
  harness.getElement('write-book-title').value = '跨行\n书名';
  harness.getElement('write-book-author').value = '保留作者';
  harness.getElement('write-book-isbn').value = '978-preserve-1';
  harness.getElement('write-book-category').value = '2';
  harness.submitForm('write-modal-form');
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '确认新增书籍信息');
  harness.clickTarget('write-confirm-submit-btn');
  await flushMicrotasks();
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '新增书籍信息');
  assert(harness.elements['write-modal-body'].innerHTML.includes('书名不能包含换行符'));
  assert(harness.elements['write-modal-body'].innerHTML.includes('保留作者'));
  assert(harness.elements['write-modal-body'].innerHTML.includes('978-preserve-1'));

  // 1b) InvalidAuthor & InvalidIsbn map cleanly to author / isbn field errors while preserving inputs
  postBookImpl = async () => ({
    ok: false,
    status: 400,
    text: async () => JSON.stringify({ ok: false, error: { code: 'InvalidAuthor', message: '作者不能包含换行符' } })
  });
  harness.submitForm('write-modal-form');
  harness.clickTarget('write-confirm-submit-btn');
  await flushMicrotasks();
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '新增书籍信息');
  assert(harness.elements['write-modal-body'].innerHTML.includes('作者不能包含换行符'));

  postBookImpl = async () => ({
    ok: false,
    status: 400,
    text: async () => JSON.stringify({ ok: false, error: { code: 'InvalidIsbn', message: 'ISBN 不能包含换行符' } })
  });
  harness.submitForm('write-modal-form');
  harness.clickTarget('write-confirm-submit-btn');
  await flushMicrotasks();
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '新增书籍信息');
  assert(harness.elements['write-modal-body'].innerHTML.includes('ISBN 不能包含换行符'));

  // 2) InvalidLocation on addCopy maps to location field error and keeps typed location
  harness.clickTarget('book-11', { 'data-select-book': '11' });
  await flushMicrotasks();
  harness.clickTarget('open-add-copy-btn');
  harness.getElement('write-copy-received-on').value = '2026-11-26';
  harness.getElement('write-copy-location').value = '一楼\nA架';
  harness.submitForm('write-modal-form');
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '确认增加馆藏副本');
  postCopyImpl = async () => ({
    ok: false,
    status: 400,
    text: async () => JSON.stringify({ ok: false, error: { code: 'InvalidLocation', message: '存放位置不能包含换行符' } })
  });
  harness.clickTarget('write-confirm-submit-btn');
  await flushMicrotasks();
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '增加一册实体馆藏');
  assert(harness.elements['write-modal-body'].innerHTML.includes('存放位置不能包含换行符'));
  assert(harness.elements['write-modal-body'].innerHTML.includes('2026-11-26'));
  harness.clickTarget('write-cancel-btn');

  // 3) Never-resolving POST /api/books enters ambiguous state at bounded deadline, unlocks UI, NO retry
  postBookCount = 0;
  postBookImpl = () => new Promise(() => {});
  harness.clickTarget('open-add-book-btn');
  harness.getElement('write-book-title').value = '超时待核对书籍';
  harness.getElement('write-book-author').value = '测试者';
  harness.getElement('write-book-isbn').value = '978-timeout-check';
  harness.submitForm('write-modal-form');
  harness.clickTarget('write-confirm-submit-btn');
  await new Promise((r) => setTimeout(r, 85));
  assert.strictEqual(postBookCount, 1, 'Timed-out UI submit must NOT retry automatically');
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '保存结果待核对');
  assert(harness.elements['write-modal-body'].innerHTML.includes('无法确认此次保存是否已写入磁盘'));
  assert(harness.elements['write-modal-body'].innerHTML.includes('978-timeout-check'));
  assert(harness.elements['write-modal-footer'].innerHTML.includes('write-reconcile-refresh-btn'));
  harness.clickTarget('write-close-done-btn');
  assert.strictEqual(harness.elements['write-modal-backdrop'].hidden, true);

  // 4) Headers arrive 201 but response.text() stalls on addCopy -> ambiguous state, reconcile refresh works
  postCopyCount = 0;
  postCopyImpl = async () => ({
    ok: true,
    status: 201,
    text: () => new Promise(() => {})
  });
  harness.clickTarget('open-add-copy-btn');
  harness.getElement('write-copy-received-on').value = '2026-11-26';
  harness.getElement('write-copy-location').value = '卡死测试架';
  harness.submitForm('write-modal-form');
  harness.clickTarget('write-confirm-submit-btn');
  await new Promise((r) => setTimeout(r, 85));
  assert.strictEqual(postCopyCount, 1);
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '保存结果待核对');
  harness.clickTarget('write-reconcile-refresh-btn');
  await flushMicrotasks();
  assert.strictEqual(harness.elements['write-modal-backdrop'].hidden, true);

  // 5) Late 201 settling AFTER timeout + opening a new modal must NOT hijack/overwrite the new modal (requestSeq guard)
  postBookCount = 0;
  postBookImpl = async () => {
    await new Promise((r) => setTimeout(r, 90));
    return {
      ok: true,
      status: 201,
      text: async () => JSON.stringify({
        ok: true,
        createdLibrary: false,
        bookId: 99,
        book: { id: 99, categoryId: 1, categoryLabel: '', title: 'LateSavedBook', author: 'A', isbn: '978-late', availability: { total: 0, borrowed: 0, available: 0 }, stockState: 'NoCopies' }
      })
    };
  };
  harness.clickTarget('open-add-book-btn');
  harness.getElement('write-book-title').value = 'LateTriggerBook';
  harness.getElement('write-book-author').value = 'A';
  harness.getElement('write-book-isbn').value = '978-late';
  harness.submitForm('write-modal-form');
  harness.clickTarget('write-confirm-submit-btn');
  await new Promise((r) => setTimeout(r, 55));
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '保存结果待核对');
  // User closes and opens a fresh Add Book modal before the 90ms late response finishes
  harness.clickTarget('write-close-done-btn');
  harness.clickTarget('open-add-book-btn');
  harness.getElement('write-book-title').value = '全新未受干扰的输入';
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '新增书籍信息', 'Late 201 response must be ignored once requestSeq advances');

  // 6) Timely 201 before deadline settles in success and stays success past the timeout window
  harness.clickTarget('write-cancel-btn');
  postBookCount = 0;
  postBookImpl = async () => {
    await new Promise((r) => setTimeout(r, 10));
    return {
      ok: true,
      status: 201,
      text: async () => JSON.stringify({
        ok: true,
        createdLibrary: false,
        bookId: 12,
        book: { id: 12, categoryId: 1, categoryLabel: '', title: 'QuickSuccessBook', author: 'B', isbn: '978-ok-12', availability: { total: 0, borrowed: 0, available: 0 }, stockState: 'NoCopies' }
      })
    };
  };
  harness.clickTarget('open-add-book-btn');
  harness.getElement('write-book-title').value = 'QuickSuccessBook';
  harness.getElement('write-book-author').value = 'B';
  harness.getElement('write-book-isbn').value = '978-ok-12';
  harness.submitForm('write-modal-form');
  harness.clickTarget('write-confirm-submit-btn');
  await new Promise((r) => setTimeout(r, 85));
  assert.strictEqual(postBookCount, 1);
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '书籍保存成功');
}

async function testRealReadersUiAndModalFlows() {
  let readersListImpl = null;
  let readerDetailImpl = null;
  let createReaderImpl = null;
  let updateContactImpl = null;
  let createCalls = 0;
  let updateCalls = 0;

  const reader101 = {
    id: 101,
    name: '林清音',
    contact: {
      hasPhone: true,
      phone: '13812345678',
      phoneLast4: '5678',
      hasEmail: true,
      email: 'lin@example.com',
      hasLegacy: true,
      legacyContact: '旧卡号 A-9'
    },
    eligibility: {
      evaluationValid: true,
      status: 'Ok',
      maxActiveLoans: 3,
      activeCount: 1,
      overdueCount: 0,
      unpaidFineCents: 0,
      canBorrow: true,
      errorMessage: ''
    }
  };
  const reader102InvalidDate = {
    id: 102,
    name: '历史跨日读者',
    contact: {
      hasPhone: false,
      phone: '',
      phoneLast4: '',
      hasEmail: false,
      email: '',
      hasLegacy: true,
      legacyContact: '旧 QQ 8888'
    },
    eligibility: {
      evaluationValid: false,
      status: 'InvalidDate',
      maxActiveLoans: 3,
      activeCount: 1,
      overdueCount: null,
      unpaidFineCents: null,
      canBorrow: false,
      errorMessage: '历史归还日期晚于服务器查询日，暂无法判定借阅资格。'
    }
  };

  readersListImpl = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      ok: true,
      asOf: '2026-11-26',
      keyword: '',
      filter: 'all',
      totalReaders: 2,
      matchedCount: 2,
      items: [reader101, reader102InvalidDate]
    })
  });

  readerDetailImpl = async (id) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      ok: true,
      asOf: '2026-11-26',
      reader: id === 102 ? reader102InvalidDate : reader101,
      activeLoans: id === 101
        ? [{ loanId: 501, copyId: 10, bookId: 1, bookTitle: '活着', borrowedOn: '2026-11-10', dueOn: '2026-12-10', renewalCount: 0, displayState: 'Active' }]
        : []
    })
  });

  const harness = runAppHarness({
    protocol: 'http:',
    search: '',
    includeDemoData: false,
    includeHttpAdapter: true,
    includeReadersModule: true,
    writeTimeoutMs: 40,
    fetchImpl: async (url, opts) => {
      if (url === '/api/health') {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, localDate: '2026-11-26' }) };
      }
      if (url === '/api/categories') {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, categories: [] }) };
      }
      if (url.startsWith('/api/books?')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, scopeCategoryId: 0, scopeName: '全部', keyword: '', scopeSummary: { bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, matchedCount: 0, items: [] }) };
      }
      if (url.startsWith('/api/readers?') && (!opts || opts.method === 'GET')) {
        return readersListImpl(url, opts);
      }
      if (/^\/api\/readers\/\d+$/.test(url) && (!opts || opts.method === 'GET')) {
        const id = parseInt(url.split('/').pop(), 10);
        return readerDetailImpl(id, opts);
      }
      if (url === '/api/readers' && opts && opts.method === 'POST') {
        createCalls += 1;
        return createReaderImpl(url, opts);
      }
      if (/^\/api\/readers\/\d+\/contact$/.test(url) && opts && opts.method === 'POST') {
        updateCalls += 1;
        return updateContactImpl(url, opts);
      }
      if (url.startsWith('/api/statistics?')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, asOf: '2026-11-26', activeOverview: { evaluationValid: true, status: 'Ok', asOf: '2026-11-26', overdueOnly: false, summary: { activeLoanCount: 1, activeReaderCount: 1, overdueLoanCount: 0, overdueReaderCount: 0 }, matchedCount: 0, items: [], overdueContacts: [] }, ranking: { evaluationValid: true, status: 'Ok', asOf: '2026-11-26', scope: 'allTime', rangeStart: null, rangeEnd: '2026-11-26', matchedBookCount: 0, totalBorrowCount: 0, items: [] } }) };
      }
      throw new Error('Unexpected fetch in readers UI test: ' + url);
    }
  });
  await flushMicrotasks();

  // 1) 切换到读者页：列表仅显示手机号尾号 / 待补齐，不泄露 11 位全号；InvalidDate 显示“暂无法判定”不伪造 ¥0.00
  harness.clickNav('readers');
  await flushMicrotasks();
  const listHtml = harness.elements['content-pane'].innerHTML;
  assert(listHtml.includes('尾号 5678'), 'List must show phone tail-4');
  assert(!listHtml.includes('13812345678'), 'List must NOT dump full 11-digit phone');
  assert(listHtml.includes('手机号待补齐'));
  assert(listHtml.includes('暂无法判定'));

  // 2) 快速切换选中 A (#101 延迟返回) -> B (#102 立即返回)：A 的迟到响应绝不覆盖 B 详情
  readerDetailImpl = async (id) => {
    if (id === 101) {
      await new Promise((r) => setTimeout(r, 80));
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, asOf: '2026-11-26', reader: reader101, activeLoans: [] })
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, asOf: '2026-11-26', reader: reader102InvalidDate, activeLoans: [] })
    };
  };
  harness.clickTarget('sel-101', { 'data-real-select-reader': '101' });
  harness.clickTarget('sel-102', { 'data-real-select-reader': '102' });
  await new Promise((r) => setTimeout(r, 110));
  assert.strictEqual(harness.elements['detail-title'].textContent, '历史跨日读者');
  assert(harness.elements['detail-body'].innerHTML.includes('暂无法判定'));
  assert(!harness.elements['detail-body'].innerHTML.includes('¥0.00'));

  // 3) 切换筛选清空过期详情；空匹配明确显示空状态而不是出错页
  readersListImpl = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, asOf: '2026-11-26', keyword: '', filter: 'restricted', totalReaders: 2, matchedCount: 0, items: [] })
  });
  harness.clickTarget('f-rest', { 'data-real-reader-filter': 'restricted' });
  await flushMicrotasks();
  assert.strictEqual(harness.elements['detail-title'].textContent, '未选择条目');
  assert(harness.elements['content-pane'].innerHTML.includes('未找到符合条件的读者'));

  // 4) 加载报错不回 fallback mock，保持真实报错提示
  readersListImpl = async () => ({
    ok: false,
    status: 503,
    text: async () => JSON.stringify({ ok: false, error: { code: 'InvalidDataFile', message: '坏数据文件' } })
  });
  harness.clickTarget('refresh-readers-btn');
  await flushMicrotasks();
  assert(harness.elements['content-pane'].innerHTML.includes('InvalidDataFile'));

  // 恢复列表用于后续弹窗/写流程验证
  readersListImpl = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, asOf: '2026-11-26', keyword: '', filter: 'all', totalReaders: 2, matchedCount: 2, items: [reader101, reader102InvalidDate] })
  });
  harness.clickTarget('reset-real-reader-search-btn');
  await flushMicrotasks();

  // 5) 新增读者：提交前取消 0 次 POST；重复双击提交只发 1 次 POST；InvalidPhone 映射回字段并保留输入；超时进入待核对
  createCalls = 0;
  harness.clickTarget('open-add-reader-btn');
  harness.getElement('write-reader-name').value = '取消测试';
  harness.getElement('write-reader-phone').value = '13800001234';
  harness.submitForm('reader-write-modal-form');
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '确认新增读者信息');
  harness.clickTarget('reader-write-back-btn');
  harness.clickTarget('reader-write-cancel-btn');
  assert.strictEqual(createCalls, 0, 'Canceling before confirm must NOT send POST');

  createReaderImpl = async () => ({
    ok: false,
    status: 400,
    text: async () => JSON.stringify({ ok: false, error: { code: 'InvalidPhone', message: '手机号须为 11 位 1 开头数字' } })
  });
  harness.clickTarget('open-add-reader-btn');
  harness.getElement('write-reader-name').value = '保留输入姓名';
  harness.getElement('write-reader-phone').value = '12345';
  harness.getElement('write-reader-email').value = 'keep@example.com';
  harness.submitForm('reader-write-modal-form');
  harness.clickTarget('reader-write-confirm-submit-btn');
  await flushMicrotasks();
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '新增读者信息');
  assert(harness.elements['write-modal-body'].innerHTML.includes('手机号须为 11 位 1 开头数字'));
  assert(harness.elements['write-modal-body'].innerHTML.includes('keep@example.com'));

  // 防双击 & 超时后迟到请求保护
  createCalls = 0;
  createReaderImpl = async () => {
    await new Promise((r) => setTimeout(r, 95));
    return {
      ok: true,
      status: 201,
      text: async () => JSON.stringify({
        ok: true,
        asOf: '2026-11-26',
        readerId: 200,
        reader: { ...reader101, id: 200, name: 'LateReader' }
      })
    };
  };
  harness.submitForm('reader-write-modal-form');
  harness.clickTarget('reader-write-confirm-submit-btn');
  harness.clickTarget('reader-write-confirm-submit-btn');
  assert.strictEqual(createCalls, 1, 'Double click while submitting must fire at most 1 POST');
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '保存结果待核对');
  harness.clickTarget('reader-write-close-btn');
  harness.clickTarget('open-add-reader-btn');
  await new Promise((r) => setTimeout(r, 55));
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '新增读者信息', 'Late 201 must not hijack new modal');
  harness.clickTarget('reader-write-cancel-btn');

  // 保存成功但列表刷新失败：保留分配编号并警示，不诱导重复录入
  createReaderImpl = async () => ({
    ok: true,
    status: 201,
    text: async () => JSON.stringify({
      ok: true,
      asOf: '2026-11-26',
      readerId: 103,
      reader: { ...reader101, id: 103, name: '保存后刷新失败读者' }
    })
  });
  readersListImpl = async () => {
    throw new TypeError('temporary drop');
  };
  harness.clickTarget('open-add-reader-btn');
  harness.getElement('write-reader-name').value = '保存后刷新失败读者';
  harness.getElement('write-reader-phone').value = '13800138103';
  harness.submitForm('reader-write-modal-form');
  harness.clickTarget('reader-write-confirm-submit-btn');
  await flushMicrotasks();
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '读者保存成功');
  assert(harness.elements['write-modal-body'].innerHTML.includes('#103'));
  assert(harness.elements['write-modal-body'].innerHTML.includes('请勿重复录入'));
  harness.clickTarget('reader-write-close-btn');

  // 6) 修改联系方式：区分 changed=false 与 changed=true，保持详情加载后可用
  readersListImpl = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, asOf: '2026-11-26', keyword: '', filter: 'all', totalReaders: 1, matchedCount: 1, items: [reader101] })
  });
  readerDetailImpl = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, asOf: '2026-11-26', reader: reader101, activeLoans: [] })
  });
  harness.clickTarget('refresh-readers-btn');
  await flushMicrotasks();
  harness.clickTarget('sel-101b', { 'data-real-select-reader': '101' });
  await flushMicrotasks();

  harness.clickTarget('open-edit-reader-contact-btn', { 'data-edit-reader-id': '101' });
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '修改联系方式 · #101');
  updateContactImpl = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, asOf: '2026-11-26', readerId: 101, changed: false, reader: reader101 })
  });
  harness.getElement('write-contact-phone').value = '13812345678';
  harness.getElement('write-contact-email').value = 'lin@example.com';
  harness.submitForm('reader-write-modal-form');
  harness.clickTarget('reader-write-confirm-submit-btn');
  await flushMicrotasks();
  assert.strictEqual(harness.elements['write-modal-title'].textContent, '资料未发生变化');
  harness.clickTarget('reader-write-close-btn');

  // 读者详情包含费用直跳按钮，切换到统计页加载真实统计而非演示统计
  assert(harness.elements['detail-body'].innerHTML.includes('data-real-jump-fees-reader="101"'));
  harness.clickNav('statistics');
  await flushMicrotasks();
  assert(harness.elements['content-pane'].innerHTML.includes('real-stats-body-slot'));
  assert(!harness.elements['content-pane'].innerHTML.includes('toggle-empty-stats-btn'));
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeOkJsonResponse(obj, status = 200) {
  return {
    ok: true,
    status,
    text: async () => JSON.stringify(obj)
  };
}

async function testPostSaveRefreshRaceGuards() {
  const readerA = {
    id: 101,
    name: '读者甲',
    contact: { hasPhone: true, phone: '13800000101', phoneLast4: '0101', hasEmail: false, email: '', hasLegacy: false, legacyContact: '' },
    eligibility: { evaluationValid: true, status: 'Ok', maxActiveLoans: 3, activeCount: 0, overdueCount: 0, unpaidFineCents: 0, canBorrow: true, errorMessage: '' }
  };
  const readerB = {
    id: 102,
    name: '读者乙',
    contact: { hasPhone: true, phone: '13800000102', phoneLast4: '0102', hasEmail: false, email: '', hasLegacy: false, legacyContact: '' },
    eligibility: { evaluationValid: true, status: 'Ok', maxActiveLoans: 3, activeCount: 0, overdueCount: 0, unpaidFineCents: 0, canBorrow: true, errorMessage: '' }
  };

  for (const disableAbortController of [false, true]) {
    // 1) createReader & updateContact: 保存 A 后延迟列表刷新 -> 关弹窗选 B 且 B 详情已展示 -> 放行旧刷新，B 详情完整保留且不会再发 A 的详情请求
    for (const actionType of ['createReader', 'updateContact']) {
      let delayedListDeferred = null;
      let holdNextListRefresh = false;
      const detailRequestedIds = [];

      const harness = runAppHarness({
        protocol: 'http:',
        search: '',
        includeDemoData: false,
        includeHttpAdapter: true,
        includeReadersModule: true,
        disableAbortController,
        fetchImpl: async (url, opts) => {
          if (url === '/api/health') return makeOkJsonResponse({ ok: true, localDate: '2026-11-26' });
          if (url === '/api/categories') return makeOkJsonResponse({ ok: true, catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, categories: [] });
          if (url.startsWith('/api/books?')) return makeOkJsonResponse({ ok: true, scopeCategoryId: 0, scopeName: '全部', keyword: '', scopeSummary: { bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, matchedCount: 0, items: [] });
          if (url.startsWith('/api/readers?') && (!opts || opts.method === 'GET')) {
            if (holdNextListRefresh) {
              holdNextListRefresh = false;
              delayedListDeferred = createDeferred();
              return delayedListDeferred.promise;
            }
            return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', keyword: '', filter: 'all', totalReaders: 2, matchedCount: 2, items: [readerA, readerB] });
          }
          if (/^\/api\/readers\/\d+$/.test(url) && (!opts || opts.method === 'GET')) {
            const id = parseInt(url.split('/').pop(), 10);
            detailRequestedIds.push(id);
            return makeOkJsonResponse({
              ok: true,
              asOf: '2026-11-26',
              reader: id === 101 ? readerA : readerB,
              activeLoans: []
            });
          }
          if (url === '/api/readers' && opts && opts.method === 'POST') {
            return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', readerId: 101, reader: readerA }, 201);
          }
          if (url === '/api/readers/101/contact' && opts && opts.method === 'POST') {
            return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', readerId: 101, changed: true, reader: readerA }, 200);
          }
          throw new Error('Unexpected fetch: ' + url);
        }
      });
      await flushMicrotasks();
      harness.clickNav('readers');
      await flushMicrotasks();
      detailRequestedIds.length = 0;

      if (actionType === 'createReader') {
        harness.clickTarget('open-add-reader-btn');
        harness.getElement('write-reader-name').value = '读者甲';
        harness.getElement('write-reader-phone').value = '13800000101';
      } else {
        harness.clickTarget('sel-101', { 'data-real-select-reader': '101' });
        await flushMicrotasks();
        detailRequestedIds.length = 0;
        harness.clickTarget('open-edit-reader-contact-btn', { 'data-edit-reader-id': '101' });
        harness.getElement('write-contact-phone').value = '13800000101';
        harness.getElement('write-contact-email').value = 'new@example.com';
      }
      harness.submitForm('reader-write-modal-form');
      holdNextListRefresh = true;
      harness.clickTarget('reader-write-confirm-submit-btn');
      await flushMicrotasks();
      assert(delayedListDeferred, 'Post-save list refresh should be in flight');

      // 用户关弹窗并改选读者 B #102，等待 B 详情加载完毕
      harness.clickTarget('reader-write-close-btn');
      harness.clickTarget('sel-102', { 'data-real-select-reader': '102' });
      await flushMicrotasks();
      assert.strictEqual(harness.elements['detail-title'].textContent, '读者乙');

      // 放行迟到的旧列表刷新：不能再发 101 详情请求，也不能覆盖 B 的详情！
      delayedListDeferred.resolve(makeOkJsonResponse({
        ok: true,
        asOf: '2026-11-26',
        keyword: '',
        filter: 'all',
        totalReaders: 2,
        matchedCount: 2,
        items: [readerA, readerB]
      }));
      await flushMicrotasks();
      assert.deepStrictEqual(detailRequestedIds, [102], `[${actionType} abort=${!disableAbortController}] stale post-save refresh must NOT trigger detail(101)`);
      assert.strictEqual(harness.elements['detail-title'].textContent, '读者乙');
      assert(harness.elements['detail-body'].innerHTML.includes('读者编号 #102'));
    }

    // 2) 保存后刷新未完成时离开读者页，迟到回执不发 A 详情；返回后再选 B 仍正常（尤其验证无 AbortController）
    for (const actionType of ['createReader', 'updateContact']) {
      let delayedListDeferred = null;
      let holdNextListRefresh = false;
      const detailRequestedIds = [];
      let failDelayedRefreshWithNetwork = false;

      const harness = runAppHarness({
        protocol: 'http:',
        search: '',
        includeDemoData: false,
        includeHttpAdapter: true,
        includeReadersModule: true,
        disableAbortController,
        fetchImpl: async (url, opts) => {
          if (url === '/api/health') return makeOkJsonResponse({ ok: true, localDate: '2026-11-26' });
          if (url === '/api/categories') return makeOkJsonResponse({ ok: true, catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, categories: [] });
          if (url.startsWith('/api/books?')) return makeOkJsonResponse({ ok: true, scopeCategoryId: 0, scopeName: '全部', keyword: '', scopeSummary: { bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, matchedCount: 0, items: [] });
          if (url.startsWith('/api/readers?') && (!opts || opts.method === 'GET')) {
            if (holdNextListRefresh) {
              holdNextListRefresh = false;
              delayedListDeferred = createDeferred();
              return delayedListDeferred.promise;
            }
            return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', keyword: '', filter: 'all', totalReaders: 2, matchedCount: 2, items: [readerA, readerB] });
          }
          if (/^\/api\/readers\/\d+$/.test(url) && (!opts || opts.method === 'GET')) {
            const id = parseInt(url.split('/').pop(), 10);
            detailRequestedIds.push(id);
            return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', reader: id === 101 ? readerA : readerB, activeLoans: [] });
          }
          if (url === '/api/readers' && opts && opts.method === 'POST') {
            return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', readerId: 101, reader: readerA }, 201);
          }
          if (url === '/api/readers/101/contact' && opts && opts.method === 'POST') {
            return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', readerId: 101, changed: true, reader: readerA }, 200);
          }
          throw new Error('Unexpected fetch: ' + url);
        }
      });
      await flushMicrotasks();
      harness.clickNav('readers');
      await flushMicrotasks();
      if (actionType === 'createReader') {
        harness.clickTarget('open-add-reader-btn');
        harness.getElement('write-reader-name').value = '读者甲';
        harness.getElement('write-reader-phone').value = '13800000101';
      } else {
        harness.clickTarget('sel-101', { 'data-real-select-reader': '101' });
        await flushMicrotasks();
        harness.clickTarget('open-edit-reader-contact-btn', { 'data-edit-reader-id': '101' });
        harness.getElement('write-contact-phone').value = '13800000101';
        harness.getElement('write-contact-email').value = 'upd@example.com';
      }
      detailRequestedIds.length = 0;
      harness.submitForm('reader-write-modal-form');
      holdNextListRefresh = true;
      harness.clickTarget('reader-write-confirm-submit-btn');
      await flushMicrotasks();

      // 关弹窗并离开读者页到图书页，然后放行迟到的旧列表请求（甚至带失败或成功结果）
      harness.clickTarget('reader-write-close-btn');
      harness.clickNav('books');
      failDelayedRefreshWithNetwork = true;
      if (failDelayedRefreshWithNetwork && actionType === 'updateContact') {
        delayedListDeferred.reject(new TypeError('cancelled/late drop'));
      } else {
        delayedListDeferred.resolve(makeOkJsonResponse({ ok: true, asOf: '2026-11-26', keyword: '', filter: 'all', totalReaders: 2, matchedCount: 2, items: [readerA, readerB] }));
      }
      await flushMicrotasks();
      assert.deepStrictEqual(detailRequestedIds, [], 'Leaving readers page must prevent stale refresh from requesting detail(101)');

      // 返回读者页后点击读者 B #102，应干净展示 B 且不被旧链干扰
      harness.clickNav('readers');
      await flushMicrotasks();
      harness.clickTarget('sel-102', { 'data-real-select-reader': '102' });
      await flushMicrotasks();
      assert.deepStrictEqual(detailRequestedIds, [102]);
      assert.strictEqual(harness.elements['detail-title'].textContent, '读者乙');
    }

    // 3) 旧链尚未完成时关闭弹窗并立刻开启新弹窗操作：旧链（哪怕失败）不得给新弹窗注入警告或覆盖表单
    {
      let delayedListDeferred = null;
      let holdNextListRefresh = false;
      const detailRequestedIds = [];

      const harness = runAppHarness({
        protocol: 'http:',
        search: '',
        includeDemoData: false,
        includeHttpAdapter: true,
        includeReadersModule: true,
        disableAbortController,
        fetchImpl: async (url, opts) => {
          if (url === '/api/health') return makeOkJsonResponse({ ok: true, localDate: '2026-11-26' });
          if (url === '/api/categories') return makeOkJsonResponse({ ok: true, catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, categories: [] });
          if (url.startsWith('/api/books?')) return makeOkJsonResponse({ ok: true, scopeCategoryId: 0, scopeName: '全部', keyword: '', scopeSummary: { bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, matchedCount: 0, items: [] });
          if (url.startsWith('/api/readers?') && (!opts || opts.method === 'GET')) {
            if (holdNextListRefresh) {
              holdNextListRefresh = false;
              delayedListDeferred = createDeferred();
              return delayedListDeferred.promise;
            }
            return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', keyword: '', filter: 'all', totalReaders: 2, matchedCount: 2, items: [readerA, readerB] });
          }
          if (/^\/api\/readers\/\d+$/.test(url) && (!opts || opts.method === 'GET')) {
            const id = parseInt(url.split('/').pop(), 10);
            detailRequestedIds.push(id);
            return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', reader: id === 101 ? readerA : readerB, activeLoans: [] });
          }
          if (url === '/api/readers' && opts && opts.method === 'POST') {
            return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', readerId: 101, reader: readerA }, 201);
          }
          throw new Error('Unexpected fetch: ' + url);
        }
      });
      await flushMicrotasks();
      harness.clickNav('readers');
      await flushMicrotasks();

      harness.clickTarget('open-add-reader-btn');
      harness.getElement('write-reader-name').value = '读者甲';
      harness.getElement('write-reader-phone').value = '13800000101';
      harness.submitForm('reader-write-modal-form');
      holdNextListRefresh = true;
      harness.clickTarget('reader-write-confirm-submit-btn');
      await flushMicrotasks();

      // 关闭旧弹窗并立刻再打开新增弹窗输入新读者资料
      harness.clickTarget('reader-write-close-btn');
      harness.clickTarget('open-add-reader-btn');
      harness.getElement('write-reader-name').value = '新操作表单输入';
      assert.strictEqual(harness.elements['write-modal-title'].textContent, '新增读者信息');

      // 放行旧链（哪怕失败）：不能触发 detail(101)，也不能把旧刷新警告渲染进当前新弹窗
      delayedListDeferred.reject(new TypeError('old refresh failed'));
      await flushMicrotasks();
      assert.deepStrictEqual(detailRequestedIds, []);
      assert.strictEqual(harness.elements['write-modal-title'].textContent, '新增读者信息');
      assert(!harness.elements['write-modal-body'].innerHTML.includes('请勿重复录入'));
      assert.strictEqual(harness.getElement('write-reader-name').value, '新操作表单输入');
    }

    // 4) 正常场景（不切选、不关弹窗或关弹窗后未换人）：仍正确刷新列表及目标详情
    {
      const detailRequestedIds = [];
      const harness = runAppHarness({
        protocol: 'http:',
        search: '',
        includeDemoData: false,
        includeHttpAdapter: true,
        includeReadersModule: true,
        disableAbortController,
        fetchImpl: async (url, opts) => {
          if (url === '/api/health') return makeOkJsonResponse({ ok: true, localDate: '2026-11-26' });
          if (url === '/api/categories') return makeOkJsonResponse({ ok: true, catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, categories: [] });
          if (url.startsWith('/api/books?')) return makeOkJsonResponse({ ok: true, scopeCategoryId: 0, scopeName: '全部', keyword: '', scopeSummary: { bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, matchedCount: 0, items: [] });
          if (url.startsWith('/api/readers?') && (!opts || opts.method === 'GET')) {
            return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', keyword: '', filter: 'all', totalReaders: 1, matchedCount: 1, items: [readerA] });
          }
          if (url === '/api/readers/101' && (!opts || opts.method === 'GET')) {
            detailRequestedIds.push(101);
            return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', reader: readerA, activeLoans: [] });
          }
          if (url === '/api/readers' && opts && opts.method === 'POST') {
            return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', readerId: 101, reader: readerA }, 201);
          }
          throw new Error('Unexpected fetch: ' + url);
        }
      });
      await flushMicrotasks();
      harness.clickNav('readers');
      await flushMicrotasks();
      detailRequestedIds.length = 0;

      harness.clickTarget('open-add-reader-btn');
      harness.getElement('write-reader-name').value = '读者甲';
      harness.getElement('write-reader-phone').value = '13800000101';
      harness.submitForm('reader-write-modal-form');
      harness.clickTarget('reader-write-confirm-submit-btn');
      await flushMicrotasks();
      assert.deepStrictEqual(detailRequestedIds, [101], 'Normal save must still refresh target reader detail');
      assert.strictEqual(harness.elements['detail-title'].textContent, '读者甲');
    }
  }
}

function testDemoDataAccessRegression() {
  const sandbox = vm.createContext({
    URLSearchParams
  });
  sandbox.window = sandbox;
  loadScriptIntoSandbox(sandbox, 'mock-data.js');
  loadScriptIntoSandbox(sandbox, 'data-access.js');

  const da = sandbox.LibraryDataAccess;
  assert(da, 'LibraryDataAccess must load cleanly');
  assert.strictEqual(da.getMeta().asOf, '2026-11-26');

  const indexHtml = fs.readFileSync(path.join(UI_DIR, 'index.html'), 'utf8');
  assert(indexHtml.includes('<script src="http-data-access.js"></script>'));
  assert(indexHtml.includes('<script src="readers-view.js"></script>'));
  assert(indexHtml.includes('<script src="circulation-view.js"></script>'));
  assert(indexHtml.indexOf('<script src="readers-view.js"></script>') < indexHtml.indexOf('<script src="circulation-view.js"></script>'));
  assert(indexHtml.indexOf('<script src="circulation-view.js"></script>') < indexHtml.indexOf('<script src="app.js"></script>'));
  assert(!indexHtml.includes('type="module"'));

  sandbox.LibraryMockData.books.push({
    id: 99,
    categoryId: 1,
    title: '1984',
    author: 'George Orwell',
    isbn: '978-0-452-28423-4',
    availability: { total: 1, borrowed: 0, available: 1 },
    stockState: 'Available'
  });
  const listHit = da.listBooks({ categoryId: 0, keyword: '1984' });
  assert(listHit.items.some((b) => b.id === 99));
  const pickerHit = da.findBooksForPicker({ keyword: '1984' });
  assert(pickerHit.items.some((b) => b.id === 99));
}

async function testHttpCirculationAdapterUnit() {
  const calls = [];
  let nextImpl = null;
  const sandbox = vm.createContext({
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    AbortController: typeof AbortController === 'function' ? AbortController : undefined,
    setTimeout,
    clearTimeout,
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      if (!nextImpl) throw new Error('No nextImpl for ' + url);
      return nextImpl(url, opts);
    }
  });
  sandbox.window = sandbox;
  loadScriptIntoSandbox(sandbox, 'http-data-access.js');
  const api = sandbox.LibraryHttpDataAccess;

  const sampleLoan = {
    loanId: 501,
    readerId: 101,
    readerName: '林测试',
    readerHasPhone: true,
    readerPhoneLast4: '1111',
    copyId: 301,
    bookId: 10,
    bookTitle: 'SICP',
    bookAuthor: 'Abelson',
    bookIsbn: '978-0-262',
    copyLocation: 'A-1',
    borrowedOn: '2026-11-01',
    dueOn: '2026-12-01',
    returnedOn: '',
    displayState: 'Active',
    daysDelta: 5,
    renewalCount: 0,
    maxRenewals: 2,
    renewals: [],
    fine: { fineValid: true, fineApplicable: false, overdueDays: 0, accruedCents: 0, paidCents: 0, unpaidCents: 0, errorMessage: '' },
    renewal: { evaluationValid: true, eligible: true, status: 'Eligible', renewalCount: 0, maxRenewals: 2, currentDueOn: '2026-12-01', newDueOn: '2026-12-31', openOn: '2026-11-16', daysUntilDue: 5, reasonMessage: '可续借' }
  };

  nextImpl = async () => ({
    ok: true,
    status: 200,
    async text() {
      return JSON.stringify({
        ok: true,
        asOf: '2026-11-26',
        allowed: true,
        reasonCode: 'Ok',
        reasonMessage: '可以借阅',
        proposedBorrowedOn: '2026-11-26',
        proposedDueOn: '2026-12-26',
        loanTermDays: 30,
        reader: { id: 101, name: '林测试', contact: { hasPhone: true, phoneLast4: '1111' }, eligibility: { evaluationValid: true, status: 'Ok', activeCount: 0, maxActiveLoans: 3, canBorrow: true } },
        book: { id: 10, categoryId: 1, title: 'SICP', author: 'Abelson', availability: { total: 1, borrowed: 0, available: 1 }, stockState: 'Available' },
        copy: { id: 301, bookId: 10, location: 'A-1', onLoan: false }
      });
    }
  });
  const pv = await api.previewBorrow(101, 301);
  assert.strictEqual(pv.allowed, true);
  assert.strictEqual(calls[0].url, '/api/circulation/borrow-preview?readerId=101&copyId=301');

  nextImpl = async (_u, opts) => {
    assert.strictEqual(opts.headers['X-Library-Write'], '1');
    const body = new URLSearchParams(opts.body);
    assert.strictEqual(body.get('expectedAsOf'), '2026-11-26');
    assert.strictEqual(body.get('expectedDueOn'), '2026-12-01');
    assert.strictEqual(body.get('expectedRenewalCount'), '0');
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          ok: true,
          asOf: '2026-11-26',
          loanId: 501,
          previousDueOn: '2026-12-01',
          newDueOn: '2026-12-31',
          renewalCount: 1,
          loan: Object.assign({}, sampleLoan, { dueOn: '2026-12-31', renewalCount: 1 }),
          reader: { id: 101, name: '林测试', contact: { hasPhone: true }, eligibility: { evaluationValid: true, status: 'Ok', canBorrow: true } }
        });
      }
    };
  };
  const ren = await api.renewLoan(501, { expectedAsOf: '2026-11-26', expectedDueOn: '2026-12-01', expectedRenewalCount: 0 });
  assert.strictEqual(ren.renewalCount, 1);
  assert.strictEqual(calls[1].url, '/api/loans/501/renew');
}

async function testRealCirculationUiFlows() {
  function pickPickerOption0(harness, listId) {
    const listEl = harness.getElement(listId);
    const optEl = createFakeElement('');
    optEl.setAttribute('data-picker-index', '0');
    optEl.closest = (sel) => (sel === '[data-picker-index]' ? optEl : null);
    const handlers = listEl._listeners.mousedown || [];
    if (handlers.length > 0) {
      handlers[handlers.length - 1]({ target: optEl, preventDefault() {} });
    }
  }

  for (const disableAbortController of [false, true]) {
    let readerActiveCount = 0;
    let borrowPostCount = 0;
    let returnPostCount = 0;
    let renewPostCount = 0;
    let nextBorrowMode = 'ok'; // 'ok' | 'stale' | 'timeout'
    let serverAsOf = '2026-11-26';
    let bookRequests = 0;
    let readerRequests = 0;
    let pendingBorrowResolve = null;

    const makeReader = () => ({
      id: 101,
      name: '林测试',
      contact: { hasPhone: true, phone: '13800001111', phoneLast4: '1111', hasEmail: true, email: 'lin@test.com', hasLegacy: false, legacyContact: '' },
      eligibility: { evaluationValid: true, status: 'Ok', maxActiveLoans: 3, activeCount: readerActiveCount, overdueCount: 0, unpaidFineCents: 0, canBorrow: true }
    });
    const makeBook = () => ({
      id: 10,
      categoryId: 2,
      categoryLabel: '计算机',
      title: '深入理解计算机系统',
      author: 'Bryant',
      isbn: '978-7-111',
      availability: { total: 1, borrowed: readerActiveCount > 0 ? 1 : 0, available: readerActiveCount > 0 ? 0 : 1 },
      stockState: readerActiveCount > 0 ? 'AllBorrowed' : 'Available'
    });
    const makeLoanItem = (forReturn) => ({
      loanId: 501,
      readerId: 101,
      readerName: '林测试',
      readerHasPhone: true,
      readerPhoneLast4: '1111',
      copyId: 301,
      bookId: 10,
      bookTitle: '深入理解计算机系统',
      bookAuthor: 'Bryant',
      bookIsbn: '978-7-111',
      copyLocation: 'A-1',
      borrowedOn: '2026-11-01',
      dueOn: '2026-12-01',
      returnedOn: forReturn ? serverAsOf : '',
      displayState: forReturn ? 'Returned' : 'Active',
      daysDelta: 5,
      renewalCount: 0,
      maxRenewals: 2,
      renewals: [],
      fine: forReturn
        ? { fineValid: true, fineApplicable: true, overdueDays: 2, accruedCents: 20, paidCents: 0, unpaidCents: 20, errorMessage: '' }
        : { fineValid: true, fineApplicable: false, overdueDays: 0, accruedCents: 0, paidCents: 0, unpaidCents: 0, errorMessage: '' },
      renewal: { evaluationValid: true, eligible: true, status: 'Eligible', renewalCount: 0, maxRenewals: 2, currentDueOn: '2026-12-01', newDueOn: '2026-12-31', openOn: '2026-11-16', daysUntilDue: 5, reasonMessage: '可续借' }
    });

    const harness = runAppHarness({
      protocol: 'http:',
      search: '',
      includeDemoData: true,
      includeHttpAdapter: true,
      includeReadersModule: true,
      includeCirculationModule: true,
      disableAbortController,
      writeTimeoutMs: 40,
      fetchImpl: async (url, opts) => {
        if (url === '/api/health') {
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, phase: 'phase12h', mode: 'local-workbench', localDate: serverAsOf }); } };
        }
        if (url === '/api/categories') {
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 }, categories: [{ id: 2, name: '计算机', bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 }] }); } };
        }
        if (url.startsWith('/api/books?')) {
          bookRequests += 1;
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, scopeCategoryId: 0, scopeName: '全部', keyword: '', scopeSummary: { bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 }, matchedCount: 1, items: [makeBook()] }); } };
        }
        if (url === '/api/books/10') {
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, book: makeBook(), copies: [{ id: 301, bookId: 10, receivedOn: '2026-01-01', location: 'A-1', onLoan: readerActiveCount > 0, activeLoanId: readerActiveCount > 0 ? 501 : null, borrowerId: readerActiveCount > 0 ? 101 : null, borrowerName: readerActiveCount > 0 ? '林测试' : '', dueOn: readerActiveCount > 0 ? '2026-12-01' : null }] }); } };
        }
        if (url.startsWith('/api/readers?')) {
          readerRequests += 1;
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: serverAsOf, keyword: '', filter: 'all', totalReaders: 1, matchedCount: 1, items: [makeReader()] }); } };
        }
        if (url === '/api/readers/101') {
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: serverAsOf, reader: makeReader(), activeLoans: readerActiveCount > 0 ? [makeLoanItem(false)] : [] }); } };
        }
        if (url.startsWith('/api/circulation/borrow-preview?')) {
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: serverAsOf, allowed: readerActiveCount === 0, reasonCode: readerActiveCount === 0 ? 'Ok' : 'AlreadyBorrowed', reasonMessage: '可以借出', proposedBorrowedOn: serverAsOf, proposedDueOn: '2026-12-26', loanTermDays: 30, reader: makeReader(), book: makeBook(), copy: { id: 301, bookId: 10, location: 'A-1', onLoan: readerActiveCount > 0 } }); } };
        }
        if (url === '/api/loans' && opts && opts.method === 'POST') {
          borrowPostCount += 1;
          if (nextBorrowMode === 'timeout') {
            return new Promise((resolve) => { pendingBorrowResolve = resolve; });
          }
          if (nextBorrowMode === 'stale') {
            return { ok: false, status: 409, async text() { return JSON.stringify({ ok: false, error: { code: 'StaleConfirmation', message: '后台日期已变更为 2026-11-27' } }); } };
          }
          readerActiveCount = 1;
          return { ok: true, status: 201, async text() { return JSON.stringify({ ok: true, asOf: serverAsOf, loanId: 501, borrowedOn: serverAsOf, dueOn: '2026-12-26', loan: makeLoanItem(false), reader: makeReader(), book: makeBook() }); } };
        }
        if (url.startsWith('/api/loans?copyId=')) {
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: serverAsOf, queryType: 'copy', state: 'active', copy: { id: 301, bookId: 10, bookTitle: '深入理解计算机系统', bookAuthor: 'Bryant', location: 'A-1', onLoan: readerActiveCount > 0 }, matchedCount: readerActiveCount > 0 ? 1 : 0, items: readerActiveCount > 0 ? [makeLoanItem(false)] : [] }); } };
        }
        if (url.startsWith('/api/loans?readerId=')) {
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: serverAsOf, queryType: 'reader', state: 'active', reader: makeReader(), totalActiveCount: readerActiveCount, matchedCount: readerActiveCount > 0 ? 1 : 0, items: readerActiveCount > 0 ? [makeLoanItem(false)] : [] }); } };
        }
        if (url === '/api/loans/501/renew' && opts && opts.method === 'POST') {
          renewPostCount += 1;
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: serverAsOf, loanId: 501, previousDueOn: '2026-12-01', newDueOn: '2026-12-31', renewalCount: 1, loan: Object.assign({}, makeLoanItem(false), { dueOn: '2026-12-31', renewalCount: 1 }), reader: makeReader() }); } };
        }
        if (url === '/api/loans/501/return' && opts && opts.method === 'POST') {
          returnPostCount += 1;
          readerActiveCount = 0;
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: serverAsOf, loanId: 501, returnedOn: serverAsOf, loan: makeLoanItem(true), reader: makeReader(), book: makeBook() }); } };
        }
        throw new Error('Unexpected fetch in testRealCirculationUiFlows: ' + url);
      }
    });

    await flushMicrotasks();
    // 1. 切往借还办理 -> 选定读者与书籍 -> 自动生成预览 -> 确认弹窗提交借出（含连击去重 + 跨页标脏）
    harness.clickNav('circulation');
    await flushMicrotasks();
    assert(harness.elements['content-pane'].innerHTML.includes('real-borrow-reader-picker'));

    (harness.getElement('real-borrow-reader-input')._listeners.focus || []).forEach((fn) => fn());
    await flushMicrotasks();
    pickPickerOption0(harness, 'real-borrow-reader-listbox');
    await flushMicrotasks();

    (harness.getElement('real-borrow-book-input')._listeners.focus || []).forEach((fn) => fn());
    await flushMicrotasks();
    pickPickerOption0(harness, 'real-borrow-book-listbox');
    await flushMicrotasks();

    assert(harness.getElement('real-borrow-preview-slot').innerHTML.includes('2026-12-26'), 'Preview must show proposedDueOn');
    assert.strictEqual(harness.getElement('open-real-borrow-confirm-btn').disabled, false);
    harness.clickTarget('open-real-borrow-confirm-btn');
    assert.strictEqual(harness.elements['write-modal-backdrop'].hidden, false);

    // 409 StaleConfirmation 不得静默重试；点击刷新重新拉取最新数据
    nextBorrowMode = 'stale';
    serverAsOf = '2026-11-27';
    harness.clickTarget('circ-modal-submit-btn');
    await flushMicrotasks();
    assert.strictEqual(borrowPostCount, 1);
    assert(harness.elements['write-modal-body'].innerHTML.includes('StaleConfirmation'));
    harness.clickTarget('circ-modal-refresh-stale-btn');
    await flushMicrotasks();
    assert.strictEqual(harness.elements['write-modal-backdrop'].hidden, true);
    assert(harness.getElement('real-borrow-preview-slot').innerHTML.includes('2026-11-27'));
    assert(harness.getElement('real-circ-date-badge').textContent.includes('2026-11-27'));

    // WriteTimeout 不得自动重发 POST，必须进入结果未明提示
    nextBorrowMode = 'timeout';
    harness.clickTarget('open-real-borrow-confirm-btn');
    harness.clickTarget('circ-modal-submit-btn');
    // 连击提交不应再次发出 POST
    harness.clickTarget('circ-modal-submit-btn');
    await new Promise((r) => setTimeout(r, 70));
    assert.strictEqual(borrowPostCount, 2, 'Timeout + double click must only fire 1 new POST');
    assert(harness.elements['write-modal-body'].innerHTML.includes('WriteTimeout'));
    harness.clickTarget('circ-modal-cancel-btn');
    if (pendingBorrowResolve) {
      pendingBorrowResolve({ ok: false, status: 500, async text() { return '{}'; } });
    }

    // 正常借出 + 跨页切回 books / readers 触发自动刷新
    nextBorrowMode = 'ok';
    harness.clickTarget('open-real-borrow-confirm-btn');
    harness.clickTarget('circ-modal-submit-btn');
    await flushMicrotasks();
    assert.strictEqual(borrowPostCount, 3);
    assert(harness.elements['write-modal-title'].textContent.includes('借书成功'));
    harness.clickTarget('circ-modal-done-btn');

    const bookReqBeforeSwitch = bookRequests;
    harness.clickNav('books');
    await flushMicrotasks();
    assert(bookRequests > bookReqBeforeSwitch, 'Returning to books after borrow must refresh dirty books list');

    // 从读者或快捷按钮直跳续借 -> 续借成功 -> 转去还书 -> 还书后展示本笔与整体欠费提示
    harness.clickTarget('jump-renew-101', { 'data-real-jump-renew-reader': '101' });
    await flushMicrotasks();
    assert(harness.getElement('real-renew-list-slot').innerHTML.includes('续借 30 天'));
    harness.clickTarget('renew-btn-501', { 'data-open-real-renew-confirm': '501' });
    harness.clickTarget('circ-modal-submit-btn');
    await flushMicrotasks();
    assert.strictEqual(renewPostCount, 1);
    assert(harness.elements['write-modal-title'].textContent.includes('续借成功'));
    harness.clickTarget('circ-modal-done-btn');

    harness.clickTarget('jump-return-501', { 'data-real-jump-return-loan': '501', 'data-real-jump-return-copy': '301' });
    await flushMicrotasks();
    assert(harness.getElement('real-return-result-slot').innerHTML.includes('open-real-return-confirm-btn'));
    harness.clickTarget('open-real-return-confirm-btn');
    harness.clickTarget('circ-modal-submit-btn');
    await flushMicrotasks();
    assert.strictEqual(returnPostCount, 1);
    assert(harness.elements['write-modal-title'].textContent.includes('还书成功'));
    assert(harness.elements['write-modal-body'].innerHTML.includes('本笔借阅欠费'));
    assert(harness.elements['write-modal-body'].innerHTML.includes('读者整体欠费'));
    harness.clickTarget('circ-modal-done-btn');
    assert(harness.getElement('real-return-notice-slot').innerHTML.includes('已办理归还'));
    assert(harness.getElement('real-return-notice-slot').innerHTML.includes('0.20'));

    const readerReqBeforeSwitch = readerRequests;
    harness.clickNav('readers');
    await flushMicrotasks();
    assert(readerRequests > readerReqBeforeSwitch, 'Switching to readers after circulation write must refresh dirty readers');
  }
}

async function testPickerInputPreservationAndStability() {
  const reader101 = {
    id: 101,
    name: '读者甲',
    contact: { hasPhone: true, phone: '13800000101', phoneLast4: '0101', hasEmail: false, email: '', hasLegacy: false, legacyContact: '' },
    eligibility: { evaluationValid: true, status: 'Ok', maxActiveLoans: 3, activeCount: 1, overdueCount: 0, unpaidFineCents: 0, canBorrow: true }
  };
  const book10 = {
    id: 10,
    categoryId: 2,
    categoryLabel: '计算机',
    title: '书甲',
    author: '作者',
    isbn: '978-audit',
    availability: { total: 1, borrowed: 0, available: 1 },
    stockState: 'Available'
  };
  const copy301 = { id: 301, bookId: 10, onLoan: false, location: 'A1', activeLoanId: null, receivedOn: '2026-10-01', dueOn: null };
  const loan501 = {
    loanId: 501, readerId: 101, readerName: '读者甲', readerHasPhone: true, readerPhoneLast4: '0101',
    copyId: 301, bookId: 10, bookTitle: '书甲', borrowedOn: '2026-11-10', dueOn: '2026-12-10',
    returnedOn: null, displayState: 'Active', daysDelta: 14, renewalCount: 0, maxRenewals: 2, renewals: [],
    fine: { fineValid: true, fineApplicable: false, overdueDays: 0, accruedCents: 0, paidCents: 0, unpaidCents: 0, errorMessage: '' },
    renewal: { evaluationValid: true, eligible: false, status: 'NotYetOpen', renewalCount: 0, maxRenewals: 2, currentDueOn: '2026-12-10', openOn: '2026-11-25', reasonMessage: '未开放' }
  };

  let holdSearchResolve = null;
  const setupHarness = (opts = {}) => runAppHarness({
    protocol: 'http:',
    search: '',
    includeDemoData: true,
    includeHttpAdapter: true,
    includeReadersModule: true,
    includeCirculationModule: true,
    disableAbortController: Boolean(opts.disableAbortController),
    fetchImpl: async (url) => {
      if (url === '/api/health') return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, localDate: '2026-11-26' }); } };
      if (url === '/api/categories') return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, catalog: {}, categories: [] }); } };
      if (url.startsWith('/api/books?')) return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, scopeSummary: {}, items: [book10] }); } };
      if (url === '/api/books/10') return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, book: book10, copies: [copy301] }); } };
      if (url.startsWith('/api/readers?')) {
        if (opts.holdNextReaderSearch) {
          return new Promise((res) => { holdSearchResolve = res; });
        }
        return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: '2026-11-26', items: [reader101], totalReaders: 1, matchedCount: 1 }); } };
      }
      if (url === '/api/readers/101') return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: '2026-11-26', reader: reader101, activeLoans: [loan501] }); } };
      if (url.startsWith('/api/circulation/borrow-preview?')) return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: '2026-11-26', allowed: true, reasonCode: 'Ok', reasonMessage: '可借', proposedBorrowedOn: '2026-11-26', proposedDueOn: '2026-12-26', loanTermDays: 30, reader: reader101, book: book10, copy: copy301 }); } };
      if (url.startsWith('/api/loans?readerId=')) return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: '2026-11-26', queryType: 'reader', state: 'active', reader: reader101, totalActiveCount: 1, matchedCount: 1, items: [loan501] }); } };
      throw new Error('Unexpected fetch: ' + url);
    }
  });

  function installDomDestroyTrap(harness, containerId, childInputId) {
    const container = harness.getElement(containerId);
    let inner = container.innerHTML;
    let rewrites = 0;
    Object.defineProperty(container, 'innerHTML', {
      configurable: true,
      get() { return inner; },
      set(val) {
        inner = val;
        rewrites += 1;
        // 模拟真实 DOM：父容器 innerHTML 被替换会销毁旧 input 节点并生成全新节点
        harness.elements[childInputId] = createFakeElement(childInputId);
      }
    });
    return () => rewrites;
  }

  // 1. 借书读者 / 借书书籍 / 按读者还书 / 续借读者：input 与 compositionstart 均不得替换 contentPane 或挂载容器，保留节点与文字
  for (const scenario of [
    { name: 'borrowReader', nav: () => (h) => h.clickTarget('jr', { 'data-real-jump-borrow-reader': '101' }), pickerId: 'real-borrow-reader-picker', inputId: 'real-borrow-reader-input', clearId: 'real-borrow-reader-clear-btn' },
    { name: 'borrowBook', nav: () => (h) => h.clickTarget('jb', { 'data-real-jump-borrow-book': '10', 'data-real-jump-borrow-copy': '301' }), pickerId: 'real-borrow-book-picker', inputId: 'real-borrow-book-input', clearId: 'real-borrow-book-clear-btn' },
    { name: 'returnReader', nav: () => (h) => { h.clickNav('circulation'); h.clickTarget('ret', { 'data-circ-tab': 'return' }); h.clickTarget('rm', { 'data-real-return-mode': 'byReader' }); }, pickerId: 'real-return-reader-picker', inputId: 'real-return-reader-input', clearId: 'real-return-reader-clear-btn' },
    { name: 'renewReader', nav: () => (h) => h.clickTarget('jrn', { 'data-real-jump-renew-reader': '101' }), pickerId: 'real-renew-reader-picker', inputId: 'real-renew-reader-input', clearId: 'real-renew-reader-clear-btn' }
  ]) {
    for (const evType of ['input', 'compositionstart']) {
      const h = setupHarness();
      await flushMicrotasks();
      scenario.nav()(h);
      await flushMicrotasks();

      const getPaneRewrites = installDomDestroyTrap(h, 'content-pane', scenario.inputId);
      const getPickerRewrites = installDomDestroyTrap(h, scenario.pickerId, scenario.inputId);
      const origInput = h.getElement(scenario.inputId);
      origInput.value = '林清';
      const handlers = origInput._listeners[evType] || [];
      assert(handlers.length > 0, `Missing ${evType} on ${scenario.inputId}`);
      handlers[handlers.length - 1]({ isComposing: evType === 'compositionstart' });
      await flushMicrotasks();

      assert.strictEqual(getPaneRewrites(), 0, `${scenario.name} (${evType}) must NOT rewrite contentPane`);
      assert.strictEqual(getPickerRewrites(), 0, `${scenario.name} (${evType}) must NOT rebuild picker mount`);
      assert.strictEqual(h.document.getElementById(scenario.inputId), origInput, `${scenario.name} (${evType}) must preserve exact input node identity`);
      assert.strictEqual(origInput.value, '林清', `${scenario.name} (${evType}) must preserve typed query text`);
      if (scenario.name === 'borrowReader' || scenario.name === 'borrowBook') {
        assert.strictEqual(h.getElement('open-real-borrow-confirm-btn').disabled, true, 'Editing must invalidate borrow submit');
      }

      // 用户点击「清空」按钮时则应显式清空，同时仍不替换节点
      const clearBtn = h.getElement(scenario.clearId);
      (clearBtn._listeners.click || []).forEach((fn) => fn());
      await flushMicrotasks();
      assert.strictEqual(origInput.value, '', `${scenario.name} clear button must empty input value`);
      assert.strictEqual(h.document.getElementById(scenario.inputId), origInput);
    }
  }

  // 2. 组合输入期间迟到搜索结果与禁用 AbortController：不得重建或恢复旧选择
  const lateIm = setupHarness({ disableAbortController: true, holdNextReaderSearch: true });
  await flushMicrotasks();
  lateIm.clickTarget('jr', { 'data-real-jump-borrow-reader': '101' });
  await flushMicrotasks();
  const lateInput = lateIm.getElement('real-borrow-reader-input');
  lateInput.value = 'pin';
  (lateInput._listeners.compositionstart || []).slice(-1)[0]({ isComposing: true });
  (lateInput._listeners.input || []).slice(-1)[0]({ isComposing: true });
  if (holdSearchResolve) {
    holdSearchResolve({ ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: '2026-11-26', items: [reader101], totalReaders: 1, matchedCount: 1 }); } });
  }
  await flushMicrotasks();
  assert.strictEqual(lateInput.value, 'pin');
  assert.strictEqual(lateIm.getElement('open-real-borrow-confirm-btn').disabled, true);
}

async function testReturnFineAndEligibilitySummaryCases() {
  const cases = [
    {
      name: 'Return clean book while reader still owes ¥1.50 on another loan',
      loanFine: { fineValid: true, fineApplicable: false, overdueDays: 0, accruedCents: 0, paidCents: 0, unpaidCents: 0, errorMessage: '' },
      readerElig: { evaluationValid: true, status: 'HasUnpaidFine', maxActiveLoans: 3, activeCount: 1, overdueCount: 0, unpaidFineCents: 150, canBorrow: false },
      modalIncludes: ['归还记录已写入', '1.50', '仅本笔未产生逾期欠费'],
      modalExcludes: ['无未结清逾期费用', '资格正常'],
      pageIncludes: ['1.50', '请留意读者整体欠费'],
      pageExcludes: ['无未结清逾期费用', '资格正常']
    },
    {
      name: 'Two overdue loans, return one (¥1.00) while reader still owes ¥2.50 & 1 overdue',
      loanFine: { fineValid: true, fineApplicable: true, overdueDays: 10, accruedCents: 100, paidCents: 0, unpaidCents: 100, errorMessage: '' },
      readerElig: { evaluationValid: true, status: 'HasOverdueAndUnpaidFine', maxActiveLoans: 3, activeCount: 1, overdueCount: 1, unpaidFineCents: 250, canBorrow: false },
      modalIncludes: ['1.00', '2.50', '另有 1 册逾期未还'],
      modalExcludes: ['无未结清逾期费用', '资格正常'],
      pageIncludes: ['1.00', '2.50'],
      pageExcludes: ['无未结清逾期费用']
    },
    {
      name: 'All books returned (activeCount=0), unpaid fine ¥1.00 remains',
      loanFine: { fineValid: true, fineApplicable: true, overdueDays: 10, accruedCents: 100, paidCents: 0, unpaidCents: 100, errorMessage: '' },
      readerElig: { evaluationValid: true, status: 'HasUnpaidFine', maxActiveLoans: 3, activeCount: 0, overdueCount: 0, unpaidFineCents: 100, canBorrow: false },
      modalIncludes: ['1.00', '已全部归还', '暂不可借书或续借'],
      modalExcludes: ['无未结清逾期费用', '资格正常'],
      pageIncludes: ['已全部归还', '1.00'],
      pageExcludes: ['无未结清逾期费用']
    },
    {
      name: 'Paid fines earlier (total unpaid ¥0.00), but another overdue book remains (HasOverdue)',
      loanFine: { fineValid: true, fineApplicable: false, overdueDays: 0, accruedCents: 0, paidCents: 0, unpaidCents: 0, errorMessage: '' },
      readerElig: { evaluationValid: true, status: 'HasOverdue', maxActiveLoans: 3, activeCount: 1, overdueCount: 1, unpaidFineCents: 0, canBorrow: false },
      modalIncludes: ['整体欠费虽已结清', '1 册逾期未还', '暂不可借书或续借'],
      modalExcludes: ['资格正常', '可以继续借阅', '无未结清逾期费用'],
      pageIncludes: ['1 册逾期未还', '暂不可借书或续借'],
      pageExcludes: ['资格正常', '无未结清逾期费用']
    },
    {
      name: 'Abnormal InvalidDate evaluation must still show return success + 待核对 (never fake ¥0.00)',
      loanFine: { fineValid: false, fineApplicable: true, overdueDays: null, accruedCents: null, paidCents: null, unpaidCents: null, errorMessage: '未来日期异常' },
      readerElig: { evaluationValid: false, status: 'InvalidDate', maxActiveLoans: 3, activeCount: 0, overdueCount: null, unpaidFineCents: null, canBorrow: false },
      modalIncludes: ['归还记录已写入', '待核对'],
      modalExcludes: ['¥0.00', '无未结清逾期费用', '失败'],
      pageIncludes: ['已办理归还', '待核对'],
      pageExcludes: ['¥0.00', '无未结清逾期费用']
    },
    {
      name: 'Truly clean return with zero debt and Ok status',
      loanFine: { fineValid: true, fineApplicable: false, overdueDays: 0, accruedCents: 0, paidCents: 0, unpaidCents: 0, errorMessage: '' },
      readerElig: { evaluationValid: true, status: 'Ok', maxActiveLoans: 3, activeCount: 0, overdueCount: 0, unpaidFineCents: 0, canBorrow: true },
      modalIncludes: ['归还记录已写入', '¥0.00（本笔无未结清逾期费用）', '无未结清逾期费用', '资格正常'],
      modalExcludes: ['暂无法判定', '借阅受限'],
      pageIncludes: ['已办理归还', '无未结清逾期费用', '资格正常'],
      pageExcludes: ['借阅受限']
    }
  ];

  for (const c of cases) {
    const reader = {
      id: 101,
      name: '读者甲',
      contact: { hasPhone: true, phone: '13800000101', phoneLast4: '0101', hasEmail: false, email: '', hasLegacy: false, legacyContact: '' },
      eligibility: c.readerElig
    };
    const book = { id: 10, categoryId: 2, title: '书甲', author: 'A', availability: { total: 1, borrowed: 1, available: 0 }, stockState: 'AllBorrowed' };
    const preLoan = {
      loanId: 501, readerId: 101, readerName: '读者甲', readerHasPhone: true, readerPhoneLast4: '0101',
      copyId: 301, bookId: 10, bookTitle: '书甲', borrowedOn: '2026-11-10', dueOn: '2026-12-10',
      returnedOn: null, displayState: 'Active', renewalCount: 0, maxRenewals: 2, renewals: [],
      fine: c.loanFine,
      renewal: { evaluationValid: false, eligible: false, status: 'InvalidDate', renewalCount: 0, maxRenewals: 2 }
    };
    const postLoan = Object.assign({}, preLoan, { returnedOn: '2026-11-26', displayState: 'Returned' });

    const h = runAppHarness({
      protocol: 'http:',
      search: '',
      includeDemoData: false,
      includeHttpAdapter: true,
      includeReadersModule: true,
      includeCirculationModule: true,
      fetchImpl: async (url, opts) => {
        if (url === '/api/health') return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, localDate: '2026-11-26' }); } };
        if (url === '/api/categories') return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, catalog: {}, categories: [] }); } };
        if (url.startsWith('/api/books?')) return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, scopeSummary: {}, items: [book] }); } };
        if (url === '/api/loans/501' && (!opts || opts.method === 'GET')) return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: '2026-11-26', loan: preLoan, reader, book }); } };
        if (url === '/api/loans/501/return' && opts && opts.method === 'POST') return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: '2026-11-26', loanId: 501, returnedOn: '2026-11-26', loan: postLoan, reader, book }); } };
        throw new Error('Unexpected fetch in testReturnFine: ' + url);
      }
    });
    await flushMicrotasks();
    h.clickTarget('ret-jump', { 'data-real-jump-return-loan': '501' });
    await flushMicrotasks();
    h.clickTarget('open-real-return-confirm-btn');
    h.clickTarget('circ-modal-submit-btn');
    await flushMicrotasks();

    const modalTitle = h.elements['write-modal-title'].textContent;
    const modalBody = h.elements['write-modal-body'].innerHTML;
    assert(modalTitle.includes('还书成功'), `${c.name}: modalTitle should show 还书成功, got ${modalTitle}`);
    for (const s of c.modalIncludes) {
      assert(modalBody.includes(s), `${c.name}: modal must include "${s}"`);
    }
    for (const s of c.modalExcludes) {
      assert(!modalBody.includes(s), `${c.name}: modal must NOT include "${s}"`);
    }

    h.clickTarget('circ-modal-done-btn');
    const noticeHtml = h.getElement('real-return-notice-slot').innerHTML;
    for (const s of c.pageIncludes) {
      assert(noticeHtml.includes(s), `${c.name}: page notice must include "${s}"`);
    }
    for (const s of c.pageExcludes) {
      assert(!noticeHtml.includes(s), `${c.name}: page notice must NOT include "${s}"`);
    }
  }
}

async function testReturnLookupContextInvalidation() {
  const readerA = { id: 101, name: '读者甲', contact: { hasPhone: true, phoneLast4: '0101' }, eligibility: { evaluationValid: true, status: 'Ok', maxActiveLoans: 3, activeCount: 1, overdueCount: 0, unpaidFineCents: 0, canBorrow: true } };
  const readerB = { id: 102, name: '读者乙', contact: { hasPhone: true, phoneLast4: '0102' }, eligibility: { evaluationValid: true, status: 'Ok', maxActiveLoans: 3, activeCount: 1, overdueCount: 0, unpaidFineCents: 0, canBorrow: true } };
  const book = { id: 10, categoryId: 2, title: '书甲', author: 'A', availability: { total: 1, borrowed: 1, available: 0 }, stockState: 'AllBorrowed' };
  const loan501 = {
    loanId: 501, readerId: 101, readerName: '读者甲', readerHasPhone: true, readerPhoneLast4: '0101',
    copyId: 301, bookId: 10, bookTitle: '书甲', borrowedOn: '2026-11-10', dueOn: '2026-12-10',
    returnedOn: null, displayState: 'Active', renewalCount: 0, maxRenewals: 2, renewals: [],
    fine: { fineValid: true, fineApplicable: false, overdueDays: 0, accruedCents: 0, paidCents: 0, unpaidCents: 0 },
    renewal: { evaluationValid: true, eligible: false, status: 'NotYetOpen', renewalCount: 0, maxRenewals: 2 }
  };
  const loan602 = Object.assign({}, loan501, { loanId: 602, readerId: 102, readerName: '读者乙', copyId: 302, bookTitle: '读者乙的书' });

  for (const disableAbortController of [false, true]) {
    let releaseLoan501 = null;
    let rejectLoan501 = null;
    let releaseReaderA = null;
    const h = runAppHarness({
      protocol: 'http:',
      search: '',
      includeDemoData: true,
      includeHttpAdapter: true,
      includeReadersModule: true,
      includeCirculationModule: true,
      disableAbortController,
      fetchImpl: async (url) => {
        if (url === '/api/health') return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, localDate: '2026-11-26' }); } };
        if (url === '/api/categories') return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, catalog: {}, categories: [] }); } };
        if (url.startsWith('/api/books?')) return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, scopeSummary: {}, items: [] }); } };
        if (url === '/api/loans/501') {
          return new Promise((res, rej) => { releaseLoan501 = res; rejectLoan501 = rej; });
        }
        if (url.startsWith('/api/loans?copyId=301')) {
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: '2026-11-26', queryType: 'copy', state: 'active', copy: { id: 301, bookId: 10, bookTitle: '书甲', onLoan: true }, matchedCount: 1, items: [loan501] }); } };
        }
        if (url.startsWith('/api/loans?readerId=101')) {
          return new Promise((res) => { releaseReaderA = res; });
        }
        if (url.startsWith('/api/loans?readerId=102')) {
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: '2026-11-26', queryType: 'reader', state: 'active', reader: readerB, totalActiveCount: 1, matchedCount: 1, items: [loan602] }); } };
        }
        if (url.startsWith('/api/readers?')) {
          return { ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: '2026-11-26', items: [readerA, readerB], totalReaders: 2, matchedCount: 2 }); } };
        }
        throw new Error('Unexpected fetch in testReturnContext: ' + url);
      }
    });
    await flushMicrotasks();

    // 1. 延迟成功：byLoan 501 未返回前切至 byReader，后到响应不得显示也不得留下可点确认按钮
    h.clickTarget('ret-501', { 'data-real-jump-return-loan': '501' });
    h.clickTarget('mode-reader', { 'data-real-return-mode': 'byReader' });
    releaseLoan501({ ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: '2026-11-26', loan: loan501, reader: readerA, book }); } });
    await flushMicrotasks();
    assert(!h.getElement('real-return-result-slot').innerHTML.includes('open-real-return-confirm-btn'));
    assert.strictEqual(h.sandbox.document.getElementById('real-return-reader-input').id, 'real-return-reader-input');

    // 2. 快速切到读者 A 后立刻改选读者 B：迟到的 A 结果不得覆盖 B（且不重建 picker）
    const rList = h.getElement('real-return-reader-listbox');
    (h.getElement('real-return-reader-input')._listeners.focus || []).slice(-1)[0]();
    await flushMicrotasks();
    const clickIdx = (idx) => {
      const opt = createFakeElement('');
      opt.setAttribute('data-picker-index', String(idx));
      opt.closest = (s) => (s === '[data-picker-index]' ? opt : null);
      (rList._listeners.mousedown || []).slice(-1)[0]({ target: opt, preventDefault() {} });
    };
    clickIdx(0); // readerA (101, delayed)
    (h.getElement('real-return-reader-input')._listeners.focus || []).slice(-1)[0]();
    await flushMicrotasks();
    clickIdx(1); // readerB (102, resolves immediately)
    await flushMicrotasks();
    assert(h.getElement('real-return-result-slot').innerHTML.includes('读者乙的书'));
    releaseReaderA({ ok: true, status: 200, async text() { return JSON.stringify({ ok: true, asOf: '2026-11-26', queryType: 'reader', state: 'active', reader: readerA, totalActiveCount: 1, matchedCount: 1, items: [loan501] }); } });
    await flushMicrotasks();
    assert(h.getElement('real-return-result-slot').innerHTML.includes('读者乙的书'), 'Late reader A response must not overwrite reader B');
    assert(!h.getElement('real-return-result-slot').innerHTML.includes('501'));

    // 3. 切回 byCopy 查询 #301 成功后修改编号为 "302"（不点提交）：旧 501 必须立刻失效且不可归还，输入框保留 "302"
    h.clickTarget('mode-copy', { 'data-real-return-mode': 'byCopy' });
    const qInput = h.getElement('real-return-query-input');
    qInput.value = '301';
    (qInput._listeners.input || []).slice(-1)[0]({ isComposing: false });
    h.submitForm('real-return-lookup-form');
    await flushMicrotasks();
    assert(h.getElement('real-return-result-slot').innerHTML.includes('open-real-return-confirm-btn'));

    qInput.value = '302';
    (qInput._listeners.input || []).slice(-1)[0]({ isComposing: false });
    await flushMicrotasks();
    assert.strictEqual(qInput.value, '302');
    assert.strictEqual(h.document.getElementById('real-return-query-input'), qInput);
    assert(!h.getElement('real-return-result-slot').innerHTML.includes('open-real-return-confirm-btn'), 'Editing query must invalidate old loan result');

    // 4. byLoan 延迟失败（如 404/网络错）在切回 byReader 后才到达：绝不覆盖当前页面报错
    h.clickTarget('mode-loan', { 'data-real-return-mode': 'byLoan' });
    h.getElement('real-return-query-input').value = '501';
    (h.getElement('real-return-query-input')._listeners.input || []).slice(-1)[0]({ isComposing: false });
    h.submitForm('real-return-lookup-form');
    h.clickTarget('mode-reader-2', { 'data-real-return-mode': 'byReader' });
    rejectLoan501(new TypeError('late error'));
    await flushMicrotasks();
    assert(!h.getElement('real-return-result-slot').innerHTML.includes('NetworkError'), 'Late lookup error after mode change must be dropped');
  }
}

async function testHttpFinesAdapterUnit() {
  let nextFetchImpl = null;
  let activeTimers = 0;

  const sandbox = vm.createContext({
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    AbortController,
    setTimeout(fn, ms) {
      activeTimers += 1;
      const t = setTimeout(() => {
        activeTimers = Math.max(0, activeTimers - 1);
        fn();
      }, ms);
      t._counted = true;
      return t;
    },
    clearTimeout(t) {
      if (t && t._counted) {
        activeTimers = Math.max(0, activeTimers - 1);
        t._counted = false;
      }
      return clearTimeout(t);
    },
    fetch(url, opts) {
      return nextFetchImpl(url, opts);
    }
  });
  sandbox.window = sandbox;
  loadScriptIntoSandbox(sandbox, 'http-data-access.js');
  const httpApi = sandbox.LibraryHttpDataAccess;

  // 1) 十进制字符串金额格式化与 > 2^53 整数精度无损保留
  assert.strictEqual(httpApi.normalizeCentsString('0'), '0');
  assert.strictEqual(httpApi.normalizeCentsString('00030'), '30');
  assert.strictEqual(httpApi.normalizeCentsString('900719925474099305'), '900719925474099305');
  assert.strictEqual(httpApi.normalizeCentsString('-1'), null);
  assert.strictEqual(httpApi.normalizeCentsString('1.5'), null);
  assert.strictEqual(httpApi.formatCentsStringYuan('0'), '¥0.00');
  assert.strictEqual(httpApi.formatCentsStringYuan('5'), '¥0.05');
  assert.strictEqual(httpApi.formatCentsStringYuan('130'), '¥1.30');
  assert.strictEqual(httpApi.formatCentsStringYuan('900719925474099305'), '¥9007199254740993.05');
  assert.strictEqual(httpApi.formatYuan('900719925474099305'), '¥9007199254740993.05');
  assert.strictEqual(httpApi.compareCentsStrings('900719925474099305', '900719925474099304'), 1);
  assert.strictEqual(httpApi.compareCentsStrings('30', '200'), -1);

  // 2) > 2^53 读者费用读取与全额缴费提交（POST 字段原样保留 900719925474099305）
  nextFetchImpl = async (url) => {
    assert.strictEqual(url, '/api/readers/88/fines');
    return makeOkJsonResponse({
      ok: true,
      asOf: '2026-11-26',
      evaluationValid: true,
      calculationStatus: 'Ok',
      canSettle: true,
      reader: {
        id: 88,
        name: '超高额精度测试',
        contact: { hasPhone: true, phone: '13800008888', phoneLast4: '8888', hasEmail: false, email: '', hasLegacy: false, legacyContact: '' },
        eligibility: { evaluationValid: true, status: 'HasUnpaidFine', maxActiveLoans: 3, activeCount: 0, overdueCount: 0, unpaidFineCents: 900719925474099200, canBorrow: false }
      },
      summary: {
        overdueLoanCount: 0,
        totalAccruedCents: '900719925474099305',
        totalPaidCents: '0',
        totalUnpaidCents: '900719925474099305'
      },
      items: [{
        loanId: 500, copyId: 600, bookId: 7, bookTitle: '超精度图灵书', dueOn: '2026-02-01', returnedOn: '2026-11-20',
        fineApplicable: true, overdueCurrently: false, fineStatus: 'ReturnedUnpaid', overdueDays: 99,
        accruedCents: '900719925474099305', paidCents: '0', unpaidCents: '900719925474099305'
      }],
      payments: []
    });
  };
  const bigDetail = await httpApi.getReaderFines(88);
  assert.strictEqual(bigDetail.summary.totalUnpaidCentsStr, '900719925474099305');
  assert.strictEqual(bigDetail.summary.totalUnpaidYuan, '¥9007199254740993.05');
  assert.strictEqual(bigDetail.items[0].unpaidCentsStr, '900719925474099305');

  nextFetchImpl = async (url, opts) => {
    assert.strictEqual(url, '/api/readers/88/payments');
    assert.strictEqual(opts.method, 'POST');
    assert(opts.body.includes('expectedTotalUnpaidCents=900719925474099305'), 'Must preserve >2^53 digits in POST');
    return makeOkJsonResponse({
      ok: true,
      asOf: '2026-11-26',
      paymentId: 12,
      paidOn: '2026-11-26',
      totalCents: '900719925474099305',
      payment: {
        paymentId: 12, readerId: 88, paidOn: '2026-11-26', totalCents: '900719925474099305',
        allocations: [{ loanId: 500, amountCents: '900719925474099305' }]
      },
      fineSummary: { evaluationValid: true, calculationStatus: 'Ok', overdueLoanCount: 0, totalAccruedCents: '900719925474099305', totalPaidCents: '900719925474099305', totalUnpaidCents: '0' },
      reader: { id: 88, name: '超高额精度测试', contact: { hasPhone: true, phone: '13800008888', phoneLast4: '8888' }, eligibility: { evaluationValid: true, status: 'Ok', maxActiveLoans: 3, activeCount: 0, overdueCount: 0, unpaidFineCents: 0, canBorrow: true } }
    }, 201);
  };
  const settled = await httpApi.settleReaderFines(88, {
    expectedAsOf: '2026-11-26',
    expectedTotalUnpaidCents: '900719925474099305'
  });
  assert.strictEqual(settled.totalCentsStr, '900719925474099305');
  assert.strictEqual(settled.totalYuan, '¥9007199254740993.05');

  // 3) InvalidDate / Overflow 映射到 null 与暂无法判定；WriteTimeout 永不重发
  nextFetchImpl = async () => makeOkJsonResponse({
    ok: true,
    asOf: '2026-11-26',
    evaluationValid: false,
    calculationStatus: 'Overflow',
    errorMessage: '金额溢出',
    canSettle: false,
    reader: { id: 99, name: '溢出读者', contact: { hasPhone: true, phone: '13800009999' }, eligibility: { evaluationValid: false, status: 'InvalidDate' } },
    summary: { overdueLoanCount: 0, totalAccruedCents: null, totalPaidCents: null, totalUnpaidCents: null },
    items: [],
    payments: []
  });
  const ovRes = await httpApi.getReaderFines(99);
  assert.strictEqual(ovRes.evaluationValid, false);
  assert.strictEqual(ovRes.calculationStatus, 'Overflow');
  assert.strictEqual(ovRes.canSettle, false);
  assert.strictEqual(ovRes.summary.totalUnpaidCentsStr, null);

  let postAttempts = 0;
  nextFetchImpl = () => {
    postAttempts += 1;
    return new Promise(() => {});
  };
  await assert.rejects(
    () => httpApi.settleReaderFines(88, { expectedAsOf: '2026-11-26', expectedTotalUnpaidCents: '10' }, { timeoutMs: 25 }),
    (e) => e.code === 'WriteTimeout' && e.isAmbiguousOutcome === true
  );
  assert.strictEqual(postAttempts, 1);
  assert.strictEqual(activeTimers, 0);
}

async function testRealFinesUiFlows() {
  function pickPickerOptionAt(harness, listId, idx) {
    const listEl = harness.getElement(listId);
    const optEl = createFakeElement('');
    optEl.setAttribute('data-picker-index', String(idx));
    optEl.closest = (sel) => (sel === '[data-picker-index]' ? optEl : null);
    const handlers = listEl._listeners.mousedown || [];
    if (handlers.length > 0) {
      handlers[handlers.length - 1]({ target: optEl, preventDefault() {} });
    }
  }

  let serverAsOf = '2026-11-26';
  let settleMode = 'ok'; // 'ok' | 'stale' | 'timeout'
  let nextPostId = 1;
  let settlePostCount = 0;
  let readerDetailGetCount = 0;
  let circRefreshCount = 0;
  let failNextRefreshAfterSettle = false;
  let reader202Paid = false;
  let reader101Status = 'HasOverdueAndUnpaidFine'; // settle -> 'HasOverdue'
  let reader101PaidCents = '0';
  let reader101UnpaidCents = '130';
  let payments101 = [];

  const reader101Base = {
    id: 101,
    name: '陈同名',
    contact: { hasPhone: true, phone: '13800001111', phoneLast4: '1111', hasEmail: false, email: '', hasLegacy: false, legacyContact: '' }
  };
  const reader102SameName = {
    id: 102,
    name: '陈同名',
    contact: { hasPhone: true, phone: '13800002222', phoneLast4: '2222', hasEmail: false, email: '', hasLegacy: false, legacyContact: '' },
    eligibility: { evaluationValid: true, status: 'LimitReached', maxActiveLoans: 3, activeCount: 3, overdueCount: 0, unpaidFineCents: 0, canBorrow: false }
  };
  const reader103Big = {
    id: 103,
    name: '陈大额',
    contact: { hasPhone: true, phone: '13800003333', phoneLast4: '3333', hasEmail: false, email: '', hasLegacy: false, legacyContact: '' },
    eligibility: { evaluationValid: true, status: 'HasUnpaidFine', maxActiveLoans: 3, activeCount: 0, overdueCount: 0, unpaidFineCents: 900719925474099200, canBorrow: false }
  };
  const reader104Invalid = {
    id: 104,
    name: '陈异常日',
    contact: { hasPhone: true, phone: '13800004444', phoneLast4: '4444', hasEmail: false, email: '', hasLegacy: false, legacyContact: '' },
    eligibility: { evaluationValid: false, status: 'InvalidDate', maxActiveLoans: 3, activeCount: 0, overdueCount: null, unpaidFineCents: null, canBorrow: false }
  };

  function make101FinesPayload() {
    return {
      ok: true,
      asOf: serverAsOf,
      evaluationValid: true,
      calculationStatus: 'Ok',
      canSettle: reader101UnpaidCents !== '0',
      reader: Object.assign({}, reader101Base, {
        eligibility: {
          evaluationValid: true,
          status: reader101Status,
          maxActiveLoans: 3,
          activeCount: 1,
          overdueCount: 1,
          unpaidFineCents: Number(reader101UnpaidCents),
          canBorrow: false
        }
      }),
      summary: {
        overdueLoanCount: 1,
        totalAccruedCents: '130',
        totalPaidCents: reader101PaidCents,
        totalUnpaidCents: reader101UnpaidCents
      },
      items: [
        {
          loanId: 201, copyId: 301, bookId: 10, bookTitle: '在借逾期书', dueOn: '2026-11-16', returnedOn: null,
          fineApplicable: true, overdueCurrently: true, fineStatus: reader101UnpaidCents === '0' ? 'Settled' : 'AccruingUnpaid',
          overdueDays: 10, accruedCents: '100', paidCents: reader101UnpaidCents === '0' ? '100' : '0', unpaidCents: reader101UnpaidCents === '0' ? '0' : '100'
        },
        {
          loanId: 202, copyId: 302, bookId: 11, bookTitle: '已还欠费书', dueOn: '2026-11-19', returnedOn: '2026-11-22',
          fineApplicable: true, overdueCurrently: false, fineStatus: reader101UnpaidCents === '0' ? 'Settled' : 'ReturnedUnpaid',
          overdueDays: 3, accruedCents: '30', paidCents: reader101UnpaidCents === '0' ? '30' : '0', unpaidCents: reader101UnpaidCents === '0' ? '0' : '30'
        }
      ],
      payments: payments101
    };
  }

  const harness = runAppHarness({
    protocol: 'http:',
    search: '',
    includeDemoData: true,
    includeHttpAdapter: true,
    includeReadersModule: true,
    includeCirculationModule: true,
    includeFeesModule: true,
    writeTimeoutMs: 40,
    fetchImpl: async (url, opts) => {
      if (url === '/api/health') {
        return makeOkJsonResponse({ ok: true, phase: 'phase12g', mode: 'local-workbench', localDate: serverAsOf });
      }
      if (url === '/api/categories') {
        return makeOkJsonResponse({ ok: true, catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 }, categories: [] });
      }
      if (url.startsWith('/api/books?')) {
        return makeOkJsonResponse({ ok: true, scopeCategoryId: 0, scopeName: '全部', keyword: '', scopeSummary: { bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 }, matchedCount: 0, items: [] });
      }
      if (url.startsWith('/api/readers?')) {
        return makeOkJsonResponse({
          ok: true, asOf: serverAsOf, keyword: '', filter: 'all', totalReaders: 4, matchedCount: 4,
          items: [
            Object.assign({}, reader101Base, { eligibility: { evaluationValid: true, status: reader101Status, maxActiveLoans: 3, activeCount: 1, overdueCount: 1, unpaidFineCents: Number(reader101UnpaidCents), canBorrow: false } }),
            reader102SameName,
            reader103Big,
            reader104Invalid
          ]
        });
      }
      if (url === '/api/readers/101') {
        readerDetailGetCount += 1;
        return makeOkJsonResponse({ ok: true, asOf: serverAsOf, reader: make101FinesPayload().reader, activeLoans: [] });
      }
      if (url.startsWith('/api/loans?readerId=101')) {
        circRefreshCount += 1;
        return makeOkJsonResponse({ ok: true, asOf: serverAsOf, queryType: 'reader', state: 'active', reader: make101FinesPayload().reader, totalActiveCount: 1, matchedCount: 1, items: [] });
      }
      if (url === '/api/fines/unpaid') {
        return makeOkJsonResponse({
          ok: true,
          asOf: serverAsOf,
          evaluationValid: true,
          calculationStatus: 'Ok',
          unpaidReaderCount: reader101UnpaidCents === '0' ? 1 : 2,
          totalUnpaidCents: reader101UnpaidCents === '0' ? '900719925474099305' : '900719925474099435',
          items: reader101UnpaidCents === '0'
            ? [{ readerId: 103, readerName: '陈大额', hasPhone: true, phone: '13800003333', phoneLast4: '3333', overdueCount: 0, unpaidCents: '900719925474099305' }]
            : [
                { readerId: 103, readerName: '陈大额', hasPhone: true, phone: '13800003333', phoneLast4: '3333', overdueCount: 0, unpaidCents: '900719925474099305' },
                { readerId: 101, readerName: '陈同名', hasPhone: true, phone: '13800001111', phoneLast4: '1111', overdueCount: 1, unpaidCents: reader101UnpaidCents }
              ]
        });
      }
      if (url === '/api/readers/101/fines') {
        if (failNextRefreshAfterSettle) {
          failNextRefreshAfterSettle = false;
          throw new TypeError('refresh network glitch');
        }
        return makeOkJsonResponse(make101FinesPayload());
      }
      if (url === '/api/readers/102/fines') {
        return makeOkJsonResponse({
          ok: true, asOf: serverAsOf, evaluationValid: true, calculationStatus: 'Ok', canSettle: false,
          reader: reader102SameName,
          summary: { overdueLoanCount: 0, totalAccruedCents: '60', totalPaidCents: '60', totalUnpaidCents: '0' },
          items: [],
          payments: []
        });
      }
      if (url === '/api/readers/103/fines') {
        return makeOkJsonResponse({
          ok: true, asOf: serverAsOf, evaluationValid: true, calculationStatus: 'Ok', canSettle: !reader202Paid,
          reader: reader103Big,
          summary: { overdueLoanCount: 0, totalAccruedCents: '900719925474099305', totalPaidCents: reader202Paid ? '900719925474099305' : '0', totalUnpaidCents: reader202Paid ? '0' : '900719925474099305' },
          items: [{ loanId: 500, copyId: 600, bookId: 7, bookTitle: '大额精准书', dueOn: '2026-01-01', returnedOn: '2026-02-01', fineApplicable: true, overdueCurrently: false, fineStatus: reader202Paid ? 'Settled' : 'ReturnedUnpaid', overdueDays: 1, accruedCents: '900719925474099305', paidCents: reader202Paid ? '900719925474099305' : '0', unpaidCents: reader202Paid ? '0' : '900719925474099305' }],
          payments: []
        });
      }
      if (url === '/api/readers/104/fines') {
        return makeOkJsonResponse({
          ok: true, asOf: serverAsOf, evaluationValid: false, calculationStatus: 'InvalidDate', errorMessage: '存在晚于今日的缴费',
          canSettle: false, reader: reader104Invalid,
          summary: { overdueLoanCount: 0, totalAccruedCents: null, totalPaidCents: null, totalUnpaidCents: null },
          items: [], payments: []
        });
      }
      if (url === '/api/readers/101/payments' && opts && opts.method === 'POST') {
        settlePostCount += 1;
        if (settleMode === 'timeout') {
          return new Promise(() => {});
        }
        if (settleMode === 'stale') {
          return { ok: false, status: 409, async text() { return JSON.stringify({ ok: false, error: { code: 'StaleConfirmation', message: '跨日变化' } }); } };
        }
        reader101Status = 'HasOverdue';
        reader101PaidCents = '130';
        reader101UnpaidCents = '0';
        const pRec = { paymentId: nextPostId++, readerId: 101, paidOn: serverAsOf, totalCents: '130', allocations: [{ loanId: 201, amountCents: '100' }, { loanId: 202, amountCents: '30' }] };
        payments101 = [pRec];
        return makeOkJsonResponse({
          ok: true,
          asOf: serverAsOf,
          paymentId: pRec.paymentId,
          paidOn: serverAsOf,
          totalCents: '130',
          payment: pRec,
          fineSummary: { evaluationValid: true, calculationStatus: 'Ok', overdueLoanCount: 1, totalAccruedCents: '130', totalPaidCents: '130', totalUnpaidCents: '0' },
          reader: make101FinesPayload().reader
        }, 201);
      }
      if (url.startsWith('/api/statistics?')) {
        return makeOkJsonResponse({
          ok: true,
          asOf: serverAsOf,
          activeOverview: { evaluationValid: true, status: 'Ok', asOf: serverAsOf, overdueOnly: false, summary: { activeLoanCount: 1, activeReaderCount: 1, overdueLoanCount: 1, overdueReaderCount: 1 }, matchedCount: 1, items: [], overdueContacts: [] },
          ranking: { evaluationValid: true, status: 'Ok', asOf: serverAsOf, scope: 'allTime', rangeStart: null, rangeEnd: serverAsOf, matchedBookCount: 0, totalBorrowCount: 0, items: [] }
        });
      }
      throw new Error('Unexpected fetch in testRealFinesUiFlows: ' + url);
    }
  });

  await flushMicrotasks();

  // 1) 切到费用页 -> 默认无强选读者；切换到「全库欠费名单」展示 2 人（含 >2^53）
  harness.clickNav('fees');
  await flushMicrotasks();
  assert(harness.elements['content-pane'].innerHTML.includes('real-fee-reader-picker'));
  harness.clickTarget('tab-unpaid', { 'data-fee-tab': 'unpaid' });
  await flushMicrotasks();
  const unpaidHtml = harness.elements['content-pane'].innerHTML + harness.getElement('real-fee-unpaid-slot').innerHTML;
  assert(unpaidHtml.includes('¥9007199254740993.05'), 'Unpaid overview must preserve >2^53 precision');
  assert(unpaidHtml.includes('陈同名'));

  // 2) 点击 >2^53 欠费读者 -> 跳转到明细 Tab，完整展示 ¥9007199254740993.05
  harness.clickTarget('pick-103', { 'data-fee-select-unpaid-reader': '103' });
  await flushMicrotasks();
  assert(harness.getElement('real-fee-detail-slot').innerHTML.includes('¥9007199254740993.05'));
  assert(harness.getElement('real-fee-detail-slot').innerHTML.includes('open-real-settle-confirm-btn'));

  // 3) 中文输入组合期间 DOM 节点稳定性 + 同名读者用 #编号 与尾号区分
  const pickerInput = harness.getElement('real-fee-reader-input');
  let inputRebuilds = 0;
  const origPicker = harness.getElement('real-fee-reader-picker');
  const desc = Object.getOwnPropertyDescriptor(origPicker, 'innerHTML') || {};
  let pickerHtml = origPicker.innerHTML;
  Object.defineProperty(origPicker, 'innerHTML', {
    configurable: true,
    get() { return pickerHtml; },
    set(v) { pickerHtml = v; inputRebuilds += 1; }
  });
  pickerInput.value = 'chen';
  (pickerInput._listeners.compositionstart || []).forEach((fn) => fn());
  (pickerInput._listeners.input || []).forEach((fn) => fn({ isComposing: true }));
  pickerInput.value = '陈';
  (pickerInput._listeners.compositionend || []).forEach((fn) => fn());
  await flushMicrotasks();
  assert.strictEqual(inputRebuilds, 0, 'IME typing on fees reader picker must never rebuild input DOM');
  assert.strictEqual(harness.document.getElementById('real-fee-reader-input'), pickerInput);
  const lbHtml = harness.getElement('real-fee-reader-listbox').innerHTML;
  assert(lbHtml.includes('#101') && lbHtml.includes('尾号 1111') && lbHtml.includes('#102') && lbHtml.includes('尾号 2222'),
    'Same-name readers in fee picker must show #id and phone last4');

  // 4) InvalidDate 读者显示「暂无法核算／待核对」且禁止登记缴费
  pickPickerOptionAt(harness, 'real-fee-reader-listbox', 3); // #104 InvalidDate
  await flushMicrotasks();
  assert(harness.getElement('real-fee-detail-slot').innerHTML.includes('暂无法核算'));
  assert(!harness.getElement('real-fee-detail-slot').innerHTML.includes('open-real-settle-confirm-btn'));

  // 5) 选中 #101（130 分） -> 弹出确认窗口：含「演示二维码，不可付款」，点 QR 与取消均不发 POST
  (pickerInput._listeners.focus || []).forEach((fn) => fn());
  await flushMicrotasks();
  pickPickerOptionAt(harness, 'real-fee-reader-listbox', 0); // #101
  await flushMicrotasks();
  harness.clickTarget('open-real-settle-confirm-btn');
  assert.strictEqual(harness.elements['write-modal-backdrop'].hidden, false);
  assert(harness.elements['write-modal-body'].innerHTML.includes('演示二维码，不可付款'));
  harness.clickTarget('real-fee-demo-qr-card');
  harness.clickTarget('fee-modal-cancel-btn');
  await flushMicrotasks();
  assert.strictEqual(settlePostCount, 0, 'Clicking QR or cancel must fire 0 POSTs');

  // 6) 409 StaleConfirmation -> 点击刷新再核对；WriteTimeout + 连击仅发 1 次 POST
  settleMode = 'stale';
  serverAsOf = '2026-11-27';
  harness.clickTarget('open-real-settle-confirm-btn');
  harness.clickTarget('fee-modal-submit-btn');
  await flushMicrotasks();
  assert.strictEqual(settlePostCount, 1);
  assert(harness.elements['write-modal-body'].innerHTML.includes('StaleConfirmation'));
  harness.clickTarget('fee-modal-refresh-stale-btn');
  await flushMicrotasks();
  assert.strictEqual(harness.elements['write-modal-backdrop'].hidden, true);
  assert(harness.getElement('real-fee-date-badge').textContent.includes('2026-11-27'));

  settleMode = 'timeout';
  harness.clickTarget('open-real-settle-confirm-btn');
  harness.clickTarget('fee-modal-submit-btn');
  harness.clickTarget('fee-modal-submit-btn');
  await new Promise((r) => setTimeout(r, 70));
  assert.strictEqual(settlePostCount, 2, 'Timeout + double click must fire only 1 POST');
  assert(harness.elements['write-modal-body'].innerHTML.includes('WriteTimeout'));
  harness.clickTarget('fee-modal-cancel-btn');

  // 7) 正常结算 + 刷新失败降级警告（仍保留 paymentId 收据与 HasOverdue 资格提示）
  settleMode = 'ok';
  failNextRefreshAfterSettle = true;
  harness.clickTarget('open-real-settle-confirm-btn');
  harness.clickTarget('fee-modal-submit-btn');
  await flushMicrotasks();
  assert.strictEqual(settlePostCount, 3);
  assert(harness.elements['write-modal-title'].textContent.includes('#1'));
  assert(harness.elements['write-modal-body'].innerHTML.includes('已结清截至今日费用 · 仍有 1 册逾期未还'));
  assert(harness.elements['write-modal-body'].innerHTML.includes('但后续刷新账单失败'));
  harness.clickTarget('fee-modal-done-btn');

  // 7b) 验证 Ok / LimitReached / InvalidDate 结算后资格文案渲染
  for (const [label, status, activeCount, expectedPhrase] of [
    ['Ok', 'Ok', 0, '已结清且无逾期未还／未借满（资格已恢复）'],
    ['LimitReached', 'LimitReached', 3, '费用已结清且无逾期 · 当前已借满上限']
  ]) {
    const modH = runAppHarness({
      protocol: 'http:',
      search: '',
      includeDemoData: true,
      includeHttpAdapter: true,
      includeReadersModule: true,
      includeCirculationModule: true,
      includeFeesModule: true,
      fetchImpl: async (url, opts) => {
        if (url === '/api/health') return makeOkJsonResponse({ ok: true, phase: 'phase12g', mode: 'local-workbench', localDate: '2026-11-26' });
        if (url === '/api/categories') return makeOkJsonResponse({ ok: true, catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, categories: [] });
        if (url.startsWith('/api/books?')) return makeOkJsonResponse({ ok: true, scopeCategoryId: 0, scopeName: '全部', keyword: '', scopeSummary: { bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0 }, matchedCount: 0, items: [] });
        if (url === '/api/fines/unpaid') return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', evaluationValid: true, calculationStatus: 'Ok', unpaidReaderCount: 1, totalUnpaidCents: '20', items: [{ readerId: 77, readerName: label, hasPhone: true, phone: '13800000077', overdueCount: 0, unpaidCents: '20' }] });
        if (url === '/api/readers/77/fines') return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', evaluationValid: true, calculationStatus: 'Ok', canSettle: true, reader: { id: 77, name: label, contact: { hasPhone: true, phone: '13800000077', phoneLast4: '0077' }, eligibility: { evaluationValid: true, status: 'HasUnpaidFine', maxActiveLoans: 3, activeCount, overdueCount: 0, unpaidFineCents: 20, canBorrow: false } }, summary: { overdueLoanCount: 0, totalAccruedCents: '20', totalPaidCents: '0', totalUnpaidCents: '20' }, items: [{ loanId: 901, copyId: 901, bookId: 1, bookTitle: 'B', dueOn: '2026-11-20', returnedOn: '2026-11-22', fineApplicable: true, overdueCurrently: false, fineStatus: 'ReturnedUnpaid', overdueDays: 2, accruedCents: '20', paidCents: '0', unpaidCents: '20' }], payments: [] });
        if (url === '/api/readers/77/payments' && opts && opts.method === 'POST') return makeOkJsonResponse({ ok: true, asOf: '2026-11-26', paymentId: 9, paidOn: '2026-11-26', totalCents: '20', payment: { paymentId: 9, readerId: 77, paidOn: '2026-11-26', totalCents: '20', allocations: [{ loanId: 901, amountCents: '20' }] }, fineSummary: { evaluationValid: true, calculationStatus: 'Ok', overdueLoanCount: 0, totalAccruedCents: '20', totalPaidCents: '20', totalUnpaidCents: '0' }, reader: { id: 77, name: label, contact: { hasPhone: true, phone: '13800000077', phoneLast4: '0077' }, eligibility: { evaluationValid: true, status, maxActiveLoans: 3, activeCount, overdueCount: 0, unpaidFineCents: 0, canBorrow: status === 'Ok' } } }, 201);
        throw new Error('Unexpected ' + url);
      }
    });
    await flushMicrotasks();
    modH.clickTarget('jump-77', { 'data-real-jump-fees-reader': '77' });
    await flushMicrotasks();
    modH.clickTarget('open-real-settle-confirm-btn');
    modH.clickTarget('fee-modal-submit-btn');
    await flushMicrotasks();
    assert(modH.elements['write-modal-body'].innerHTML.includes(expectedPhrase), `Expected ${label} message`);
  }

  // 8) 跨页标脏生效：切到「读者」页刷新详情，切换到「统计」加载实盘统计页
  const detailBeforeJump = readerDetailGetCount;
  harness.clickTarget('open-reader-101', { 'data-real-select-reader': '101' });
  harness.clickNav('readers');
  await flushMicrotasks();
  harness.clickTarget('sel-101', { 'data-real-select-reader': '101' });
  await flushMicrotasks();
  assert(readerDetailGetCount > detailBeforeJump);
  harness.clickNav('statistics');
  await flushMicrotasks();
  assert(harness.elements['content-pane'].innerHTML.includes('real-stats-body-slot'));
  assert(!harness.elements['content-pane'].innerHTML.includes('toggle-empty-stats-btn'));

  // 9) 从读者/借还跳转按钮进入费用页，且 ?mode=demo 仍完全隔离不请求后端
  let demoFetches = 0;
  const demoH = runAppHarness({
    protocol: 'file:',
    search: '',
    includeDemoData: true,
    includeHttpAdapter: true,
    includeReadersModule: true,
    includeCirculationModule: true,
    includeFeesModule: true,
    includeStatisticsModule: true,
    fetchImpl: () => { demoFetches += 1; throw new Error('Demo must never fetch'); }
  });
  demoH.clickNav('fees');
  await flushMicrotasks();
  demoH.clickNav('statistics');
  await flushMicrotasks();
  assert.strictEqual(demoFetches, 0);
}

async function testHttpStatisticsAdapterUnit() {
  let nextFetchImpl = null;
  const sandbox = vm.createContext({
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    AbortController,
    setTimeout,
    clearTimeout,
    fetch(url, opts) {
      return nextFetchImpl(url, opts);
    }
  });
  sandbox.window = sandbox;
  loadScriptIntoSandbox(sandbox, 'http-data-access.js');
  const httpApi = sandbox.LibraryHttpDataAccess;

  // 1) 参数编码、stockBadge 映射与联系人旧资料映射
  nextFetchImpl = async (url) => {
    assert.strictEqual(url, '/api/statistics?scope=last30Days&overdueOnly=1');
    return makeOkJsonResponse({
      ok: true,
      asOf: '2026-11-27',
      activeOverview: {
        evaluationValid: true,
        status: 'Ok',
        asOf: '2026-11-27',
        overdueOnly: true,
        summary: { activeLoanCount: 3, activeReaderCount: 2, overdueLoanCount: 1, overdueReaderCount: 1 },
        matchedCount: 1,
        items: [{
          loanId: 201, readerId: 101, readerName: '陈老资料', copyId: 301, bookId: 10, bookTitle: 'CSAPP',
          borrowedOn: '2026-10-01', dueOn: '2026-10-31', overdue: true, daysDelta: 27
        }],
        overdueContacts: [{
          readerId: 101,
          readerName: '陈老资料',
          contact: { hasPhone: false, phone: '', phoneLast4: '', hasEmail: false, email: '', hasLegacy: true, legacyContact: 'QQ:123' },
          overdueCount: 1,
          earliestDueOn: '2026-10-31'
        }]
      },
      ranking: {
        evaluationValid: true,
        status: 'Ok',
        asOf: '2026-11-27',
        scope: 'last30Days',
        rangeStart: '2026-10-29',
        rangeEnd: '2026-11-27',
        matchedBookCount: 1,
        totalBorrowCount: 4,
        items: [{
          rank: 1, bookId: 10, title: 'CSAPP', author: 'Bryant', borrowCount: 4,
          availability: { total: 2, borrowed: 2, available: 0 }
        }]
      }
    });
  };
  const st = await httpApi.getStatistics({ scope: 'last30Days', overdueOnly: true });
  assert.strictEqual(st.asOf, '2026-11-27');
  assert.strictEqual(st.activeOverview.summary.activeLoanCount, 3);
  assert.strictEqual(st.activeOverview.overdueContacts[0].contact.phoneText, '手机号待补齐');
  assert(st.activeOverview.overdueContacts[0].contact.legacyText.includes('QQ:123'));
  assert.strictEqual(st.ranking.items[0].stockState, 'AllBorrowed');

  // 2) InvalidDate 时保留 null 数字，不伪装成 0
  nextFetchImpl = async () => makeOkJsonResponse({
    ok: true,
    asOf: '',
    activeOverview: { evaluationValid: false, status: 'InvalidDate', errorMessage: '日期无效', overdueOnly: false, summary: { activeLoanCount: null, activeReaderCount: null, overdueLoanCount: null, overdueReaderCount: null }, matchedCount: null, items: [], overdueContacts: [] },
    ranking: { evaluationValid: false, status: 'InvalidDate', errorMessage: '日期无效', scope: 'allTime', rangeStart: null, rangeEnd: null, matchedBookCount: null, totalBorrowCount: null, items: [] }
  });
  const bad = await httpApi.getStatistics({ scope: 'allTime', overdueOnly: false });
  assert.strictEqual(bad.activeOverview.evaluationValid, false);
  assert.strictEqual(bad.activeOverview.summary.activeLoanCount, null);
  assert.strictEqual(bad.ranking.evaluationValid, false);
  assert.strictEqual(bad.ranking.matchedBookCount, null);
}

async function testRealStatisticsUiFlows() {
  function make12ItemsRanking(scope, totalBorrowCount) {
    const items = [];
    for (let i = 1; i <= 12; i += 1) {
      items.push({
        rank: i,
        bookId: 100 + i,
        title: (scope === 'last30Days' ? '近30天书' : '累计榜书') + i,
        author: '作者' + i,
        borrowCount: 20 - i,
        availability: { total: 2, borrowed: i === 1 ? 2 : 0, available: i === 1 ? 0 : 2 }
      });
    }
    return {
      evaluationValid: true,
      status: 'Ok',
      asOf: '2026-11-27',
      scope,
      rangeStart: scope === 'last30Days' ? '2026-10-29' : null,
      rangeEnd: '2026-11-27',
      matchedBookCount: 12,
      totalBorrowCount,
      items
    };
  }

  for (const disableAbortController of [false, true]) {
    let statsRequests = 0;
    let emptyMode = false;
    let errorMode = false;
    let activeLoansNow = 2;
    let holdAllTimeDeferred = null;
    let holdFailDeferred = null;
    let holdLeaveDeferred = null;
    let bookDetailLoaded = 0;
    let readerDetailLoaded = 0;

    const harness = runAppHarness({
      protocol: 'http:',
      search: '',
      includeDemoData: true,
      includeHttpAdapter: true,
      includeReadersModule: true,
      includeCirculationModule: true,
      includeFeesModule: true,
      includeStatisticsModule: true,
      disableAbortController,
      fetchImpl: async (url, opts) => {
        if (url === '/api/health') {
          return makeOkJsonResponse({ ok: true, phase: 'phase12h', mode: 'local-workbench', localDate: '2026-11-27' });
        }
        if (url === '/api/categories') {
          return makeOkJsonResponse({ ok: true, catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 }, categories: [] });
        }
        if (url.startsWith('/api/books?')) {
          return makeOkJsonResponse({ ok: true, scopeCategoryId: 0, scopeName: '全部', keyword: '', scopeSummary: { bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 }, matchedCount: 1, items: [{ id: 101, categoryId: 1, categoryLabel: '', title: '累计榜书1', author: '作者1', isbn: '978-101', availability: { total: 2, borrowed: 2, available: 0 }, stockState: 'AllBorrowed' }] });
        }
        if (url === '/api/books/101') {
          bookDetailLoaded += 1;
          return makeOkJsonResponse({ ok: true, book: { id: 101, categoryId: 1, categoryLabel: '', title: '累计榜书1', author: '作者1', isbn: '978-101', availability: { total: 2, borrowed: 2, available: 0 }, stockState: 'AllBorrowed' }, copies: [] });
        }
        if (url.startsWith('/api/readers?')) {
          return makeOkJsonResponse({ ok: true, asOf: '2026-11-27', keyword: '', filter: 'all', totalReaders: 1, matchedCount: 1, items: [{ id: 501, name: '逾期读者张', contact: { hasPhone: false, phone: '', hasEmail: false, email: '', hasLegacy: true, legacyContact: 'QQ:old-501' }, eligibility: { evaluationValid: true, status: 'HasOverdue', maxActiveLoans: 3, activeCount: 1, overdueCount: 1, unpaidFineCents: 0, canBorrow: false } }] });
        }
        if (url === '/api/readers/501') {
          readerDetailLoaded += 1;
          return makeOkJsonResponse({ ok: true, asOf: '2026-11-27', reader: { id: 501, name: '逾期读者张', contact: { hasPhone: false, phone: '', hasEmail: false, email: '', hasLegacy: true, legacyContact: 'QQ:old-501' }, eligibility: { evaluationValid: true, status: 'HasOverdue', maxActiveLoans: 3, activeCount: 1, overdueCount: 1, unpaidFineCents: 0, canBorrow: false } }, activeLoans: [] });
        }
        if (url === '/api/fines/unpaid') {
          return makeOkJsonResponse({ ok: true, asOf: '2026-11-27', evaluationValid: true, calculationStatus: 'Ok', unpaidReaderCount: 1, totalUnpaidCents: '50', items: [{ readerId: 601, readerName: '已还欠费王', hasPhone: true, phone: '13800006011', phoneLast4: '6011', overdueCount: 0, unpaidCents: '50' }] });
        }
        if (url === '/api/loans?copyId=301') {
          return makeOkJsonResponse({ ok: true, asOf: '2026-11-27', queryType: 'copy', state: 'active', copy: { id: 301, bookId: 101, bookTitle: '累计榜书1', location: 'A-1', onLoan: true }, matchedCount: 1, items: [] });
        }
        if (url === '/api/readers/501/contact' && opts && opts.method === 'POST') {
          return { ok: false, status: 400, async text() { return JSON.stringify({ ok: false, error: { code: 'InvalidPhone', message: '坏手机号' } }); } };
        }
        if (url === '/api/books/101/copies' && opts && opts.method === 'POST') {
          activeLoansNow = 3;
          return makeOkJsonResponse({ ok: true, copyId: 399, bookId: 101, book: { id: 101, categoryId: 1, categoryLabel: '', title: '累计榜书1', author: '作者1', isbn: '978-101', availability: { total: 3, borrowed: 2, available: 1 }, stockState: 'Available' }, copy: { id: 399, bookId: 101, receivedOn: '2026-11-27', location: '新柜', onLoan: false } }, 201);
        }
        if (url.startsWith('/api/statistics?')) {
          statsRequests += 1;
          const qs = new URLSearchParams(url.split('?')[1]);
          const scope = qs.get('scope') || 'allTime';
          const overdueOnly = qs.get('overdueOnly') === '1';

          if (holdLeaveDeferred === 'armed') {
            holdLeaveDeferred = createDeferred();
            return holdLeaveDeferred.promise;
          }
          if (holdFailDeferred === 'armed') {
            holdFailDeferred = createDeferred();
            return holdFailDeferred.promise;
          }
          if (errorMode) {
            return { ok: false, status: 503, async text() { return JSON.stringify({ ok: false, error: { code: 'InvalidDataFile', message: '统计读取发现数据损坏' } }); } };
          }
          if (scope === 'allTime' && holdAllTimeDeferred === 'armed') {
            holdAllTimeDeferred = createDeferred();
            return holdAllTimeDeferred.promise;
          }
          if (emptyMode) {
            return makeOkJsonResponse({
              ok: true,
              asOf: '2026-11-27',
              activeOverview: { evaluationValid: true, status: 'Ok', asOf: '2026-11-27', overdueOnly, summary: { activeLoanCount: 0, activeReaderCount: 0, overdueLoanCount: 0, overdueReaderCount: 0 }, matchedCount: 0, items: [], overdueContacts: [] },
              ranking: { evaluationValid: true, status: 'Ok', asOf: '2026-11-27', scope, rangeStart: scope === 'last30Days' ? '2026-10-29' : null, rangeEnd: '2026-11-27', matchedBookCount: 0, totalBorrowCount: 0, items: [] }
            });
          }

          const allItems = [
            { loanId: 701, readerId: 501, readerName: '逾期读者张', copyId: 301, bookId: 101, bookTitle: '累计榜书1', borrowedOn: '2026-10-01', dueOn: '2026-10-31', overdue: true, daysDelta: 27 },
            { loanId: 702, readerId: 502, readerName: '在借正常李', copyId: 302, bookId: 102, bookTitle: '累计榜书2', borrowedOn: '2026-11-20', dueOn: '2026-12-20', overdue: false, daysDelta: 23 }
          ];
          return makeOkJsonResponse({
            ok: true,
            asOf: '2026-11-27',
            activeOverview: {
              evaluationValid: true,
              status: 'Ok',
              asOf: '2026-11-27',
              overdueOnly,
              summary: { activeLoanCount: activeLoansNow, activeReaderCount: 2, overdueLoanCount: 1, overdueReaderCount: 1 },
              matchedCount: overdueOnly ? 1 : 2,
              items: overdueOnly ? [allItems[0]] : allItems,
              overdueContacts: [{ readerId: 501, readerName: '逾期读者张', contact: { hasPhone: false, phone: '', phoneLast4: '', hasEmail: false, email: '', hasLegacy: true, legacyContact: 'QQ:old-501' }, overdueCount: 1, earliestDueOn: '2026-10-31' }]
            },
            ranking: make12ItemsRanking(scope, scope === 'last30Days' ? 55 : 100)
          });
        }
        throw new Error('Unexpected fetch in testRealStatisticsUiFlows: ' + url);
      }
    });

    await flushMicrotasks();

    // 1) 初次进入统计页：加载 4 项全库摘要 + 全部未还（2 条）
    harness.clickNav('statistics');
    await flushMicrotasks();
    const initialBody = harness.getElement('real-stats-body-slot').innerHTML + harness.elements['content-pane'].innerHTML;
    assert(initialBody.includes('2 册') && initialBody.includes('701') && initialBody.includes('702'));

    // 2) 切换到「仅逾期」与「逾期联系名单」：四项摘要 KPI 保持全库数量不变，联系名单保留旧资料
    harness.clickTarget('ov-overdue', { 'data-real-stats-overview': 'overdue' });
    await flushMicrotasks();
    const overdueBody = harness.elements['content-pane'].innerHTML;
    assert(overdueBody.includes('2 册'), 'Full active summary (2) must remain unchanged under overdueOnly');
    assert(overdueBody.includes('命中 1 条'));
    assert(overdueBody.includes('701') && !overdueBody.includes('#702'));

    harness.clickTarget('ov-contacts', { 'data-real-stats-overview': 'contacts' });
    await flushMicrotasks();
    const contactsBody = harness.getElement('real-stats-body-slot').innerHTML;
    assert(contactsBody.includes('QQ:old-501（旧联系资料，待核实）'));
    assert(contactsBody.includes('data-real-jump-fees-unpaid="true"'));

    // 3) 榜单前 10 vs 全部截取：12 种入榜与总次数 100 不受前 10 截取影响
    harness.clickTarget('sec-rank', { 'data-real-stats-section': 'ranking' });
    await flushMicrotasks();
    const rankTop10 = harness.elements['content-pane'].innerHTML;
    assert(rankTop10.includes('入榜书籍 <strong>12</strong> 种，合计成功借阅 <strong>100</strong> 次'));
    assert(rankTop10.includes('累计榜书10') && !rankTop10.includes('累计榜书12'));

    harness.clickTarget('rk-all', { 'data-real-rank-limit': 'all' });
    const rankAll = harness.getElement('real-stats-body-slot').innerHTML;
    assert(rankAll.includes('累计榜书12'));
    assert(rankAll.includes('合计成功借阅 <strong>100</strong> 次'));

    // 4) 快速切换 scope 竞态保护：先发起慢 allTime，未返回时切到 last30Days；迟到 allTime 不得覆盖 last30Days
    harness.clickTarget('rk-30', { 'data-real-rank-scope': 'last30Days' });
    await flushMicrotasks();
    assert(harness.elements['content-pane'].innerHTML.includes('2026-10-29 至 2026-11-27'));
    holdAllTimeDeferred = 'armed';
    harness.clickTarget('rk-alltime', { 'data-real-rank-scope': 'allTime' });
    harness.clickTarget('rk-30-fast', { 'data-real-rank-scope': 'last30Days' });
    await flushMicrotasks();
    assert(harness.elements['content-pane'].innerHTML.includes('近30天书1'));
    holdAllTimeDeferred.resolve(makeOkJsonResponse({
      ok: true,
      asOf: '2026-11-27',
      activeOverview: { evaluationValid: true, status: 'Ok', asOf: '2026-11-27', overdueOnly: false, summary: { activeLoanCount: 2, activeReaderCount: 2, overdueLoanCount: 1, overdueReaderCount: 1 }, matchedCount: 0, items: [], overdueContacts: [] },
      ranking: make12ItemsRanking('allTime', 100)
    }));
    await flushMicrotasks();
    assert(harness.elements['content-pane'].innerHTML.includes('近30天书1'), 'Late allTime response must NOT overwrite last30Days');

    // 5) 迟到失败也不得覆盖新选择
    holdFailDeferred = 'armed';
    harness.clickTarget('rk-alltime-2', { 'data-real-rank-scope': 'allTime' });
    holdFailDeferred = holdFailDeferred; // promise captured
    // 再迅速点回 last30Days（立即成功）
    const pFail = holdFailDeferred;
    harness.clickTarget('rk-30-win', { 'data-real-rank-scope': 'last30Days' });
    await flushMicrotasks();
    pFail.reject(new TypeError('late stale error'));
    await flushMicrotasks();
    assert(!harness.elements['content-pane'].innerHTML.includes('NetworkError'), 'Late stale error must be dropped');

    // 6) 空合法库显示清楚空态且不回退演示榜单；503 断连清除旧值且重试可恢复
    emptyMode = true;
    harness.clickTarget('refresh-real-stats-btn');
    await flushMicrotasks();
    assert(harness.elements['content-pane'].innerHTML.includes('暂无成功借阅记录'));
    assert(!harness.elements['content-pane'].innerHTML.includes('toggle-empty-stats-btn'));

    errorMode = true;
    harness.clickTarget('refresh-real-stats-btn');
    await flushMicrotasks();
    assert(harness.elements['content-pane'].innerHTML.includes('InvalidDataFile'));
    assert(!harness.elements['content-pane'].innerHTML.includes('暂无成功借阅记录'), 'Error must clear old stats state');

    emptyMode = false;
    errorMode = false;
    harness.clickTarget('retry-real-stats-btn');
    await flushMicrotasks();
    assert(harness.elements['content-pane'].innerHTML.includes('近30天书1'));

    // 7) 离页取消挂起请求保护：离页后迟到响应不报错、不污染新页
    holdLeaveDeferred = 'armed';
    harness.clickTarget('refresh-real-stats-btn');
    harness.clickNav('books');
    await flushMicrotasks();
    holdLeaveDeferred.resolve(makeOkJsonResponse({
      ok: true, asOf: '2026-11-27',
      activeOverview: { evaluationValid: true, status: 'Ok', asOf: '2026-11-27', overdueOnly: false, summary: { activeLoanCount: 99, activeReaderCount: 99, overdueLoanCount: 99, overdueReaderCount: 99 }, matchedCount: 0, items: [], overdueContacts: [] },
      ranking: make12ItemsRanking('allTime', 999)
    }));
    await flushMicrotasks();
    assert(harness.elements['content-pane'].innerHTML.includes('累计榜书1'));
    assert(!harness.elements['content-pane'].innerHTML.includes('999'));

    // 8) 真实写成功（books addCopy）将统计标脏，切回统计自动刷新到新总数（3 册）；跳转按钮（书/读者/欠费名单）可用
    const reqsBeforeAddCopy = statsRequests;
    harness.clickTarget('add-copy-btn', { 'data-open-add-copy-for': '101' });
    harness.getElement('write-copy-received-on').value = '2026-11-27';
    harness.getElement('write-copy-location').value = '新柜';
    harness.submitForm('write-modal-form');
    harness.clickTarget('write-confirm-submit-btn');
    await flushMicrotasks();
    harness.clickTarget('write-close-done-btn');

    harness.clickNav('statistics');
    await flushMicrotasks();
    assert(statsRequests > reqsBeforeAddCopy, 'Dirty flag from addCopy must refresh statistics on re-entry');
    harness.clickTarget('sec-ov-again', { 'data-real-stats-section': 'overview' });
    await flushMicrotasks();
    assert(harness.getElement('real-stats-body-slot').innerHTML.includes('3 册') || harness.elements['content-pane'].innerHTML.includes('3 册'));

    // 快捷跳转到书籍详情、读者详情、费用欠费名单
    const bkBefore = bookDetailLoaded;
    harness.clickTarget('jump-bk-101', { 'data-real-jump-book-detail': '101' });
    await flushMicrotasks();
    assert(bookDetailLoaded > bkBefore);

    harness.clickNav('statistics');
    await flushMicrotasks();
    const rdBefore = readerDetailLoaded;
    harness.clickTarget('jump-rd-501', { 'data-real-jump-reader-detail': '501' });
    await flushMicrotasks();
    assert(readerDetailLoaded > rdBefore);

    harness.clickNav('statistics');
    await flushMicrotasks();
    harness.clickTarget('jump-unpaid', { 'data-real-jump-fees-unpaid': 'true' });
    await flushMicrotasks();
    assert((harness.elements['content-pane'].innerHTML + harness.getElement('real-fee-unpaid-slot').innerHTML).includes('已还欠费王'));
  }
}

async function testPhase12IUiAndStaleGeneration() {
  // 1) StaleGeneration 与迟到 health 不得自动采纳新 generation 或静默重放，必须保留旧确认弹窗并显示手动刷新横幅
  let currentServerGen = 'genA-1';
  let postSeenHeaders = [];
  let failStaleWrite = false;
  let bookUpdated = false;
  let restoreExecuted = false;

  const h = runAppHarness({
    protocol: 'http:',
    search: '',
    fetchImpl: async (url, init = {}) => {
      if (url === '/api/health') {
        return makeOkJsonResponse({
          ok: true,
          phase: 'phase12i',
          mode: 'local-workbench',
          localDate: '2026-11-27',
          generation: currentServerGen,
          dataPath: 'D:\\mock\\library.txt'
        });
      }
      if (url === '/api/categories') {
        return makeOkJsonResponse({
          ok: true,
          catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1, withdrawnCount: 0 },
          categories: [{ id: 1, name: '未分类', bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0, withdrawnCount: 0 }, { id: 2, name: '文学', bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1, withdrawnCount: 0 }]
        });
      }
      if (url.startsWith('/api/books?')) {
        return makeOkJsonResponse({
          ok: true,
          scopeCategoryId: 0,
          scopeName: '全部',
          keyword: '',
          scopeSummary: { bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1, withdrawnCount: 0 },
          matchedCount: 1,
          items: [{ id: 10, categoryId: 2, categoryLabel: '文学', title: bookUpdated ? '新书名' : '旧书名', author: '作者', isbn: '978-1', availability: { total: 1, borrowed: 0, available: 1, withdrawn: 0 }, stockState: 'Available' }]
        });
      }
      if (url === '/api/books/10') {
        return makeOkJsonResponse({
          ok: true,
          id: 10, categoryId: 2, categoryLabel: '文学', title: bookUpdated ? '新书名' : '旧书名', author: '作者', isbn: '978-1',
          availability: { total: 1, borrowed: 0, available: 1, withdrawn: 0 },
          stockState: 'Available',
          copies: [{ id: 101, receivedOn: '2026-11-20', location: 'A1', withdrawn: false, onLoan: false }]
        });
      }
      if (url === '/api/books/10/update' && init.method === 'POST') {
        postSeenHeaders.push(init.headers['X-Library-Data-Generation']);
        if (failStaleWrite) {
          return {
            ok: false,
            status: 409,
            async text() {
              return JSON.stringify({
                ok: false,
                error: { code: 'StaleGeneration', message: '旧页面代已过期，请刷新后重试', generation: 'genB-2' }
              });
            }
          };
        }
        bookUpdated = true;
        return makeOkJsonResponse({
          ok: true,
          changed: true,
          book: { id: 10, categoryId: 2, categoryLabel: '文学', title: '新书名', author: '作者', isbn: '978-1', availability: { total: 1, borrowed: 0, available: 1, withdrawn: 0 }, stockState: 'Available', copies: [] }
        });
      }
      if (url === '/api/history/books/10') {
        return makeOkJsonResponse({
          ok: true,
          asOf: '2026-11-27',
          sortRule: 'loanIdDesc',
          book: { id: 10, categoryId: 2, categoryLabel: '文学', title: bookUpdated ? '新书名' : '旧书名', author: '作者', isbn: '978-1', availability: { total: 1, borrowed: 0, available: 1, withdrawn: 0 }, stockState: 'Available' },
          copies: [{ id: 101, receivedOn: '2026-11-20', location: 'A1', withdrawn: false, onLoan: false }],
          summary: { totalLoans: 1, activeLoans: 0, overdueLoans: 0, returnedLoans: 1 },
          items: [{
            loanId: 501, readerId: 101, readerName: '已停用测试读者', readerEnabled: false, copyId: 101, copyWithdrawn: false,
            bookId: 10, bookTitle: '旧书名', bookAuthor: '作者', bookIsbn: '978-1', copyLocation: 'A1',
            borrowedOn: '2026-11-01', dueOn: '2026-12-01', returnedOn: '2026-11-10',
            displayState: 'Returned', daysDelta: null, renewalCount: 0, maxRenewals: 2, renewals: [],
            fine: { fineValid: true, fineApplicable: true, overdueDays: 0, accruedCents: '0', paidCents: '0', unpaidCents: '0', errorMessage: '' },
            paymentAllocations: []
          }]
        });
      }
      if (url === '/api/backups') {
        return makeOkJsonResponse({
          ok: true, asOf: '2026-11-27', generation: currentServerGen, dataPath: 'D:\\mock\\library.txt', backupDir: 'D:\\mock\\backups',
          currentFile: { state: 'Valid', sha256: 'abc123', sizeBytes: 100, formatVersion: 9, summary: { books: 1, copies: 1, readers: 1, loans: 1, payments: 0 } },
          items: [{ id: 'manual-20261127-1.libbak', fileName: 'manual-20261127-1.libbak', kind: 'manual', createdAt: '2026-11-27 10:00:00', sizeBytes: 100, sha256: 'def456', valid: true, restorable: true, formatVersion: 9, summary: { books: 1, copies: 1, readers: 1, loans: 1, payments: 0 } }]
        });
      }
      if (url === '/api/backups/manual-20261127-1.libbak/preview') {
        return makeOkJsonResponse({
          ok: true, asOf: '2026-11-27', generation: currentServerGen, dataPath: 'D:\\mock\\library.txt',
          backup: { id: 'manual-20261127-1.libbak', fileName: 'manual-20261127-1.libbak', sha256: 'def456', formatVersion: 9, summary: { books: 1, copies: 1, readers: 1, loans: 1, payments: 0 } },
          currentFile: { state: 'Valid', sha256: 'abc123', formatVersion: 9, summary: { books: 1, copies: 1, readers: 1, loans: 1, payments: 0 } },
          warningMessage: '确认恢复将覆盖当前实时文件'
        });
      }
      if (url === '/api/backups/manual-20261127-1.libbak/restore' && init.method === 'POST') {
        restoreExecuted = true;
        currentServerGen = 'genC-3';
        return makeOkJsonResponse({
          ok: true, restoredFromBackupId: 'manual-20261127-1.libbak', preRestoreBackupId: 'pre-restore-1.libbak',
          generation: 'genC-3', formatVersion: 9, fileSha256: 'def456', asOf: '2026-11-27'
        });
      }
      throw new Error('Unexpected fetch in testPhase12IUiAndStaleGeneration: ' + url);
    }
  });

  await flushMicrotasks();
  assert.strictEqual(h.sandbox.LibraryHttpDataAccess.getContextGeneration(), 'genA-1');

  // 选中书籍详情并打开编辑确认弹窗 -> 在提交前服务端升级到 genB-2 并拦截旧提交
  h.clickTarget('sel-10', { 'data-select-book': '10' });
  await flushMicrotasks();
  h.clickTarget('edit-10', { 'data-real-edit-book': '10' });
  h.getElement('mgmt-book-title').value = '新书名';
  h.submitForm('mgmt-write-modal-form');

  failStaleWrite = true;
  currentServerGen = 'genB-2';
  h.clickTarget('mgmt-confirm-submit-btn');
  await flushMicrotasks();

  // 必须拦截旧提交、不可静默切到 genB-2 自动重试，必须亮出手动刷新横幅！
  assert.strictEqual(postSeenHeaders.length, 1);
  assert.strictEqual(postSeenHeaders[0], 'genA-1');
  assert.strictEqual(h.sandbox.LibraryHttpDataAccess.isGenerationStale(), true);
  assert.strictEqual(h.sandbox.LibraryHttpDataAccess.getContextGeneration(), 'genA-1', 'Must NOT silently adopt new generation');
  assert.strictEqual(h.elements['stale-generation-banner'].hidden, false);

  // 点击手动刷新同步按钮才可采纳 genB-2 并允许重新打开提交
  failStaleWrite = false;
  h.clickTarget('resync-generation-btn');
  await flushMicrotasks();
  assert.strictEqual(h.sandbox.LibraryHttpDataAccess.getContextGeneration(), 'genB-2');
  assert.strictEqual(h.sandbox.LibraryHttpDataAccess.isGenerationStale(), false);
  assert.strictEqual(h.elements['stale-generation-banner'].hidden, true);

  // 历史页：展示包括正常已还 0 元在内的完整记录，且无还书按钮在已还记录上
  h.clickTarget('sel-10-b', { 'data-select-book': '10' });
  await flushMicrotasks();
  h.clickTarget('jump-hist-10', { 'data-real-jump-book-history': '10' });
  await flushMicrotasks();
  const histHtml = h.getElement('real-history-body-slot').innerHTML + h.elements['content-pane'].innerHTML;
  assert(histHtml.includes('#501') && histHtml.includes('已停用') && histHtml.includes('¥0.00'));
  assert(!histHtml.includes('data-real-jump-return-loan="501"'), 'Returned loan in history must NOT expose return button');

  // 备份恢复页：预览并确认恢复后立即重置全局 generation 为 genC-3
  h.clickNav('backup');
  await flushMicrotasks();
  assert(h.getElement('real-backup-body-slot').innerHTML.includes('manual-20261127-1.libbak'));
  h.clickTarget('pv-bak', { 'data-real-preview-backup': 'manual-20261127-1.libbak' });
  await flushMicrotasks();
  h.clickTarget('bak-confirm-restore-btn');
  await flushMicrotasks();
  assert.strictEqual(restoreExecuted, true);
  assert.strictEqual(h.sandbox.LibraryHttpDataAccess.getContextGeneration(), 'genC-3');
}

async function testMinorFixR2PickerAndEligibilityGuards() {
  // 1) LibraryReaderPicker fee 模式覆盖 R-2 全矩阵：
  //    InvalidDate+null / 明确 evaluationValid:false / 有效 0 无逾期 / 有效正欠费 / 有效 0 仍逾期 / 停用但 0 欠费
  const feeReaders = [
    {
      id: 701,
      name: '异常日期甲',
      enabled: true,
      contact: { phoneShortText: '尾号1111', hasPhone: true },
      eligibility: {
        evaluationValid: false,
        status: 'InvalidDate',
        activeCount: 1,
        maxActiveLoans: 3,
        overdueCount: null,
        unpaidFineCents: null,
        canBorrow: false,
        reasonText: '存在未来缴费记录，暂无法判定。'
      }
    },
    {
      id: 702,
      name: '缺失有效标志空金额乙',
      enabled: true,
      contact: { phoneShortText: '尾号2222', hasPhone: true },
      eligibility: {
        status: 'Ok',
        activeCount: 0,
        maxActiveLoans: 3,
        overdueCount: null,
        unpaidFineCents: null,
        canBorrow: false,
        reasonText: '待核对'
      }
    },
    {
      id: 703,
      name: '清白读者丙',
      enabled: true,
      contact: { phoneShortText: '尾号3333', hasPhone: true },
      eligibility: {
        evaluationValid: true,
        status: 'Ok',
        activeCount: 0,
        maxActiveLoans: 3,
        overdueCount: 0,
        unpaidFineCents: 0,
        canBorrow: true,
        reasonText: '可正常借阅'
      }
    },
    {
      id: 704,
      name: '正欠费丁',
      enabled: true,
      contact: { phoneShortText: '尾号4444', hasPhone: true },
      eligibility: {
        evaluationValid: true,
        status: 'HasUnpaidFine',
        activeCount: 0,
        maxActiveLoans: 3,
        overdueCount: 0,
        unpaidFineCents: 350,
        canBorrow: false,
        reasonText: '存在未结清费用'
      }
    },
    {
      id: 705,
      name: '已缴仍逾期戊',
      enabled: true,
      contact: { phoneShortText: '尾号5555', hasPhone: true },
      eligibility: {
        evaluationValid: true,
        status: 'HasOverdue',
        activeCount: 1,
        maxActiveLoans: 3,
        overdueCount: 1,
        unpaidFineCents: 0,
        canBorrow: false,
        reasonText: '今日已结清但仍有 1 册逾期未还'
      }
    },
    {
      id: 706,
      name: '停用零欠费己',
      enabled: false,
      contact: { phoneShortText: '尾号6666', hasPhone: true },
      eligibility: {
        evaluationValid: true,
        status: 'ReaderDisabled',
        activeCount: 0,
        maxActiveLoans: 3,
        overdueCount: 0,
        unpaidFineCents: 0,
        canBorrow: false,
        reasonText: '读者已停用'
      }
    }
  ];

  // 使用真实 HTTP 适配器路径验证候选列表与选中状态一致性
  const hFee = runAppHarness({
    protocol: 'http:',
    search: '',
    fetchImpl: async (url) => {
      if (url === '/api/health') {
        return makeOkJsonResponse({ ok: true, phase: 'phase12i', mode: 'local-workbench', localDate: '2026-11-27', generation: 'g1-1', dataPath: 'D:\\mock\\lib.txt' });
      }
      if (url === '/api/categories') {
        return makeOkJsonResponse({ ok: true, catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0, withdrawnCount: 0 }, categories: [] });
      }
      if (url.startsWith('/api/books?')) {
        return makeOkJsonResponse({ ok: true, scopeCategoryId: 0, scopeName: '全部', keyword: '', scopeSummary: { bookCount: 0, copyCount: 0, borrowedCount: 0, availableCount: 0, withdrawnCount: 0 }, matchedCount: 0, items: [] });
      }
      if (url.startsWith('/api/readers?')) {
        return makeOkJsonResponse({
          ok: true,
          asOf: '2026-11-27',
          totalReaders: feeReaders.length,
          matchedCount: feeReaders.length,
          items: feeReaders.map((r) => ({
            id: r.id,
            name: r.name,
            enabled: r.enabled,
            contact: { hasPhone: true, phone: '', phoneLast4: '0000', hasEmail: false, email: '', hasLegacy: false, legacyContact: '' },
            eligibility: r.eligibility
          }))
        });
      }
      if (url === '/api/fines/unpaid') {
        return makeOkJsonResponse({ ok: true, asOf: '2026-11-27', evaluationValid: false, calculationStatus: 'InvalidDate', errorMessage: '存在未来缴费日期', unpaidReaderCount: null, totalUnpaidCents: null, items: [] });
      }
      if (url.startsWith('/api/statistics')) {
        return makeOkJsonResponse({
          ok: true,
          asOf: '2026-11-27',
          activeOverview: { evaluationValid: true, status: 'Ok', asOf: '2026-11-27', overdueOnly: false, summary: { activeLoanCount: 0, activeReaderCount: 0, overdueLoanCount: 0, overdueReaderCount: 0 }, matchedCount: 0, items: [], overdueContacts: [] },
          ranking: { evaluationValid: true, status: 'Ok', asOf: '2026-11-27', scope: 'allTime', rangeStart: null, rangeEnd: '2026-11-27', matchedBookCount: 0, totalBorrowCount: 0, items: [] }
        });
      }
      throw new Error('Unexpected fetch in testMinorFixR2: ' + url);
    }
  });
  await flushMicrotasks();

  // 测试 LibraryReaderPicker 直接挂载于 fee 模式 + asyncSearch 下的候选列表与选中状态
  const mount = createFakeElement('test-fee-picker-mount');
  const statusEl = createFakeElement('test-fee-picker-status');
  const listboxEl = createFakeElement('test-fee-picker-listbox');
  const inputEl = createFakeElement('test-fee-picker-input');
  const clearEl = createFakeElement('test-fee-picker-clear');
  const origGetById = hFee.sandbox.document.getElementById;
  hFee.sandbox.document.getElementById = (id) => {
    if (id === 'test-fee-picker-status') return statusEl;
    if (id === 'test-fee-picker-listbox') return listboxEl;
    if (id === 'test-fee-picker-input') return inputEl;
    if (id === 'test-fee-picker-clear') return clearEl;
    return origGetById(id);
  };

  const picker = hFee.sandbox.LibraryReaderPicker.create({
    mountEl: mount,
    mode: 'fee',
    inputId: 'test-fee-picker-input',
    listId: 'test-fee-picker-listbox',
    clearBtnId: 'test-fee-picker-clear',
    statusId: 'test-fee-picker-status',
    initialReaderId: 701,
    initialItem: feeReaders[0],
    asyncSearch: (_kw, done) => done(null, feeReaders)
  });
  inputEl.focus = () => {};
  // 触发输入弹出候选列表
  (inputEl._listeners.focus || []).forEach((fn) => fn());
  await flushMicrotasks();

  const listHtml = listboxEl.innerHTML;
  // 异常读者 #701/#702 必须是 badge-warn + 暂无法判定，绝不能出现“无未结清费用”或 badge-ok 或 ¥0.00
  const sec701 = listHtml.slice(listHtml.indexOf('异常日期甲'), listHtml.indexOf('缺失有效标志空金额乙'));
  assert(sec701.includes('badge-warn') && sec701.includes('暂无法判定'), sec701);
  assert(!sec701.includes('无未结清费用') && !sec701.includes('badge-ok') && !sec701.includes('¥0.00'), sec701);

  const sec702 = listHtml.slice(listHtml.indexOf('缺失有效标志空金额乙'), listHtml.indexOf('清白读者丙'));
  assert(sec702.includes('badge-warn') && sec702.includes('暂无法判定'), sec702);
  assert(!sec702.includes('无未结清费用') && !sec702.includes('badge-ok'), sec702);

  // 清白读者 #703 -> badge-ok 无未结清费用
  const sec703 = listHtml.slice(listHtml.indexOf('清白读者丙'), listHtml.indexOf('正欠费丁'));
  assert(sec703.includes('badge-ok') && sec703.includes('无未结清费用'), sec703);

  // 正欠费 #704 -> badge-danger 未结清 ¥3.50
  const sec704 = listHtml.slice(listHtml.indexOf('正欠费丁'), listHtml.indexOf('已缴仍逾期戊'));
  assert(sec704.includes('badge-danger') && sec704.includes('未结清') && sec704.includes('¥3.50'), sec704);

  // 已缴仍逾期 #705 -> badge-warn 今日已结清（仍逾期 1 册）
  const sec705 = listHtml.slice(listHtml.indexOf('已缴仍逾期戊'), listHtml.indexOf('停用零欠费己'));
  assert(sec705.includes('badge-warn') && sec705.includes('仍逾期'), sec705);
  assert(!sec705.includes('badge-ok'), sec705);

  // 停用但 0 欠费 #706 -> badge-neutral，非绿色 badge-ok
  const sec706 = listHtml.slice(listHtml.indexOf('停用零欠费己'));
  assert(sec706.includes('badge-neutral') && sec706.includes('已停用'), sec706);
  assert(!sec706.includes('badge-ok'), sec706);

  // 选中 #701 的摘要栏同样显示 badge-warn + 暂无法判定（与列表完全一致，绝无假 ¥0.00）
  assert(statusEl.innerHTML.includes('badge-warn') && statusEl.innerHTML.includes('暂无法判定'), statusEl.innerHTML);
  assert(!statusEl.innerHTML.includes('无未结清费用') && !statusEl.innerHTML.includes('¥0.00'), statusEl.innerHTML);

  // 验证统计页（O-1）作用域说明：在有效统计时仍标明不代表缴费校验通过
  hFee.clickNav('statistics');
  await flushMicrotasks();
  const statHtml = hFee.getElement('real-stats-body-slot').innerHTML + hFee.elements['content-pane'].innerHTML;
  assert(statHtml.includes('不代表所有读者的缴费时间校验与欠费余额均通过核验') || statHtml.includes('不代替「费用」页'));

  // 2) 演示模式 + buildRenewDownstreamHtml (app.js) 防护：异常/停用读者不得渲染为 callout-ok 绿色正常
  const hDemo = runAppHarness({
    protocol: 'file:',
    search: '',
    includeDemoData: true
  });
  await flushMicrotasks();
  assert.strictEqual(hDemo.elements['proto-banner'].textContent, '界面原型 · 演示数据');
  // 注入模拟异常读者的 getReaderDetail 测试 app.js renderReaderDetailPanel / buildBorrowDownstreamHtml / buildRenewDownstreamHtml
  let demoMode104Kind = 'invalid';
  const origGetReaderDetail = hDemo.sandbox.LibraryDataAccess.getReaderDetail;
  hDemo.sandbox.LibraryDataAccess.getReaderDetail = (id) => {
    if (id === 999 || (id === 104 && demoMode104Kind === 'invalid')) {
      return {
        id,
        name: '异常日期演示读者',
        contact: { hasPhone: true, phoneText: '13800000000', hasEmail: false, emailText: '未填写', hasLegacy: false },
        eligibility: { evaluationValid: false, status: 'InvalidDate', activeCount: 1, maxActiveLoans: 3, overdueCount: null, unpaidFineCents: null, canBorrow: false, reasonText: '历史日期异常' },
        activeLoans: [],
        allLoans: [],
        fees: { totalUnpaidCents: null }
      };
    }
    if (id === 998 || (id === 104 && demoMode104Kind === 'disabled')) {
      return {
        id,
        name: '停用零欠费演示读者',
        contact: { hasPhone: true, phoneText: '13800000000', hasEmail: false, emailText: '未填写', hasLegacy: false },
        eligibility: { evaluationValid: true, status: 'ReaderDisabled', activeCount: 0, maxActiveLoans: 3, overdueCount: 0, unpaidFineCents: 0, canBorrow: false, reasonText: '读者已停用' },
        activeLoans: [],
        allLoans: [],
        fees: { totalUnpaidCents: 0 }
      };
    }
    return origGetReaderDetail(id);
  };
  // 打开读者 #999 详情、借书下游与续借下游均不得出现 callout-ok 或假 ¥0.00
  hDemo.clickTarget('sel-demo-999', { 'data-select-reader': '999' });
  assert(!hDemo.elements['detail-body'].innerHTML.includes('callout-ok'));
  assert(hDemo.elements['detail-body'].innerHTML.includes('暂无法判定'));
  assert(!hDemo.elements['detail-body'].innerHTML.includes('¥0.00'));

  hDemo.clickTarget('jump-borrow-999', { 'data-jump-borrow-reader': '999' });
  assert(!hDemo.elements['content-pane'].innerHTML.includes('callout-ok'));
  assert(hDemo.elements['content-pane'].innerHTML.includes('暂无法判定'));

  hDemo.clickTarget('tab-renew-invalid', { 'data-circ-tab': 'renew' });
  assert(!hDemo.elements['content-pane'].innerHTML.includes('callout-ok'));
  assert(hDemo.elements['content-pane'].innerHTML.includes('暂无法判定'));

  demoMode104Kind = 'disabled';
  hDemo.clickTarget('tab-renew-disabled', { 'data-circ-tab': 'renew' });
  assert(!hDemo.elements['content-pane'].innerHTML.includes('callout-ok'));
  assert(hDemo.elements['content-pane'].innerHTML.includes('callout-danger'));
  picker.destroy();
}

async function testPhase13LoginCoversAndSandbox() {
  const login = h => {
    h.getElement('login-account').value = 'admin';
    h.getElement('login-password').value = 'Lib@2026';
    h.submitForm('login-form');
  };
  let requests = 0;
  const locked = runAppHarness({ protocol: 'http:', search: '', hostname: '127.0.0.1', authenticated: false,
    fetchImpl: async () => { requests++; throw Error('offline'); } });
  await flushMicrotasks();
  assert.strictEqual(requests, 0, 'No business requests before login');
  assert.strictEqual(locked.getElement('app-shell').hidden, true);
  locked.clickNav('readers'); locked.clickTarget('open-add-book-btn');
  assert.strictEqual(requests, 0);
  locked.getElement('login-account').value = '__proto__';
  locked.getElement('login-password').value = 'wrong'; locked.submitForm('login-form');
  assert(locked.getElement('login-error').textContent.includes('不匹配'));
  assert.strictEqual(locked.getElement('app-shell').hidden, true);
  login(locked); await flushMicrotasks();
  assert(requests > 0);
  assert(locked.getElement('proto-banner').textContent.includes('服务未连接'));
  assert(!locked.getElement('content-pane').innerHTML.includes('深入理解计算机系统'));
  locked.clickTarget('lock-workbench-btn');
  assert.strictEqual(locked.getElement('app-shell').hidden, true);
  assert.strictEqual(locked.getElement('content-pane').innerHTML, '');
  assert.strictEqual(locked.getElement('detail-body').innerHTML, '');
  assert.strictEqual(locked.sandbox.sessionStorage.getItem('library_experience_session_v1_real'), null);
  assert(locked.sandbox.location.reloadCalled);

  for (const hostname of ['', '127.0.0.1', 'localhost', '[::1]', '::1']) {
    const h = runAppHarness({ protocol: 'https:', search: '', hostname, includeHttpAdapter: false });
    assert(h.getElement('proto-banner').textContent.includes('本机真实数据'));
  }
  for (const hostname of ['user.github.io', 'demo.example.org', 'localhost.example.org']) {
    const h = runAppHarness({ protocol: 'https:', search: '', hostname,
      fetchImpl: () => { throw Error('Public demo must not fetch backend'); } });
    assert(h.getElement('content-pane').innerHTML.includes('深入理解计算机系统'));
    h.clickNav('history');
    assert(h.getElement('content-pane').innerHTML.includes('完整借阅与缴费流水'));
    assert(h.getElement('content-pane').innerHTML.includes('#1001'));
    h.clickNav('backup');
    assert(h.getElement('content-pane').innerHTML.includes('导出演示 JSON 快照'));
  }
  const forced = runAppHarness({ protocol: 'https:', hostname: 'user.github.io', search: '?mode=real', includeHttpAdapter: false });
  assert(forced.getElement('content-pane').innerHTML.includes('HttpAdapterMissing'));
  const missing = runAppHarness({ protocol: 'file:', search: '', includeLoginModule: false });
  assert(missing.getElement('app-shell').hidden);
  assert(missing.getElement('login-error').textContent.includes('加载失败'));
  const librarian = runAppHarness({ protocol: 'file:', search: '', authenticated: false });
  librarian.getElement('login-account').value = 'librarian'; librarian.getElement('login-password').value = 'Book#101';
  librarian.submitForm('login-form');
  assert(librarian.getElement('operator-badge').textContent.includes('值班馆员'));
  assert.strictEqual(librarian.sandbox.sessionStorage.getItem('library_experience_session_v1_real'), null);

  const h = runAppHarness({ protocol: 'https:', hostname: 'user.github.io', search: '' });
  const cover = h.sandbox.LibraryBookCovers;
  const evilBook = { title: '<img src=x onerror="boom"> & \'', author: '</text><script>alert(1)</script>', isbn: '" onload="x', categoryId: 3 };
  const svg = cover.render(evilBook, 'lg');
  assert(!svg.includes('<script>') && !svg.includes('<img'));
  assert(svg.includes('&lt;') && svg.includes('&amp;') && svg.includes('&quot;'));
  assert.strictEqual(svg, cover.render(evilBook, 'lg'));
  assert.notStrictEqual(cover.render({ title: '新书甲', isbn: 'a' }), cover.render({ title: '新书乙', isbn: 'b' }));
  const themed = ['深入理解计算机系统', '算法导论', '红楼梦', '时间简史', '人类简史'].map(title => cover.render({ title }, 'lg'));
  assert.strictEqual(new Set(themed).size, 5);
  assert(h.getElement('content-pane').innerHTML.includes('book-cover-sm'));
  assert(h.getElement('detail-body').innerHTML.includes('book-cover-lg'));

  const box = h.sandbox.LibraryDemoSandbox;
  const api = h.sandbox.LibraryDataAccess;
  const count = api.listBooks({}).items.length;
  const bookId = box.mutate('book', { title: '演练 <新书>', author: '演示作者', isbn: 'DEMO-NEW', categoryId: 2 });
  assert.strictEqual(api.getBookDetail(bookId).copies.length, 0);
  assert.throws(() => box.mutate('book', { title: '重复', author: 'A', isbn: 'DEMO-NEW', categoryId: 2 }));
  assert.throws(() => box.mutate('reader', { name: 'A', phone: '123', email: '' }));
  const readerId = box.mutate('reader', { name: '演示读者', phone: '13900009999', email: '' });
  const copyId = box.mutate('copy', { bookId, location: '演示架' });
  const preview = api.previewBorrow(readerId, copyId);
  assert(preview.ok);
  const loanId = box.commit(preview);
  assert.throws(() => box.commit(preview), /重新预览/);
  assert(!api.previewBorrow(readerId, copyId).ok);
  assert.strictEqual(api.getBookDetail(bookId).availability.available, 0);
  assert.strictEqual(box.history('reader', readerId).length, 1);
  box.commit(api.previewReturn(loanId));
  assert.strictEqual(api.getBookDetail(bookId).availability.available, 1);
  assert(api.getReaderDetail(readerId).allLoans.some(l => l.id === loanId && l.returnedOn));
  box.commit(api.previewRenew(1001));
  assert.strictEqual(api.getReaderLoans(101).allLoans.find(l => l.id === 1001).renewalCount, 1);
  assert(!api.previewRenew(1001).ok, 'Just renewed: outside next 15-day window');
  box.commit(api.previewSettleFines(105));
  assert.strictEqual(api.getReaderFees(105).totalUnpaidCents, 0);
  assert.strictEqual(api.getReaderFees(105).payments.slice(-1)[0].totalCents, 170);
  assert(!api.getReaderDetail(105).eligibility.canBorrow, 'Paid but overdue books remain');
  assert(!api.previewSettleFines(105).ok, 'No zero payments');
  const snapshot = box.snapshot();
  assert.strictEqual(snapshot.environment, 'browser-demo-only');
  const saved = h.sandbox.localStorage;
  const reloaded = runAppHarness({ protocol: 'https:', hostname: 'user.github.io', search: '', sharedStorage: saved });
  assert(reloaded.sandbox.LibraryDataAccess.getBookDetail(bookId));
  assert.strictEqual(reloaded.sandbox.LibraryDataAccess.getReaderLoans(101).allLoans.find(l => l.id === 1001).renewalCount, 1);
  const beforeReal = saved.getItem('library_demo_sandbox_v1');
  runAppHarness({ protocol: 'http:', hostname: 'localhost', search: '', includeHttpAdapter: false, sharedStorage: saved });
  assert.strictEqual(saved.getItem('library_demo_sandbox_v1'), beforeReal, 'Real mode never changes demo storage');
  box.reset();
  assert.strictEqual(api.listBooks({}).items.length, count);
  assert.strictEqual(api.getBookDetail(bookId), null);
  const blockedStorage = { getItem() { throw Error('disabled'); }, setItem() { throw Error('quota'); }, removeItem() {} };
  const ephemeral = runAppHarness({ protocol: 'file:', search: '', sharedStorage: blockedStorage });
  ephemeral.sandbox.LibraryDemoSandbox.mutate('book', { title: '临时书籍', author: '作者', isbn: 'TEMP', categoryId: 1 });
  assert(!ephemeral.sandbox.LibraryDemoSandbox.getStatus().persisted);
  assert(ephemeral.sandbox.LibraryDemoSandbox.getStatus().notice.includes('仅保留在当前页面'));
  saved.setItem('library_demo_sandbox_v1', '{ broken json');
  const broken = runAppHarness({ protocol: 'file:', search: '', sharedStorage: saved });
  assert.strictEqual(broken.sandbox.LibraryDataAccess.listBooks({}).items.length, count);
  const invalidStructure = JSON.parse(JSON.stringify(snapshot));
  invalidStructure.data.payments[0].allocations = { broken: true };
  saved.setItem('library_demo_sandbox_v1', JSON.stringify(invalidStructure));
  const badStructure = runAppHarness({ protocol: 'file:', search: '', sharedStorage: saved });
  assert.strictEqual(badStructure.sandbox.LibraryDataAccess.listBooks({}).items.length, count);
  assert(badStructure.sandbox.LibraryDemoSandbox.getStatus().notice.includes('已损坏'));

  // Cover customization tests: preset/image/XSS guard + demo persistence + reset + UI modal flow
  const coverMod = h.sandbox.LibraryBookCovers;
  assert(Array.isArray(coverMod.PRESETS) && coverMod.PRESETS.length >= 12);
  const presetSvg = coverMod.render({ id: 1, title: '测试书', author: '作者', isbn: '123', customCover: { mode: 'preset', presetId: 'emerald' } }, 'lg');
  assert(presetSvg.includes('#1f4d3b') && presetSvg.includes('COLLECTION'));
  const tinyPngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const imgTag = coverMod.render({ id: 1, title: '图片书', author: '作者', customCover: { mode: 'image', dataUrl: tinyPngDataUrl } }, 'sm');
  assert(imgTag.includes('<img') && imgTag.includes('book-cover-img') && imgTag.includes(tinyPngDataUrl));
  const apiImgTag = coverMod.render({ id: 1, title: '服务图', customCover: { mode: 'image', url: '/api/books/1/cover?v=abc123' } }, 'lg');
  assert(apiImgTag.includes('/api/books/1/cover?v=abc123'));
  for (const evilSrc of ['javascript:alert(1)', 'https://evil.example/a.png', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=']) {
    const blockedCover = coverMod.render({ id: 1, title: '危险图', customCover: { mode: 'image', dataUrl: evilSrc, url: evilSrc } }, 'sm');
    assert(!blockedCover.includes('<img') && blockedCover.includes('<svg'), 'Must reject unsafe image URL: ' + evilSrc);
  }
  const demoUi = runAppHarness({ protocol: 'https:', hostname: 'user.github.io', search: '' });
  demoUi.clickTarget('edit-cover-btn', { 'data-open-edit-cover': '1' });
  assert.strictEqual(demoUi.getElement('write-modal-backdrop').hidden, false);
  demoUi.clickTarget('preset-emerald-btn', { 'data-cover-preset': 'emerald' });
  demoUi.clickTarget('cover-save-btn');
  assert.strictEqual(demoUi.getElement('write-modal-backdrop').hidden, true);
  assert.strictEqual(demoUi.sandbox.LibraryDataAccess.getBookDetail(1).customCover.presetId, 'emerald');
  const reloadedCover = runAppHarness({ protocol: 'https:', hostname: 'user.github.io', search: '', sharedStorage: demoUi.sandbox.localStorage });
  assert.strictEqual(reloadedCover.sandbox.LibraryDataAccess.getBookDetail(1).customCover.presetId, 'emerald');
  reloadedCover.sandbox.LibraryDemoSandbox.mutate('cover', { bookId: 1, customCover: { mode: 'image', dataUrl: tinyPngDataUrl } });
  assert.strictEqual(reloadedCover.sandbox.LibraryDataAccess.getBookDetail(1).customCover.mode, 'image');
  assert.throws(() => reloadedCover.sandbox.LibraryDemoSandbox.mutate('cover', { bookId: 1, customCover: { mode: 'image', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' } }));
  reloadedCover.sandbox.LibraryDemoSandbox.reset();
  assert.strictEqual(reloadedCover.sandbox.LibraryDataAccess.getBookDetail(1).customCover, null);

  let postedCoverBody = '';
  const realCoverUi = runAppHarness({
    protocol: 'http:',
    hostname: '127.0.0.1',
    search: '',
    includeHttpAdapter: true,
    fetchImpl: async (url, opts) => {
      if (url === '/api/health') return makeOkJsonResponse({ ok: true, mode: 'local-workbench', generation: 'g1-1', localDate: '2026-12-02' });
      if (url === '/api/categories') return makeOkJsonResponse({ ok: true, catalog: { scopeCategoryId: 0, scopeName: '全部', bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 }, categories: [] });
      if (url === '/api/books/covers') return makeOkJsonResponse({ ok: true, covers: {} });
      if (url.startsWith('/api/books?')) return makeOkJsonResponse({ ok: true, scopeCategoryId: 0, scopeName: '全部', keyword: '', scopeSummary: { bookCount: 1, copyCount: 1, borrowedCount: 0, availableCount: 1 }, matchedCount: 1, items: [{ id: 1, categoryId: 1, categoryLabel: '', title: 'CoverBook', author: 'Author', isbn: 'ISBN-1', availability: { total: 1, borrowed: 0, available: 1 }, stockState: 'Available' }] });
      if (url === '/api/books/1/cover' && opts && opts.method === 'POST') {
        postedCoverBody = opts.body;
        return makeOkJsonResponse({ ok: true, bookId: 1, cover: { mode: 'preset', presetId: 'indigo' } });
      }
      throw new Error('Unexpected fetch in realCoverUi: ' + url);
    }
  });
  await flushMicrotasks();
  realCoverUi.clickTarget('edit-cover-btn', { 'data-open-edit-cover': '1' });
  realCoverUi.clickTarget('preset-indigo-btn', { 'data-cover-preset': 'indigo' });
  realCoverUi.clickTarget('cover-save-btn');
  await flushMicrotasks();
  assert(postedCoverBody.includes('mode=preset') && postedCoverBody.includes('presetId=indigo'));
  assert(realCoverUi.getElement('content-pane').innerHTML.includes('ATLAS'));

  console.log('PASS phase13: login/session/lock, host isolation, safe covers, custom cover modal, sandbox CRUD/circulation/fees/history/persistence/reset');
}

async function main() {
  await testPhase13LoginCoversAndSandbox();
  testDemoDataAccessRegression();
  await testHttpAdapterUnit();
  await testHttpCirculationAdapterUnit();
  await testHttpFinesAdapterUnit();
  await testHttpStatisticsAdapterUnit();
  await testModeAndInitBoundaries();
  await testWriteModalTimeoutAndValidationInApp();
  await testRealReadersUiAndModalFlows();
  await testPostSaveRefreshRaceGuards();
  await testRealCirculationUiFlows();
  await testPickerInputPreservationAndStability();
  await testReturnFineAndEligibilitySummaryCases();
  await testReturnLookupContextInvalidation();
  await testRealFinesUiFlows();
  await testRealStatisticsUiFlows();
  await testPhase12IUiAndStaleGeneration();
  await testMinorFixR2PickerAndEligibilityGuards();
  console.log('ALL PHASE 12I UI DATA ACCESS, MANAGEMENT, HISTORY, BACKUP, GENERATION & MINOR FIX R-2/O-1 REGRESSIONS PASSED (DOM stub)');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
