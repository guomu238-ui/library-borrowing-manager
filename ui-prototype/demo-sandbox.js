(function (global) {
  'use strict';
  // 演示库只存在于浏览器内。这个模块绝不调用 fetch，也不认识本机数据文件路径。
  var db = global.LibraryMockData;
  var api = global.LibraryDataAccess;
  if (!db || !api) return;
  var KEY = 'library_demo_sandbox_v1';
  var initial = JSON.parse(JSON.stringify(db));
  var active = false;
  var revision = 0;
  var persisted = true;
  var notice = '';
  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function trim(value) { return String(value || '').trim(); }
  function find(list, id) { return list.find(function (x) { return x.id === Number(id); }); }
  function nextId(list) { return list.reduce(function (n, x) { return Math.max(n, x.id); }, 0) + 1; }
  function diff(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }
  function addDays(day, count) { return new Date(Date.parse(day + 'T00:00:00Z') + count * 86400000).toISOString().slice(0, 10); }
  function validDate(day) {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    var time = Date.parse(day + 'T00:00:00Z');
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day;
  }
  function ensureActive() { if (!active) throw new Error('演示沙盒未启用，不能修改数据。'); }
  function restore(value) { Object.keys(db).forEach(function (k) { delete db[k]; }); Object.keys(value).forEach(function (k) { db[k] = clone(value[k]); }); }

  // 浏览器存档不是 C++ 数据格式；只接受本版本自行导出的结构。损坏存档不影响本机模式。
  function validSnapshot(value) {
    if (!value || value.version !== 1 || !value.data || value.data.asOf !== initial.asOf) return false;
    var data = value.data;
    var names = ['books', 'copies', 'readers', 'loans', 'payments', 'categories'];
    if (!names.every(function (name) {
      if (!Array.isArray(data[name]) || data[name].length > 10000) return false;
      var ids = new Set();
      return data[name].every(function (x) {
        if (!x || !Number.isSafeInteger(x.id) || x.id <= 0 || ids.has(x.id)) return false;
        ids.add(x.id); return true;
      });
    })) return false;
    if (!data.rules || JSON.stringify(data.rules) !== JSON.stringify(initial.rules)) return false;
    if (!data.books.every(function (b) { return typeof b.title === 'string' && typeof b.author === 'string' && typeof b.isbn === 'string' && find(data.categories, b.categoryId); })) return false;
    if (!data.categories.every(function (c) { return typeof c.name === 'string'; })) return false;
    if (!data.readers.every(function (r) { return typeof r.name === 'string' && typeof r.phone === 'string' && typeof r.email === 'string'; })) return false;
    if (!data.copies.every(function (c) { return find(data.books, c.bookId) && typeof c.location === 'string' && (!c.receivedOn || validDate(c.receivedOn)); })) return false;
    var activeCopies = new Set();
    if (!data.loans.every(function (l) {
      var c = find(data.copies, l.copyId);
      if (!l.returnedOn) { if (activeCopies.has(l.copyId)) return false; activeCopies.add(l.copyId); }
      var accrued = l.fineApplicable ? Math.max(0, diff(l.dueOn, l.returnedOn || data.asOf)) * 10 : 0;
      return c && c.bookId === l.bookId && find(data.readers, l.readerId) && Array.isArray(l.renewals) && l.renewals.length <= 2 &&
        l.renewals.every(function (r) { return r && validDate(r.renewedOn) && validDate(r.previousDueOn) && validDate(r.newDueOn); }) &&
        validDate(l.borrowedOn) && validDate(l.dueOn) && l.dueOn >= l.borrowedOn && typeof l.fineApplicable === 'boolean' &&
        (l.returnedOn == null || (validDate(l.returnedOn) && l.returnedOn >= l.borrowedOn)) &&
        Number.isSafeInteger(l.paidCents) && l.paidCents >= 0 && l.paidCents <= accrued;
    })) return false;
    return data.payments.every(function (p) {
      if (!find(data.readers, p.readerId) || !validDate(p.paidOn) || !Number.isSafeInteger(p.totalCents) || p.totalCents <= 0 || !Array.isArray(p.allocations)) return false;
      var total = 0;
      var valid = p.allocations.every(function (a) {
        if (!a || !Number.isSafeInteger(a.amountCents) || a.amountCents <= 0) return false;
        var loan = find(data.loans, a.loanId);
        total += a.amountCents;
        return loan && loan.readerId === p.readerId && Number.isSafeInteger(total);
      });
      return valid && total === p.totalCents;
    });
  }

  function rebuild() {
    db.loans.forEach(function (l) {
      l.renewals = l.renewals || [];
      l.displayState = l.returnedOn ? 'Returned' : (diff(l.dueOn, db.asOf) > 0 ? 'Overdue' : 'Active');
      l.daysDelta = Math.abs(diff(l.dueOn, db.asOf));
      l.overdueDays = l.fineApplicable ? Math.max(0, diff(l.dueOn, l.returnedOn || db.asOf)) : 0;
      l.accruedCents = l.overdueDays * db.rules.dailyFineCents;
      l.paidCents = l.paidCents || 0;
      l.unpaidCents = Math.max(0, l.accruedCents - l.paidCents);
      l.dueHintText = l.returnedOn ? '已归还' : (l.displayState === 'Overdue' ? '逾期 ' + l.daysDelta + ' 天' : (l.daysDelta ? '剩余 ' + l.daysDelta + ' 天' : '今天应还'));
    });
    db.copies.forEach(function (c) {
      var loan = db.loans.find(function (l) { return l.copyId === c.id && !l.returnedOn; });
      c.onLoan = Boolean(loan); c.activeLoanId = loan ? loan.id : null;
    });
    db.books.forEach(function (b) {
      var copies = db.copies.filter(function (c) { return c.bookId === b.id; });
      b.availability = { total: copies.length, borrowed: copies.filter(function (c) { return c.onLoan; }).length,
        available: copies.filter(function (c) { return !c.onLoan && !c.withdrawn; }).length,
        withdrawn: copies.filter(function (c) { return c.withdrawn; }).length };
      b.stockState = !copies.length ? 'NoCopies' : (b.availability.available ? 'Available' : 'AllBorrowed');
    });
    db.readerFineSummaries = {};
    db.readers.forEach(function (r) {
      var loans = db.loans.filter(function (l) { return l.readerId === r.id; });
      var activeLoans = loans.filter(function (l) { return !l.returnedOn; });
      var overdue = activeLoans.filter(function (l) { return l.displayState === 'Overdue'; }).length;
      var unpaid = loans.reduce(function (n, l) { return n + l.unpaidCents; }, 0);
      var status = r.enabled === false ? 'ReaderDisabled' : (overdue ? 'HasOverdue' : (unpaid ? 'HasUnpaidFine' : (activeLoans.length >= 3 ? 'AtLimit' : 'Ok')));
      var reasons = { ReaderDisabled: '读者已停用，仍可还书与缴费', HasOverdue: '存在逾期未还图书，请先归还并结清费用', HasUnpaidFine: '尚有未结清费用，请先办理缴费', AtLimit: '已达到同时在借 3 册的上限', Ok: '无逾期与欠费，可继续借阅' };
      r.eligibility = { evaluationValid: true, status: status, canBorrow: status === 'Ok', activeCount: activeLoans.length, maxActiveLoans: 3, overdueCount: overdue, unpaidFineCents: unpaid, reasonText: reasons[status] };
      db.readerFineSummaries[r.id] = { asOf: db.asOf, overdueLoanCount: overdue, fineLoanIds: loans.map(function (l) { return l.id; }),
        paymentIds: db.payments.filter(function (p) { return p.readerId === r.id; }).map(function (p) { return p.id; }),
        totalAccruedCents: loans.reduce(function (n, l) { return n + l.accruedCents; }, 0),
        totalPaidCents: loans.reduce(function (n, l) { return n + l.paidCents; }, 0), totalUnpaidCents: unpaid };
    });
    db.loans.forEach(function (l) {
      var r = find(db.readers, l.readerId);
      var remaining = diff(db.asOf, l.dueOn);
      var eligible = !l.returnedOn && r.enabled !== false && !r.eligibility.overdueCount && !r.eligibility.unpaidFineCents && l.renewals.length < 2 && remaining >= 0 && remaining <= 15;
      l.renewal = { eligible: eligible, status: eligible ? 'Ok' : 'Unavailable', renewalCount: l.renewals.length, maxRenewals: 2,
        newDueOn: eligible ? addDays(l.dueOn, 30) : null,
        reasonText: eligible ? '处于 0～15 天续借窗口，可顺延 30 天' : '须未归还、未停用、无逾期欠费，且在到期前 15 天内、续借未满两次' };
    });
    var activeLoans = db.loans.filter(function (l) { return !l.returnedOn; }).sort(function (a, b) { return a.dueOn.localeCompare(b.dueOn) || a.id - b.id; });
    var overdueLoans = activeLoans.filter(function (l) { return l.displayState === 'Overdue'; });
    var contacts = db.readers.filter(function (r) { return r.eligibility.overdueCount; }).map(function (r) {
      return { readerId: r.id, overdueCount: r.eligibility.overdueCount, earliestDueOn: overdueLoans.find(function (l) { return l.readerId === r.id; }).dueOn, unpaidCents: r.eligibility.unpaidFineCents };
    }).sort(function (a, b) { return a.earliestDueOn.localeCompare(b.earliestDueOn) || a.readerId - b.readerId; });
    var unpaidReaders = db.readers.filter(function (r) { return r.eligibility.unpaidFineCents > 0; }).map(function (r) { return { readerId: r.id, overdueCount: r.eligibility.overdueCount, unpaidCents: r.eligibility.unpaidFineCents }; }).sort(function (a, b) { return b.unpaidCents - a.unpaidCents || a.readerId - b.readerId; });
    db.overview = { asOf: db.asOf, activeLoanCount: activeLoans.length, activeReaderCount: new Set(activeLoans.map(function (l) { return l.readerId; })).size,
      overdueLoanCount: overdueLoans.length, overdueReaderCount: contacts.length, activeLoanIdsSorted: activeLoans.map(function (l) { return l.id; }), overdueLoanIdsSorted: overdueLoans.map(function (l) { return l.id; }), overdueContacts: contacts,
      unpaidFinesOverview: { unpaidReaderCount: unpaidReaders.length, totalUnpaidCents: unpaidReaders.reduce(function (n, r) { return n + r.unpaidCents; }, 0), items: unpaidReaders } };
    db.rankings = {};
    ['AllTime', 'Last30Days'].forEach(function (scope) {
      var start = scope === 'Last30Days' ? addDays(db.asOf, -29) : '';
      var counts = {};
      db.loans.filter(function (l) { return l.borrowedOn <= db.asOf && (!start || l.borrowedOn >= start); }).forEach(function (l) { counts[l.bookId] = (counts[l.bookId] || 0) + 1; });
      var items = Object.keys(counts).map(function (id) { return { bookId: Number(id), borrowCount: counts[id] }; }).sort(function (a, b) { return b.borrowCount - a.borrowCount || a.bookId - b.bookId; });
      db.rankings[scope] = { scope: scope, asOf: db.asOf, rangeStart: start, rangeEnd: db.asOf, matchedBookCount: items.length, totalBorrowCount: items.reduce(function (n, x) { return n + x.borrowCount; }, 0), items: items };
    });
  }
  function snapshot() { ensureActive(); return { version: 1, environment: 'browser-demo-only', data: clone(db) }; }
  function persist() {
    revision += 1;
    try { global.localStorage.setItem(KEY, JSON.stringify(snapshot())); persisted = true; notice = ''; }
    catch (_ignore) { persisted = false; notice = '浏览器存储不可用，本次修改仅保留在当前页面，关闭或刷新后可能丢失。'; }
  }
  function initialize() {
    if (active) return;
    if (!global.LibraryLoginView || global.LibraryLoginView.resolveMode(global.location) !== 'demo') throw new Error('真实模式禁止启用演示存档。');
    active = true;
    try {
      var raw = global.localStorage.getItem(KEY);
      if (raw) {
        var saved = JSON.parse(raw);
        if (!validSnapshot(saved)) throw new Error('Invalid sandbox snapshot');
        restore(saved.data); rebuild();
      }
    } catch (_ignore) {
      restore(initial); persisted = false;
      notice = '浏览器存档不可用或已损坏，已使用初始演示书库；本机数据不受影响。';
    }
    if (!db.readers.some(function (r) { return r.enabled === false; })) {
      db.readers.push({ id: nextId(db.readers), name: '陆知遥（停用示例）', phone: '13900001007', email: '', legacyContact: '', enabled: false,
        eligibility: { evaluationValid: true, status: 'ReaderDisabled', canBorrow: false, activeCount: 0, maxActiveLoans: 3, overdueCount: 0, unpaidFineCents: 0, reasonText: '读者已停用，仍可还书与缴费' } });
      db.readerFineSummaries[db.readers[db.readers.length - 1].id] = { asOf: db.asOf, overdueLoanCount: 0, fineLoanIds: [], paymentIds: [], totalAccruedCents: 0, totalPaidCents: 0, totalUnpaidCents: 0 };
    }
  }
  function reset() {
    ensureActive(); restore(initial); active = false;
    try { global.localStorage.removeItem(KEY); } catch (_ignore) {}
    initialize(); persist();
  }
  function mutate(kind, fields) {
    ensureActive(); fields = fields || {};
    var title = trim(fields.title), author = trim(fields.author), isbn = trim(fields.isbn);
    var target, id;
    if (kind === 'book' || kind === 'editBook') {
      if (!title || !author || !isbn) throw new Error('书名、作者和 ISBN 均须填写。');
      if (db.books.some(function (b) { return b.isbn === isbn && b.id !== Number(fields.id); })) throw new Error('此 ISBN 已存在，请给已有书籍增加馆藏。');
      if (!find(db.categories, fields.categoryId)) throw new Error('请选择有效分类。');
      target = kind === 'editBook' ? find(db.books, fields.id) : { id: nextId(db.books) };
      if (!target) throw new Error('未找到这本书。');
      target.title = title; target.author = author; target.isbn = isbn; target.categoryId = Number(fields.categoryId);
      if (kind === 'book') db.books.push(target);
      id = target.id;
    } else if (kind === 'reader') {
      if (!trim(fields.name) || !/^1[0-9]{10}$/.test(trim(fields.phone))) throw new Error('姓名必填，手机号须为 11 位、以 1 开头的数字。');
      if (trim(fields.email) && (!/^[\x21-\x7e]+$/.test(trim(fields.email)) || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(trim(fields.email)))) throw new Error('邮箱选填；填写时请使用常见 ASCII 邮箱格式。');
      target = { id: nextId(db.readers), name: trim(fields.name), phone: trim(fields.phone), email: trim(fields.email), legacyContact: '', enabled: true };
      db.readers.push(target); id = target.id;
    } else if (kind === 'copy') {
      if (!find(db.books, fields.bookId)) throw new Error('请选择已有书籍。');
      target = { id: nextId(db.copies), bookId: Number(fields.bookId), receivedOn: db.asOf, location: trim(fields.location), withdrawn: false };
      db.copies.push(target); id = target.id;
    } else if (kind === 'cover') {
      target = find(db.books, fields.bookId);
      if (!target) throw new Error('未找到指定的演示书籍。');
      var cover = fields.customCover || { mode: 'auto' };
      if (cover.mode === 'auto') {
        delete target.customCover;
      } else if (cover.mode === 'preset') {
        var preset = global.LibraryBookCovers && global.LibraryBookCovers.getPreset ? global.LibraryBookCovers.getPreset(cover.presetId) : null;
        if (!preset) throw new Error('无效的封面主题预设。');
        target.customCover = { mode: 'preset', presetId: preset.id };
      } else if (cover.mode === 'image') {
        var dataUrl = String(cover.dataUrl || '');
        var safeImg = global.LibraryBookCovers && global.LibraryBookCovers.isSafeImageSource ? global.LibraryBookCovers.isSafeImageSource(dataUrl) : false;
        if (!safeImg || dataUrl.indexOf('data:image/') !== 0 || dataUrl.length > 480000) {
          throw new Error('演示图片需为压缩后的 PNG/JPEG/WebP 图片（不超过 350 KB）。');
        }
        target.customCover = { mode: 'image', dataUrl: dataUrl };
      } else {
        throw new Error('不支持的封面设置模式。');
      }
      id = target.id;
    } else throw new Error('不支持的演示操作。');
    rebuild(); persist(); return id;
  }
  // 保留现有预检接口；确认时重新校验，旧单据或重复确认不能再次修改状态。
  var previewNames = { borrow: 'previewBorrow', return: 'previewReturn', renew: 'previewRenew', settle: 'previewSettleFines' };
  Object.keys(previewNames).forEach(function (kind) {
    var name = previewNames[kind], original = api[name];
    api[name] = function () {
      var args = Array.prototype.slice.call(arguments);
      var result = original.apply(api, args);
      if (result.ok) {
        result.sandboxAction = { kind: kind, args: args, revision: revision };
        if (active) { result.submitLabel = '确认办理（仅演示沙盒）'; result.note = '仅修改浏览器演示存档，不会提交本机后台，也不会产生真实收款。'; }
      }
      return result;
    };
  });
  function commit(preview) {
    ensureActive();
    var action = preview && preview.sandboxAction;
    if (!action || action.revision !== revision) throw new Error('演示数据已变化，请重新预览确认。');
    var fresh = api[previewNames[action.kind]].apply(api, action.args);
    if (!fresh.ok) throw new Error(fresh.reason);
    var loan, id;
    if (action.kind === 'borrow') {
      var copy = find(db.copies, action.args[1]);
      if (copy.withdrawn) throw new Error('这册馆藏已下架。');
      loan = { id: nextId(db.loans), readerId: Number(action.args[0]), copyId: copy.id, bookId: copy.bookId, borrowedOn: db.asOf, dueOn: addDays(db.asOf, 30), returnedOn: null, fineApplicable: true, paidCents: 0, renewals: [] };
      db.loans.push(loan); id = loan.id;
    } else if (action.kind === 'return') {
      loan = find(db.loans, action.args[0]); loan.returnedOn = db.asOf; id = loan.id;
    } else if (action.kind === 'renew') {
      loan = find(db.loans, action.args[0]);
      loan.renewals.push({ renewedOn: db.asOf, previousDueOn: loan.dueOn, newDueOn: addDays(loan.dueOn, 30) }); loan.dueOn = addDays(loan.dueOn, 30); id = loan.id;
    } else {
      var readerId = Number(action.args[0]), allocations = [], total = 0;
      db.loans.filter(function (l) { return l.readerId === readerId && l.unpaidCents > 0; }).forEach(function (l) { allocations.push({ loanId: l.id, amountCents: l.unpaidCents }); total += l.unpaidCents; l.paidCents += l.unpaidCents; });
      var payment = { id: nextId(db.payments), readerId: readerId, paidOn: db.asOf, totalCents: total, allocations: allocations };
      db.payments.push(payment); id = payment.id;
    }
    rebuild(); persist(); return id;
  }

  function history(kind, id) {
    ensureActive();
    return db.loans.filter(function (l) { return Number(l[kind === 'reader' ? 'readerId' : (kind === 'book' ? 'bookId' : 'copyId')]) === Number(id); }).map(function (l) {
      return { loan: clone(l), reader: clone(find(db.readers, l.readerId)), book: clone(find(db.books, l.bookId)), payments: clone(db.payments.filter(function (p) { return p.readerId === l.readerId && (p.allocations || []).some(function (a) { return a.loanId === l.id; }); })) };
    }).sort(function (a, b) { return b.loan.id - a.loan.id; });
  }
  function createView(host) {
    var esc = host.esc;
    var queryKind = 'reader', queryId = 101;
    var modalKind = '', editId = null;
    var previousFocus = null;
    function el(id) { return global.document.getElementById(id); }
    function options(list, textKey, selected) {
      return list.map(function (item) { return '<option value="' + item.id + '"' + (item.id === selected ? ' selected' : '') + '>' + (item.isSystem ? '暂不指定分类（在“全部”中可见）' : '#' + item.id + ' ' + esc(item[textKey])) + '</option>'; }).join('');
    }
    function note() {
      return '<div class="demo-workspace-note">在线演示 · 浏览器沙盒 · 固定演练日期 ' + esc(db.asOf) + '。' + esc(notice || '操作不会发送至本机后台；同一浏览器下可保存试玩进度。') + '</div>';
    }
    function toolbar(page) {
      return note() + '<div class="demo-actions">' + (page === 'books'
        ? '<button class="btn btn-primary btn-sm" type="button" data-demo-create="book">+ 新增演示书籍</button><button class="btn btn-secondary btn-sm" type="button" data-demo-create="copy">+ 增加演示馆藏</button>'
        : '<button class="btn btn-primary btn-sm" type="button" data-demo-create="reader">+ 新增演示读者</button>') + '</div>';
    }
    function renderPage(page) {
      if (page === 'backup') {
        host.dom.contentPane.innerHTML = note() + '<div class="panel-card"><h3>演示存档与重置</h3><p>这份存档只包含当前浏览器的虚构演示书库，与本机正式库及其 .libbak 备份完全独立。</p>' +
          '<div class="kpi-grid"><div class="kpi-box"><div class="kpi-label">演示书籍</div><div class="kpi-value">' + db.books.length + '</div></div><div class="kpi-box"><div class="kpi-label">演示读者</div><div class="kpi-value">' + db.readers.length + '</div></div></div>' +
          '<p>存档状态：' + esc(persisted ? '浏览器本地存档可用' : notice) + '</p><div class="demo-actions"><button class="btn btn-primary" type="button" id="demo-export-btn">导出演示 JSON 快照</button><button class="btn btn-danger" type="button" id="demo-reset-ask-btn">重置初始演示数据</button></div><div id="demo-reset-confirm" hidden><p>重置会清除当前浏览器的试玩修改，恢复初始演示书库。</p><button class="btn btn-danger" type="button" id="demo-reset-confirm-btn">确认重置演示库</button> <button class="btn btn-secondary" type="button" id="demo-reset-cancel-btn">取消</button></div><p id="demo-export-status" role="status" aria-live="polite"></p></div>';
        return;
      }
      var list = queryKind === 'reader' ? db.readers : (queryKind === 'book' ? db.books : db.copies);
      if (!find(list, queryId)) queryId = list.length ? list[0].id : 0;
      var rows = history(queryKind, queryId);
      host.dom.contentPane.innerHTML = note() + '<div class="panel-card"><h3>完整借阅与缴费流水</h3><form id="demo-history-form" class="search-form"><label for="demo-history-kind" class="sr-only">查询类型</label><select id="demo-history-kind" class="select-input">' +
        ['reader', 'book', 'copy'].map(function (kind, index) { return '<option value="' + kind + '"' + (kind === queryKind ? ' selected' : '') + '>' + ['按读者', '按书籍', '按馆藏'][index] + '</option>'; }).join('') +
        '</select><label for="demo-history-id" class="sr-only">选择查询对象</label><select id="demo-history-id" class="select-input">' + options(list.map(function (x) { return { id: x.id, name: x.name || x.title || ('馆藏（书籍 #' + x.bookId + '）') }; }), 'name', queryId) + '</select><button class="btn btn-primary" type="submit">查看历史</button></form><p class="field-hint">共 ' + rows.length + ' 条；正常归还的 0 元记录、续借事件与缴费分摊均保留。</p>' +
        (rows.length ? '<div class="table-wrap"><table class="data-table demo-history-table"><thead><tr><th>借阅 / 馆藏</th><th>书籍 / 读者</th><th>借出 → 应还 / 归还</th><th>续借与缴费流水</th></tr></thead><tbody>' + rows.map(function (row) {
          var l = row.loan;
          var renewals = l.renewals.map(function (r) { return '<div>续借 ' + esc(r.renewedOn) + '：' + esc(r.previousDueOn) + ' → ' + esc(r.newDueOn) + '</div>'; }).join('');
          var payments = row.payments.map(function (p) {
            return '<div>缴费 #' + p.id + ' · ' + esc(p.paidOn) + ' · 分摊 ' + esc(api.formatYuan(p.allocations.filter(function (a) { return a.loanId === l.id; }).reduce(function (n, a) { return n + a.amountCents; }, 0))) + '</div>';
          }).join('');
          return '<tr><td>#' + l.id + '<div class="cell-sub">馆藏 #' + l.copyId + '</div></td><td>' + esc(row.book.title) + '<div class="cell-sub">#' + row.reader.id + ' ' + esc(row.reader.name) + '</div></td><td>' + esc(l.borrowedOn) + ' → ' + esc(l.dueOn) + '<div class="cell-sub">' + esc(l.returnedOn ? '归还：' + l.returnedOn : l.dueHintText) + '</div></td><td>' + renewals + payments + '<div>应收 ' + esc(api.formatYuan(l.accruedCents)) + ' / 未结清 ' + esc(api.formatYuan(l.unpaidCents)) + '</div>' + (!renewals && !payments ? '<div class="cell-sub">无续借或缴费事件</div>' : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '<div class="empty-box"><img src="assets/empty-shelf.svg" class="empty-illustration" alt="空书架">此对象暂无借阅记录</div>') + '</div>';
    }
    function closeModal() {
      el('demo-modal-backdrop').hidden = true;
      el('demo-modal-body').innerHTML = '';
      modalKind = ''; editId = null;
      host.dom.appShell.inert = false;
      host.dom.appShell.removeAttribute('aria-hidden');
      if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus();
      previousFocus = null;
    }
    function openModal(kind, id) {
      previousFocus = global.document.activeElement;
      modalKind = kind; editId = id || null;
      var book = kind === 'editBook' ? find(db.books, id) : {};
      if (!book) return;
      var body = '';
      function input(name, label, value, required) { return '<label>' + label + '<input class="text-input" name="' + name + '" value="' + esc(value || '') + '" maxlength="250"' + (required ? ' required' : '') + '></label>'; }
      if (kind === 'book' || kind === 'editBook') body = input('title', '书名', book.title, true) + input('author', '作者', book.author, true) + input('isbn', 'ISBN（非空且不可重复）', book.isbn, true) + '<label>分类<select class="select-input" name="categoryId">' + options(db.categories, 'name', book.categoryId || 1) + '</select></label>';
      else if (kind === 'reader') body = input('name', '读者姓名', '', true) + input('phone', '手机号（必填）', '', true) + input('email', '邮箱（选填）', '', false);
      else body = '<label>所属书籍<select class="select-input" name="bookId">' + options(db.books, 'title', 1) + '</select></label>' + input('location', '存放位置（选填）', '', false);
      el('demo-modal-title').textContent = { book: '新增演示书籍', editBook: '编辑演示书籍', reader: '新增演示读者', copy: '增加演示馆藏' }[kind];
      var extraCoverBtn = kind === 'editBook'
        ? '<div class="demo-actions" style="margin:0 0 10px;"><button type="button" class="btn btn-secondary btn-sm" data-open-edit-cover="' + esc(book.id) + '">修改本书封面 / 图片 →</button></div>'
        : '';
      el('demo-modal-body').innerHTML = '<p class="field-hint">仅修改浏览器演示数据，不影响本机正式库。</p>' + extraCoverBtn + '<form id="demo-sandbox-form" class="demo-form">' + body + '<p id="demo-form-error" class="field-error" role="status" aria-live="polite"></p><button type="submit" class="btn btn-primary">保存到演示沙盒</button></form>';
      el('demo-modal-backdrop').hidden = false;
      host.dom.appShell.inert = true;
      host.dom.appShell.setAttribute('aria-hidden', 'true');
      el('demo-modal-close-btn').focus();
    }
    function handleClick(target) {
      var create = target.closest('[data-demo-create]');
      var edit = target.closest('[data-demo-edit-book]');
      if (create) { openModal(create.getAttribute('data-demo-create')); return true; }
      if (edit) { openModal('editBook', Number(edit.getAttribute('data-demo-edit-book'))); return true; }
      if (target.id === 'demo-modal-close-btn' || target.id === 'demo-modal-backdrop') { closeModal(); return true; }
      if (target.id === 'reset-demo-btn') { host.goToBackup(); return true; }
      if (target.id === 'demo-reset-ask-btn' || target.id === 'demo-reset-cancel-btn') { el('demo-reset-confirm').hidden = target.id === 'demo-reset-cancel-btn'; return true; }
      if (target.id === 'demo-reset-confirm-btn') { reset(); host.onReset(); host.announce('已恢复初始演示数据'); return true; }
      if (target.id === 'demo-export-btn') {
        var url = global.URL.createObjectURL(new global.Blob([JSON.stringify(snapshot(), null, 2)], { type: 'application/json;charset=utf-8' }));
        var link = global.document.createElement('a'); link.href = url; link.download = 'library-demo-snapshot.json';
        global.document.body.appendChild(link); link.click(); link.remove();
        global.setTimeout(function () { global.URL.revokeObjectURL(url); }, 1000);
        el('demo-export-status').textContent = '已导出演示 JSON 快照；不包含本机正式库。'; return true;
      }
      return false;
    }
    function handleSubmit(form) {
      if (form.id === 'demo-history-form') { queryKind = el('demo-history-kind').value; queryId = Number(el('demo-history-id').value); renderPage('history'); return true; }
      if (form.id !== 'demo-sandbox-form') return false;
      var fields = {};
      var inputs = form.querySelectorAll('[name]');
      for (var i = 0; i < inputs.length; i++) fields[inputs[i].name] = inputs[i].value;
      if (editId) fields.id = editId;
      try { mutate(modalKind, fields); closeModal(); host.render(); host.announce(persisted ? '已保存到浏览器演示存档' : notice); }
      catch (error) { el('demo-form-error').textContent = error.message; }
      return true;
    }
    return { toolbar: toolbar, renderPage: renderPage, handleClick: handleClick, handleSubmit: handleSubmit, closeModal: closeModal,
      handleKeyDown: function (event) {
        if (el('demo-modal-backdrop').hidden) return false;
        if (event.key === 'Escape') { event.preventDefault(); closeModal(); return true; }
        if (event.key === 'Tab') {
          var controls = el('demo-modal-backdrop').querySelectorAll('button, input, select');
          if (controls.length && event.shiftKey && global.document.activeElement === controls[0]) { event.preventDefault(); controls[controls.length - 1].focus(); }
          else if (controls.length && !event.shiftKey && global.document.activeElement === controls[controls.length - 1]) { event.preventDefault(); controls[0].focus(); }
        }
        return true;
      },
      handleChange: function (target) { if (target.id === 'demo-history-kind') { queryKind = target.value; queryId = 0; renderPage('history'); return true; } return false; } };
  }
  global.LibraryDemoSandbox = { initialize: initialize, reset: reset, mutate: mutate, commit: commit, history: history, snapshot: snapshot, createView: createView,
    getStatus: function () { return { persisted: persisted, notice: notice }; } };
})(window);
