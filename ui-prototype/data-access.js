(function (global) {
  'use strict';

  var db = global.LibraryMockData;
  if (!db) {
    throw new Error('LibraryMockData must be loaded before LibraryDataAccess');
  }

  function trimSpaces(str) {
    return String(str || '').replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
  }

  function toLowerAscii(str) {
    return String(str || '').replace(/[A-Z]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) + 32);
    });
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function formatYuan(cents) {
    var safe = typeof cents === 'number' && isFinite(cents) ? Math.trunc(cents) : 0;
    var sign = safe < 0 ? '-' : '';
    var abs = Math.abs(safe);
    var yuan = Math.floor(abs / 100);
    var fen = abs % 100;
    return sign + '¥' + yuan + '.' + (fen < 10 ? '0' + fen : String(fen));
  }

  function findBookRaw(bookId) {
    return db.books.find(function (b) { return b.id === bookId; }) || null;
  }

  function findCategoryRaw(categoryId) {
    return db.categories.find(function (c) { return c.id === categoryId; }) || null;
  }

  function findReaderRaw(readerId) {
    return db.readers.find(function (r) { return r.id === readerId; }) || null;
  }

  function findLoanRaw(loanId) {
    return db.loans.find(function (l) { return l.id === loanId; }) || null;
  }

  function findCopyRaw(copyId) {
    return db.copies.find(function (c) { return c.id === copyId; }) || null;
  }

  // 与后端规则一致：暂未指定分类的书籍在普通界面不展示“未分类”标签
  function publicCategoryName(categoryId) {
    var cat = findCategoryRaw(categoryId);
    if (!cat || cat.isSystem) {
      return '';
    }
    return cat.name;
  }

  function stockBadgeInfo(book) {
    if (book.stockState === 'NoCopies' || book.availability.total === 0) {
      return {
        code: 'NoCopies',
        text: '本馆暂未收藏',
        tone: 'neutral'
      };
    }
    if (book.stockState === 'AllBorrowed' || book.availability.available === 0) {
      return {
        code: 'AllBorrowed',
        text: '当前暂无可借馆藏',
        tone: 'warn'
      };
    }
    return {
      code: 'Available',
      text: '可借 ' + book.availability.available + ' 册',
      tone: 'ok'
    };
  }

  function formatContactFields(reader) {
    var phoneTrim = trimSpaces(reader.phone);
    var emailTrim = trimSpaces(reader.email);
    var legacyTrim = trimSpaces(reader.legacyContact);
    var last4 = phoneTrim.length >= 4 ? phoneTrim.slice(-4) : phoneTrim;
    return {
      hasPhone: phoneTrim.length > 0,
      phoneText: phoneTrim.length > 0 ? phoneTrim : '手机号待补齐',
      phoneLast4: last4,
      phoneShortText: phoneTrim.length > 0 ? ('尾号 ' + last4) : '手机号待补齐',
      hasEmail: emailTrim.length > 0,
      emailText: emailTrim.length > 0 ? emailTrim : '未填写',
      hasLegacy: legacyTrim.length > 0,
      legacyText: legacyTrim.length > 0 ? (legacyTrim + '（旧联系资料，待核实）') : ''
    };
  }

  function enrichBook(book) {
    var copies = db.copies.filter(function (c) { return c.bookId === book.id; });
    return {
      id: book.id,
      categoryId: book.categoryId,
      categoryLabel: publicCategoryName(book.categoryId),
      title: book.title,
      author: book.author,
      isbn: book.isbn,
      customCover: book.customCover ? clone(book.customCover) : null,
      availability: clone(book.availability),
      stockState: book.stockState,
      stockBadge: stockBadgeInfo(book),
      summaryText: '馆藏 ' + book.availability.total + ' 册，已借出 ' + book.availability.borrowed + ' 册' + (book.availability.withdrawn ? '，已下架 ' + book.availability.withdrawn + ' 册' : '') + '，可借 ' + book.availability.available + ' 册',
      copyIds: copies.map(function (c) { return c.id; })
    };
  }

  function enrichLoan(loan) {
    var book = findBookRaw(loan.bookId);
    var reader = findReaderRaw(loan.readerId);
    var copy = findCopyRaw(loan.copyId);
    return {
      id: loan.id,
      readerId: loan.readerId,
      readerName: reader ? reader.name : '未知读者',
      copyId: loan.copyId,
      bookId: loan.bookId,
      bookTitle: book ? book.title : '未知书籍',
      borrowedOn: loan.borrowedOn,
      dueOn: loan.dueOn,
      returnedOn: loan.returnedOn,
      copyLocation: copy && trimSpaces(copy.location) ? copy.location : '存放位置未登记',
      displayState: loan.displayState,
      daysDelta: loan.daysDelta,
      dueHintText: loan.dueHintText,
      fineApplicable: loan.fineApplicable,
      overdueDays: loan.overdueDays,
      accruedCents: loan.accruedCents,
      paidCents: loan.paidCents,
      unpaidCents: loan.unpaidCents,
      renewals: clone(loan.renewals || []),
      renewalCount: (loan.renewals || []).length,
      renewal: loan.renewal ? clone(loan.renewal) : null
    };
  }

  function getMeta() {
    return {
      asOf: db.asOf,
      rules: clone(db.rules),
      bannerText: '界面原型 · 演示数据（统计基准日：' + db.asOf + '）'
    };
  }

  function listCategories() {
    var catalog = {
      id: 0,
      name: '全部',
      isOverview: true,
      bookCount: db.books.length,
      copyCount: 0,
      borrowedCount: 0,
      availableCount: 0
    };
    db.books.forEach(function (b) {
      catalog.copyCount += b.availability.total;
      catalog.borrowedCount += b.availability.borrowed;
      catalog.availableCount += b.availability.available;
    });

    var normalCategories = db.categories
      .filter(function (c) { return !c.isSystem; })
      .map(function (c) {
        var inCat = db.books.filter(function (b) { return b.categoryId === c.id; });
        var copies = 0;
        var borrowed = 0;
        var available = 0;
        inCat.forEach(function (b) {
          copies += b.availability.total;
          borrowed += b.availability.borrowed;
          available += b.availability.available;
        });
        return {
          id: c.id,
          name: c.name,
          isOverview: false,
          bookCount: inCat.length,
          copyCount: copies,
          borrowedCount: borrowed,
          availableCount: available
        };
      });

    return {
      catalog: catalog,
      categories: normalCategories
    };
  }

  function listBooks(params) {
    var opts = params || {};
    var scopeId = typeof opts.categoryId === 'number' ? opts.categoryId : 0;
    var rawKw = trimSpaces(opts.keyword || '');
    var kw = rawKw.toLowerCase();

    var scopedBooks = db.books.filter(function (b) {
      if (scopeId === 0) {
        return true;
      }
      return b.categoryId === scopeId;
    });

    var filtered = scopedBooks.filter(function (b) {
      if (!kw) {
        return true;
      }
      return b.title.toLowerCase().indexOf(kw) !== -1 ||
             b.author.toLowerCase().indexOf(kw) !== -1;
    });

    var totals = { bookCount: scopedBooks.length, copyCount: 0, borrowedCount: 0, availableCount: 0 };
    scopedBooks.forEach(function (b) {
      totals.copyCount += b.availability.total;
      totals.borrowedCount += b.availability.borrowed;
      totals.availableCount += b.availability.available;
    });

    return {
      scopeCategoryId: scopeId,
      scopeName: scopeId === 0 ? '全部' : (publicCategoryName(scopeId) || '全部'),
      keyword: rawKw,
      scopeSummary: totals,
      items: filtered.map(enrichBook)
    };
  }

  // 供借出办理的书籍搜索组件使用：纯数字既参与精确书籍编号匹配，也参与书名／作者关键词匹配（并集按 ID 去重升序）
  function findBooksForPicker(params) {
    var opts = params || {};
    var rawKw = trimSpaces(opts.keyword || '');
    var kwLower = toLowerAscii(rawKw);
    var isPositiveInt = /^[0-9]+$/.test(rawKw) && parseInt(rawKw, 10) > 0;
    var numericId = isPositiveInt ? parseInt(rawKw, 10) : null;

    var seenIds = {};
    var matched = [];
    db.books.forEach(function (b) {
      if (seenIds[b.id]) {
        return;
      }
      var isMatch = !rawKw ||
        (isPositiveInt && b.id === numericId) ||
        toLowerAscii(b.title).indexOf(kwLower) !== -1 ||
        toLowerAscii(b.author).indexOf(kwLower) !== -1;
      if (isMatch) {
        seenIds[b.id] = true;
        matched.push(b);
      }
    });

    matched.sort(function (a, b) {
      return a.id - b.id;
    });

    return {
      keyword: rawKw,
      items: matched.map(enrichBook)
    };
  }

  function getBookDetail(bookId) {
    var book = findBookRaw(bookId);
    if (!book) {
      return null;
    }
    var detail = enrichBook(book);
    var copies = db.copies
      .filter(function (c) { return c.bookId === book.id; })
      .map(function (c) {
        var loan = c.activeLoanId ? findLoanRaw(c.activeLoanId) : null;
        var borrower = loan ? findReaderRaw(loan.readerId) : null;
        return {
          id: c.id,
          bookId: c.bookId,
          receivedOn: c.receivedOn || '',
          receivedOnText: c.receivedOn ? c.receivedOn : '入库日期未登记',
          location: trimSpaces(c.location),
          locationText: trimSpaces(c.location) ? trimSpaces(c.location) : '存放位置未登记',
          onLoan: Boolean(c.onLoan),
          withdrawn: Boolean(c.withdrawn),
          statusText: c.withdrawn ? '已下架' : (c.onLoan ? '已借出' : '可借'),
          activeLoanId: c.activeLoanId || null,
          borrowerId: borrower ? borrower.id : null,
          borrowerName: borrower ? borrower.name : '',
          dueOn: loan ? loan.dueOn : '',
          isOverdue: loan ? loan.displayState === 'Overdue' : false
        };
      });
    detail.copies = copies;
    return detail;
  }

  function findReaders(params) {
    var opts = params || {};
    var rawKw = trimSpaces(opts.keyword || '');
    var filterMode = opts.filterMode || 'all';
    var kwLower = toLowerAscii(rawKw);
    var isPositiveInt = /^[0-9]+$/.test(rawKw) && parseInt(rawKw, 10) > 0;
    var numericId = isPositiveInt ? parseInt(rawKw, 10) : null;

    var matched = db.readers.filter(function (r) {
      if (filterMode === 'missingPhone' && trimSpaces(r.phone) !== '') {
        return false;
      }
      if (filterMode === 'restricted' && r.eligibility.canBorrow) {
        return false;
      }
      if (!rawKw) {
        return true;
      }
      if (isPositiveInt) {
        return r.id === numericId;
      }
      return toLowerAscii(r.name).indexOf(kwLower) !== -1;
    }).slice().sort(function (a, b) {
      return a.id - b.id;
    });

    return {
      keyword: rawKw,
      filterMode: filterMode,
      totalReaders: db.readers.length,
      items: matched.map(function (r) {
        var eligibleRenewCount = db.loans.filter(function (l) {
          return !l.returnedOn && l.readerId === r.id && l.renewal && l.renewal.eligible;
        }).length;
        return {
          id: r.id,
          name: r.name,
          contact: formatContactFields(r),
          eligibility: clone(r.eligibility),
          unpaidYuan: formatYuan(r.eligibility.unpaidFineCents),
          eligibleRenewCount: eligibleRenewCount
        };
      })
    };
  }

  function getReaderLoans(readerId) {
    var reader = findReaderRaw(readerId);
    if (!reader) {
      return null;
    }
    var allLoans = db.loans
      .filter(function (l) { return l.readerId === readerId; })
      .map(enrichLoan);
    var active = allLoans.filter(function (l) { return !l.returnedOn; });
    var history = allLoans.slice().sort(function (a, b) { return a.id - b.id; });
    return {
      readerId: reader.id,
      readerName: reader.name,
      activeLoans: active,
      allLoans: history
    };
  }

  function getReaderFees(readerId) {
    var reader = findReaderRaw(readerId);
    var summary = db.readerFineSummaries[readerId];
    if (!reader || !summary) {
      return null;
    }
    var items = summary.fineLoanIds
      .map(findLoanRaw)
      .filter(Boolean)
      .map(function (l) {
        var book = findBookRaw(l.bookId);
        var feeNote = !l.fineApplicable
          ? '启用前已归还，不追收'
          : (l.returnedOn
              ? (l.unpaidCents > 0 ? '已归还，欠费已固定待结清' : '已归还且未产生／已结清费用')
              : (l.displayState === 'Overdue' ? '未归还，每日累计 +¥0.10（至 ' + db.asOf + '）' : '未归还，尚未逾期'));
        return {
          loanId: l.id,
          copyId: l.copyId,
          bookId: l.bookId,
          bookTitle: book ? book.title : '未知书籍',
          borrowedOn: l.borrowedOn,
          dueOn: l.dueOn,
          returnedOn: l.returnedOn,
          fineApplicable: l.fineApplicable,
          overdueCurrently: l.displayState === 'Overdue',
          overdueDays: l.overdueDays,
          accruedCents: l.accruedCents,
          paidCents: l.paidCents,
          unpaidCents: l.unpaidCents,
          feeNote: feeNote
        };
      });

    var payments = summary.paymentIds
      .map(function (pid) {
        return db.payments.find(function (p) { return p.id === pid; }) || null;
      })
      .filter(Boolean)
      .map(clone);

    return {
      status: 'Ok',
      asOf: summary.asOf,
      readerId: reader.id,
      readerName: reader.name,
      contact: formatContactFields(reader),
      eligibility: clone(reader.eligibility),
      overdueLoanCount: summary.overdueLoanCount,
      totalAccruedCents: summary.totalAccruedCents,
      totalPaidCents: summary.totalPaidCents,
      totalUnpaidCents: summary.totalUnpaidCents,
      items: items,
      payments: payments
    };
  }

  function getReaderDetail(readerId) {
    var reader = findReaderRaw(readerId);
    if (!reader) {
      return null;
    }
    var loansData = getReaderLoans(readerId);
    var feesData = getReaderFees(readerId);
    return {
      id: reader.id,
      name: reader.name,
      contact: formatContactFields(reader),
      eligibility: clone(reader.eligibility),
      activeLoans: loansData.activeLoans,
      allLoans: loansData.allLoans,
      fees: feesData
    };
  }

  function getOverview(tab) {
    var snap = db.overview;
    var activeItems = snap.activeLoanIdsSorted
      .map(findLoanRaw)
      .filter(Boolean)
      .map(enrichLoan);
    var overdueItems = snap.overdueLoanIdsSorted
      .map(findLoanRaw)
      .filter(Boolean)
      .map(enrichLoan);
    var contactItems = snap.overdueContacts.map(function (item) {
      var r = findReaderRaw(item.readerId);
      return {
        readerId: item.readerId,
        readerName: r ? r.name : '未知读者',
        contact: r ? formatContactFields(r) : formatContactFields({}),
        overdueCount: item.overdueCount,
        earliestDueOn: item.earliestDueOn,
        unpaidCents: item.unpaidCents
      };
    });
    var unpaidItems = snap.unpaidFinesOverview.items.map(function (item) {
      var r = findReaderRaw(item.readerId);
      return {
        readerId: item.readerId,
        readerName: r ? r.name : '未知读者',
        contact: r ? formatContactFields(r) : formatContactFields({}),
        overdueCount: item.overdueCount,
        unpaidCents: item.unpaidCents
      };
    });

    return {
      asOf: snap.asOf,
      tab: tab || 'active',
      summary: {
        activeLoanCount: snap.activeLoanCount,
        activeReaderCount: snap.activeReaderCount,
        overdueLoanCount: snap.overdueLoanCount,
        overdueReaderCount: snap.overdueReaderCount,
        unpaidReaderCount: snap.unpaidFinesOverview.unpaidReaderCount,
        totalUnpaidCents: snap.unpaidFinesOverview.totalUnpaidCents
      },
      allActiveLoans: activeItems,
      overdueLoans: overdueItems,
      overdueContacts: contactItems,
      unpaidFines: unpaidItems
    };
  }

  function getRanking(params) {
    var opts = params || {};
    var scope = opts.scope === 'Last30Days' ? 'Last30Days' : 'AllTime';
    var topOnly = opts.topOnly !== false;
    var raw = db.rankings[scope];
    var mapped = raw.items.map(function (entry, idx) {
      var book = findBookRaw(entry.bookId);
      var enriched = book ? enrichBook(book) : null;
      return {
        rank: idx + 1,
        bookId: entry.bookId,
        title: enriched ? enriched.title : '未知书籍',
        author: enriched ? enriched.author : '',
        categoryLabel: enriched ? enriched.categoryLabel : '',
        borrowCount: entry.borrowCount,
        availability: enriched ? enriched.availability : { total: 0, borrowed: 0, available: 0 },
        stockBadge: enriched ? enriched.stockBadge : { code: 'NoCopies', text: '本馆暂未收藏', tone: 'neutral' }
      };
    });
    return {
      status: 'Ok',
      scope: scope,
      scopeLabel: scope === 'Last30Days' ? '最近 30 天榜' : '累计榜',
      asOf: raw.asOf,
      rangeStart: raw.rangeStart,
      rangeEnd: raw.rangeEnd,
      matchedBookCount: raw.matchedBookCount,
      totalBorrowCount: raw.totalBorrowCount,
      topOnly: topOnly,
      items: topOnly ? mapped.slice(0, 10) : mapped
    };
  }

  // 演示预检（只组装已知演示规则和预览单据，不写入状态、不运行后端算子）
  function previewBorrow(readerId, copyId) {
    var reader = findReaderRaw(readerId);
    var copy = findCopyRaw(copyId);
    var book = copy ? findBookRaw(copy.bookId) : null;
    if (!reader) {
      return { ok: false, reason: '请先选择一位读者。' };
    }
    if (!reader.eligibility.canBorrow) {
      return { ok: false, reason: '该读者当前不可借阅：' + reader.eligibility.reasonText };
    }
    if (!copy || !book) {
      return { ok: false, reason: '请选择一册有效馆藏副本。' };
    }
    if (copy.onLoan) {
      return { ok: false, reason: '馆藏 #' + copy.id + ' 当前已借出（借阅 #' + copy.activeLoanId + '），请选择其他可借副本。' };
    }
    if (copy.withdrawn) return { ok: false, reason: '这册馆藏已下架，暂不可借。' };
    return {
      ok: true,
      actionType: 'borrow',
      title: '借书登记确认预览',
      submitLabel: '确认借出（待接入）',
      cppMethod: 'Library::borrowBook(readerId, copyId, borrowedOn)',
      fields: [
        { label: '借阅读者', value: '#' + reader.id + ' ' + reader.name + '（' + formatContactFields(reader).phoneText + '）' },
        { label: '借出书籍', value: '#' + book.id + ' 《' + book.title + '》' },
        { label: '馆藏副本', value: '馆藏 #' + copy.id + ' · ' + (trimSpaces(copy.location) || '存放位置未登记') },
        { label: '演示借出日期', value: db.asOf },
        { label: '预计应还日期', value: '2026-12-26（借期 30 个日历日）' },
        { label: '借出后在借变化', value: reader.eligibility.activeCount + ' 册 → ' + (reader.eligibility.activeCount + 1) + ' / 3 册' }
      ],
      note: '原规则校验将于提交时在 C++ 端再次执行，确认前取消不生成借阅编号、不写入文件。'
    };
  }

  function findActiveLoanByCopyId(copyId) {
    var loan = db.loans.find(function (l) { return !l.returnedOn && l.copyId === copyId; });
    return loan ? enrichLoan(loan) : null;
  }

  function findActiveLoanByLoanId(loanId) {
    var loan = db.loans.find(function (l) { return !l.returnedOn && l.id === loanId; });
    return loan ? enrichLoan(loan) : null;
  }

  // 严格按管理员选择的编号类型检索待归还记录，绝不混用或自动猜另一类编号
  function lookupReturnTarget(mode, rawId) {
    var id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      return { ok: false, loan: null, reason: '请输入正整数编号。' };
    }
    if (mode === 'loan') {
      var rawLoan = findLoanRaw(id);
      if (!rawLoan) {
        return { ok: false, loan: null, reason: '按借阅编号查询：未找到借阅编号 #' + id + '。' };
      }
      if (rawLoan.returnedOn) {
        return { ok: false, loan: null, reason: '按借阅编号查询：借阅 #' + id + ' 已于 ' + rawLoan.returnedOn + ' 归还，无需重复还书。' };
      }
      return { ok: true, loan: enrichLoan(rawLoan), reason: '' };
    }
    // 默认按馆藏编号
    var copy = findCopyRaw(id);
    if (!copy) {
      return { ok: false, loan: null, reason: '按馆藏编号查询：未找到馆藏编号 #' + id + '。' };
    }
    var active = findActiveLoanByCopyId(id);
    if (!active) {
      return { ok: false, loan: null, reason: '按馆藏编号查询：馆藏 #' + id + ' 当前为可借状态，没有待归还记录。' };
    }
    return { ok: true, loan: active, reason: '' };
  }

  function previewReturn(loanId) {
    var rawLoan = findLoanRaw(loanId);
    if (!rawLoan || rawLoan.returnedOn) {
      return { ok: false, reason: '未找到对应的未归还借阅记录，请确认当前所选的编号类型与编号。' };
    }
    var loan = enrichLoan(rawLoan);
    var fields = [
      { label: '借阅编号', value: '#' + loan.id + '（馆藏 #' + loan.copyId + '）' },
      { label: '书籍名称', value: '《' + loan.bookTitle + '》' },
      { label: '借阅读者', value: '#' + loan.readerId + ' ' + loan.readerName },
      { label: '借出 ／ 当前应还', value: loan.borrowedOn + ' ／ ' + loan.dueOn },
      { label: '演示归还日期', value: db.asOf },
      { label: '当前到期状态', value: loan.dueHintText }
    ];
    if (loan.displayState === 'Overdue') {
      fields.push({
        label: '费用与资格说明',
        value: '归还与缴费互为独立操作：归还后该笔费用按今日（' + formatYuan(loan.accruedCents) + '，未结清 ' + formatYuan(loan.unpaidCents) + '）固定不再增加；若有未结清欠费，须另往“费用”页登记全额缴费以解除欠费限制，其他借阅条件仍需校验。'
      });
    }
    return {
      ok: true,
      actionType: 'return',
      title: '还书登记确认预览',
      submitLabel: '确认归还（待接入）',
      cppMethod: 'Library::returnBook(loanId, returnedOn)',
      fields: fields,
      note: '归还成功后将补写归还日期并保留历史借阅与续借事件；当前仅原型预览，未修改真实数据。'
    };
  }

  function previewRenew(loanId) {
    var rawLoan = findLoanRaw(loanId);
    if (!rawLoan || rawLoan.returnedOn) {
      return { ok: false, reason: '请选择一条尚未归还的借阅记录。' };
    }
    var loan = enrichLoan(rawLoan);
    if (!loan.renewal || !loan.renewal.eligible) {
      return {
        ok: false,
        reason: loan.renewal ? loan.renewal.reasonText : '当前不符合续借条件。'
      };
    }
    return {
      ok: true,
      actionType: 'renew',
      title: '续借登记确认预览',
      submitLabel: '确认续借（待接入）',
      cppMethod: 'Library::renewLoan(loanId, renewedOn)',
      fields: [
        { label: '借阅编号', value: '#' + loan.id + '（馆藏 #' + loan.copyId + '）' },
        { label: '书籍名称', value: '《' + loan.bookTitle + '》' },
        { label: '借阅读者', value: '#' + loan.readerId + ' ' + loan.readerName },
        { label: '演示续借日期', value: db.asOf },
        { label: '应还日期顺延', value: loan.dueOn + ' → ' + loan.renewal.newDueOn + '（+30 天）' },
        { label: '续借次数变更', value: '第 ' + (loan.renewalCount + 1) + ' / 2 次（不增加排行榜借阅次数）' }
      ],
      note: '后端在最终确认时将复核 15 天窗口、最多 2 次与读者冻结/欠费状态；取消不会修改记录。'
    };
  }

  function previewSettleFines(readerId) {
    var fees = getReaderFees(readerId);
    if (!fees) {
      return { ok: false, reason: '未找到指定读者。' };
    }
    if (fees.totalUnpaidCents <= 0) {
      return { ok: false, reason: '当前无未结清逾期费用，无需缴费，不会创建 0 元缴费记录。' };
    }
    var afterNote = fees.eligibility.overdueCount > 0
      ? '结清截至今日费用将解除欠费限制，但因仍有 ' + fees.eligibility.overdueCount + ' 册逾期未还且其他借阅条件仍需校验，暂不能借阅；未还册次次日起将继续每日 +¥0.10 计费。'
      : '登记本笔全额收款后将解除欠费限制，其他借阅条件仍需校验（例如当前在借册数是否已达上限等）。';

    return {
      ok: true,
      actionType: 'settle',
      title: '登记全额缴费确认预览',
      submitLabel: '确认已收款并登记（待接入）',
      cppMethod: 'Library::settleAllReaderFines(readerId, paidOn)',
      showDemoQr: fees.totalUnpaidCents > 0,
      demoQrAsset: 'assets/demo-payment-qr.svg',
      demoQrCaption: '演示二维码，不支持实际付款',
      demoQrAlt: '演示缴费二维码：仅编码演示文本 LIBRARY PAYMENT DEMO ONLY，不支持实际付款',
      readerIdentityText: '#' + fees.readerId + ' ' + fees.readerName,
      paymentAmountText: formatYuan(fees.totalUnpaidCents),
      fields: [
        { label: '读者编号与姓名', value: '#' + fees.readerId + ' ' + fees.readerName + '（' + fees.contact.phoneText + '）' },
        { label: '确认基准日期', value: fees.asOf },
        { label: '本次拟登记实收金额', value: formatYuan(fees.totalUnpaidCents) + '（全部当前未结清费用）' },
        { label: '涉及借阅笔数', value: fees.items.filter(function (i) { return i.unpaidCents > 0; }).map(function (i) { return '借阅 #' + i.loanId + '（' + formatYuan(i.unpaidCents) + '）'; }).join('、') },
        { label: '跨日核对保护', value: '真实接入时若确认瞬间跨过午夜导致日期或金额变化，将拦截落盘并刷新页面要求重确认' },
        { label: '结清后资格说明', value: afterNote }
      ],
      note: '登记缴费需要工作人员确认已实际收款后才会创建不可覆盖的缴费事件；当前原型不发起真实支付或写盘。'
    };
  }

  global.LibraryDataAccess = {
    formatYuan: formatYuan,
    getMeta: getMeta,
    listCategories: listCategories,
    listBooks: listBooks,
    findBooksForPicker: findBooksForPicker,
    getBookDetail: getBookDetail,
    findReaders: findReaders,
    getReaderDetail: getReaderDetail,
    getReaderLoans: getReaderLoans,
    getReaderFees: getReaderFees,
    getOverview: getOverview,
    getRanking: getRanking,
    findActiveLoanByCopyId: findActiveLoanByCopyId,
    findActiveLoanByLoanId: findActiveLoanByLoanId,
    lookupReturnTarget: lookupReturnTarget,
    previewBorrow: previewBorrow,
    previewReturn: previewReturn,
    previewRenew: previewRenew,
    previewSettleFines: previewSettleFines
  };
})(window);
