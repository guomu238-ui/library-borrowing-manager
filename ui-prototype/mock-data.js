(function (global) {
  'use strict';

  // 演示库采用固定演练日期。demo-sandbox.js 只在 demo 模式计算沙盒状态；真实业务仍由 C++ 校验。
  var DEMO_AS_OF = '2026-11-26';

  var CATEGORIES = [
    { id: 1, name: '未分类', isSystem: true },
    { id: 2, name: '计算机', isSystem: false },
    { id: 3, name: '文学', isSystem: false },
    { id: 4, name: '历史', isSystem: false },
    { id: 5, name: '科学', isSystem: false },
    { id: 6, name: '哲学', isSystem: false } // 空分类示例，总览显示 0
  ];

  var BOOKS = [
    {
      id: 1,
      categoryId: 2,
      title: '深入理解计算机系统（原书第3版）',
      author: "Randal E. Bryant / David R. O'Hallaron",
      isbn: '978-7-111-54493-7',
      availability: { total: 3, borrowed: 1, available: 2 },
      stockState: 'Available'
    },
    {
      id: 2,
      categoryId: 4,
      title: '人类简史：从动物到上帝',
      author: '尤瓦尔·赫拉利',
      isbn: '978-7-508-64735-7',
      availability: { total: 2, borrowed: 2, available: 0 },
      stockState: 'AllBorrowed'
    },
    {
      id: 3,
      categoryId: 3,
      title: '诗意栖居与城市漫步指南：二十世纪空间美学与公共阅读长卷选编',
      author: '沈清川',
      isbn: '978-7-020-19881-2',
      availability: { total: 2, borrowed: 1, available: 1 },
      stockState: 'Available'
    },
    {
      id: 4,
      categoryId: 2,
      title: '编译原理与静态分析实践手册',
      author: '周明远 / Alexandra Chen-Kowalski',
      isbn: '978-7-115-60112-4',
      availability: { total: 0, borrowed: 0, available: 0 },
      stockState: 'NoCopies'
    },
    {
      id: 5,
      categoryId: 5,
      title: '时间简史（插图典藏版）',
      author: '史蒂芬·霍金',
      isbn: '978-7-535-79241-9',
      availability: { total: 2, borrowed: 1, available: 1 },
      stockState: 'Available'
    },
    {
      id: 6,
      categoryId: 4,
      title: '乡土中国与现代转型讲义',
      author: '费正清风',
      isbn: '978-7-108-06512-3',
      availability: { total: 2, borrowed: 2, available: 0 },
      stockState: 'AllBorrowed'
    },
    {
      id: 7,
      categoryId: 2,
      title: '算法导论（第三版）',
      author: 'Thomas H. Cormen',
      isbn: '978-7-111-40701-0',
      availability: { total: 2, borrowed: 1, available: 1 },
      stockState: 'Available'
    },
    {
      id: 8,
      categoryId: 1, // 暂未指定普通分类：在“全部”可见，不展示“未分类”标签
      title: '古籍修复与纸张保存手记',
      author: '顾文蔚',
      isbn: '978-7-501-07731-1',
      customCover: { mode: 'preset', presetId: 'emerald' },
      availability: { total: 1, borrowed: 0, available: 1 },
      stockState: 'Available'
    },
    {
      id: 9,
      categoryId: 3,
      title: '银河系边缘的微小信号（英文原版导读）',
      author: 'Elena Rostova',
      isbn: '978-7-532-78902-5',
      availability: { total: 2, borrowed: 0, available: 2 },
      stockState: 'Available'
    },
    {
      id: 10,
      categoryId: 4,
      title: '中国近代史纲要文献选读',
      author: '杨天石',
      isbn: '978-7-101-12004-8',
      availability: { total: 1, borrowed: 0, available: 1 },
      stockState: 'Available'
    },
    {
      id: 11,
      categoryId: 2,
      title: '具体数学：计算机科学基础',
      author: 'Ronald L. Graham / Donald E. Knuth',
      isbn: '978-7-115-30811-5',
      customCover: { mode: 'preset', presetId: 'indigo' },
      availability: { total: 1, borrowed: 0, available: 1 },
      stockState: 'Available'
    },
    {
      id: 12,
      categoryId: 3,
      title: '红楼梦脂评汇校本（上）',
      author: '曹雪芹',
      isbn: '978-7-020-00220-7',
      availability: { total: 2, borrowed: 0, available: 1, withdrawn: 1 },
      stockState: 'Available'
    }
  ];

  // 共 20 册馆藏，8 册借出、11 册可借、1 册已下架
  var COPIES = [
    { id: 101, bookId: 1, receivedOn: '2025-03-12', location: '三楼东区-A04架', onLoan: true, activeLoanId: 1001 },
    { id: 102, bookId: 1, receivedOn: '2025-03-12', location: '三楼东区-A04架', onLoan: false, activeLoanId: null },
    { id: 103, bookId: 1, receivedOn: '', location: '', onLoan: false, activeLoanId: null },

    { id: 104, bookId: 2, receivedOn: '2025-04-08', location: '四楼南区-H02架', onLoan: true, activeLoanId: 1002 },
    { id: 105, bookId: 2, receivedOn: '2025-04-08', location: '四楼南区-H02架', onLoan: true, activeLoanId: 1004 },

    { id: 106, bookId: 3, receivedOn: '2026-01-18', location: '二楼南厅-文学长廊-靠窗双面长书架第三排B面', onLoan: false, activeLoanId: null },
    { id: 107, bookId: 3, receivedOn: '2026-01-18', location: '二楼南厅-L03架', onLoan: true, activeLoanId: 1005 },

    { id: 108, bookId: 5, receivedOn: '2024-11-05', location: '四楼北区-C02架', onLoan: false, activeLoanId: null },
    { id: 109, bookId: 5, receivedOn: '2024-11-05', location: '四楼北区-C02架', onLoan: true, activeLoanId: 1006 },

    { id: 110, bookId: 6, receivedOn: '2025-02-20', location: '四楼南区-H08架', onLoan: true, activeLoanId: 1007 },
    { id: 111, bookId: 6, receivedOn: '2025-02-20', location: '四楼南区-H08架', onLoan: true, activeLoanId: 1008 },

    { id: 112, bookId: 7, receivedOn: '2025-09-01', location: '三楼东区-A01架', onLoan: true, activeLoanId: 1009 },
    { id: 113, bookId: 7, receivedOn: '2025-09-01', location: '三楼东区-A01架', onLoan: false, activeLoanId: null },

    { id: 114, bookId: 8, receivedOn: '', location: '', onLoan: false, activeLoanId: null },

    { id: 115, bookId: 9, receivedOn: '2026-08-20', location: '二楼西区-B09架', onLoan: false, activeLoanId: null },
    { id: 116, bookId: 9, receivedOn: '2026-08-20', location: '', onLoan: false, activeLoanId: null },

    { id: 117, bookId: 10, receivedOn: '2025-05-10', location: '四楼东区-D03架', onLoan: false, activeLoanId: null },
    { id: 118, bookId: 11, receivedOn: '2025-07-19', location: '三楼东区-A02架', onLoan: false, activeLoanId: null },
    { id: 119, bookId: 12, receivedOn: '2025-04-02', location: '二楼南区-L01架', onLoan: false, activeLoanId: null },
    { id: 120, bookId: 12, receivedOn: '2024-06-15', location: '特藏修复室-旧函套', withdrawn: true, onLoan: false, activeLoanId: null }
  ];

  // 虚构读者：包含同名不同号、缺手机号旧读者、已还仍欠费、已缴仍逾期、借满3册仍可续借等
  var READERS = [
    {
      id: 101,
      name: '林清音',
      phone: '13900001001',
      email: 'linqingyin.archive@example.invalid',
      legacyContact: '',
      eligibility: {
        status: 'Ok',
        canBorrow: true,
        activeCount: 1,
        maxActiveLoans: 3,
        overdueCount: 0,
        unpaidFineCents: 0,
        reasonText: '可以继续借书（当前在借 1 / 3 册，无逾期且无欠费）'
      }
    },
    {
      id: 102,
      name: '顾寒舟',
      phone: '',
      email: 'gu.hanzhou.verylongcontactaddress2026@demo-mail.invalid',
      legacyContact: '校内分机 4021',
      eligibility: {
        status: 'HasOverdue',
        canBorrow: false,
        activeCount: 1,
        maxActiveLoans: 3,
        overdueCount: 1,
        unpaidFineCents: 0,
        reasonText: '费用已结清至今日，但仍有 1 册逾期未还（借阅 #1002），处于逾期冻结状态，暂时无法借阅'
      }
    },
    {
      id: 103,
      name: '苏晚晴',
      phone: '13900001003',
      email: '',
      legacyContact: '',
      eligibility: {
        status: 'HasUnpaidFine',
        canBorrow: false,
        activeCount: 0,
        maxActiveLoans: 3,
        overdueCount: 0,
        unpaidFineCents: 50,
        reasonText: '已还清全部逾期书籍，但仍有未结清逾期费用 ¥0.50，暂时无法借阅，请缴清后恢复'
      }
    },
    {
      id: 104,
      name: '林清音', // 同名读者（不同编号与状态）
      phone: '13900001004',
      email: 'lin.qingyin.north@example.invalid',
      legacyContact: '',
      eligibility: {
        status: 'LimitReached',
        canBorrow: false,
        activeCount: 3,
        maxActiveLoans: 3,
        overdueCount: 0,
        unpaidFineCents: 0,
        reasonText: '已借满 3 册（上限 3 册），归还后可借新书；无逾期且无欠费，窗口期内仍可续借'
      }
    },
    {
      id: 105,
      name: '陈默',
      phone: '13900001005',
      email: 'chenmo@example.invalid',
      legacyContact: '',
      eligibility: {
        status: 'HasOverdueAndUnpaidFine',
        canBorrow: false,
        activeCount: 2,
        maxActiveLoans: 3,
        overdueCount: 2,
        unpaidFineCents: 170,
        reasonText: '有 2 册逾期未还且有未结清逾期费用 ¥1.70，必须同时归还全部逾期书并缴清费用后才恢复借阅'
      }
    },
    {
      id: 106,
      name: '周子昂',
      phone: '',
      email: '',
      legacyContact: '南校区值班室转交',
      eligibility: {
        status: 'Ok',
        canBorrow: true,
        activeCount: 1,
        maxActiveLoans: 3,
        overdueCount: 0,
        unpaidFineCents: 0,
        reasonText: '可以继续借书（当前在借 1 / 3 册，含 1 册今天应还，暂未逾期）'
      }
    },
    {
      id: 107,
      name: 'Alice Vance',
      phone: '13900001007',
      email: 'alice.vance@example.invalid',
      legacyContact: '',
      eligibility: {
        status: 'Ok',
        canBorrow: true,
        activeCount: 0,
        maxActiveLoans: 3,
        overdueCount: 0,
        unpaidFineCents: 0,
        reasonText: '可以继续借书（当前在借 0 / 3 册，无逾期且无欠费）'
      }
    }
  ];

  // 全部借阅记录（8 条未归还 + 12 条已归还），业务状态均已按 2026-11-26 预置确定
  var LOANS = [
    // --- 当前未归还（8 条）---
    {
      id: 1001,
      readerId: 101,
      copyId: 101,
      bookId: 1,
      borrowedOn: '2026-11-05',
      dueOn: '2026-12-05',
      returnedOn: null,
      displayState: 'Active',
      daysDelta: 9,
      dueHintText: '剩余 9 天',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: [],
      renewal: {
        eligible: true,
        status: 'Ok',
        renewalCount: 0,
        maxRenewals: 2,
        newDueOn: '2027-01-04',
        reasonText: '处于续借开放窗口（剩余 9 天，0～15 天内），可延长 30 天至 2027-01-04'
      }
    },
    {
      id: 1002,
      readerId: 102,
      copyId: 104,
      bookId: 2,
      borrowedOn: '2026-10-20',
      dueOn: '2026-11-19',
      returnedOn: null,
      displayState: 'Overdue',
      daysDelta: 7,
      dueHintText: '逾期 7 天',
      fineApplicable: true,
      overdueDays: 7,
      accruedCents: 70,
      paidCents: 70, // 已缴清截至 2026-11-26 全部费用，但未还书仍受逾期冻结
      unpaidCents: 0,
      renewals: [],
      renewal: {
        eligible: false,
        status: 'ReaderHasOverdue',
        renewalCount: 0,
        maxRenewals: 2,
        newDueOn: null,
        reasonText: '该条记录已逾期 7 天，逾期未还期间禁止续借，请先归还'
      }
    },
    {
      id: 1004,
      readerId: 104,
      copyId: 105,
      bookId: 2,
      borrowedOn: '2026-11-16',
      dueOn: '2026-12-16',
      returnedOn: null,
      displayState: 'Active',
      daysDelta: 20,
      dueHintText: '剩余 20 天',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: [],
      renewal: {
        eligible: false,
        status: 'NotYetOpen',
        renewalCount: 0,
        maxRenewals: 2,
        newDueOn: null,
        reasonText: '还剩 20 天，剩余 15 天以内可续借（最早 2026-12-01 开放）'
      }
    },
    {
      id: 1005,
      readerId: 104,
      copyId: 107,
      bookId: 3,
      borrowedOn: '2026-08-29',
      dueOn: '2026-11-27',
      returnedOn: null,
      displayState: 'Active',
      daysDelta: 1,
      dueHintText: '剩余 1 天',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: [
        { renewedOn: '2026-09-20', previousDueOn: '2026-09-28', newDueOn: '2026-10-28' },
        { renewedOn: '2026-10-20', previousDueOn: '2026-10-28', newDueOn: '2026-11-27' }
      ],
      renewal: {
        eligible: false,
        status: 'RenewalLimitReached',
        renewalCount: 2,
        maxRenewals: 2,
        newDueOn: null,
        reasonText: '已续借 2 次，达到每条借阅记录上限（最多 2 次）'
      }
    },
    {
      id: 1006,
      readerId: 104,
      copyId: 109,
      bookId: 5,
      borrowedOn: '2026-11-01',
      dueOn: '2026-12-01',
      returnedOn: null,
      displayState: 'Active',
      daysDelta: 5,
      dueHintText: '剩余 5 天',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: [],
      renewal: {
        eligible: true,
        status: 'Ok',
        renewalCount: 0,
        maxRenewals: 2,
        newDueOn: '2026-12-31',
        reasonText: '虽然在借已满 3 册不能新借，但无逾期且在 15 天窗口内，可续借至 2026-12-31'
      }
    },
    {
      id: 1007,
      readerId: 105,
      copyId: 110,
      bookId: 6,
      borrowedOn: '2026-10-15',
      dueOn: '2026-11-14',
      returnedOn: null,
      displayState: 'Overdue',
      daysDelta: 12,
      dueHintText: '逾期 12 天',
      fineApplicable: true,
      overdueDays: 12,
      accruedCents: 120,
      paidCents: 0,
      unpaidCents: 120,
      renewals: [],
      renewal: {
        eligible: false,
        status: 'ReaderHasOverdueAndUnpaidFine',
        renewalCount: 0,
        maxRenewals: 2,
        newDueOn: null,
        reasonText: '存在逾期未还与未结清费用 ¥1.70，须还书并缴清后才可借阅或续借'
      }
    },
    {
      id: 1008,
      readerId: 105,
      copyId: 111,
      bookId: 6,
      borrowedOn: '2026-10-22',
      dueOn: '2026-11-21',
      returnedOn: null,
      displayState: 'Overdue',
      daysDelta: 5,
      dueHintText: '逾期 5 天',
      fineApplicable: true,
      overdueDays: 5,
      accruedCents: 50,
      paidCents: 0,
      unpaidCents: 50,
      renewals: [],
      renewal: {
        eligible: false,
        status: 'ReaderHasOverdueAndUnpaidFine',
        renewalCount: 0,
        maxRenewals: 2,
        newDueOn: null,
        reasonText: '存在逾期未还与未结清费用 ¥1.70，须还书并缴清后才可借阅或续借'
      }
    },
    {
      id: 1009,
      readerId: 106,
      copyId: 112,
      bookId: 7,
      borrowedOn: '2026-10-27',
      dueOn: '2026-11-26',
      returnedOn: null,
      displayState: 'Active',
      daysDelta: 0,
      dueHintText: '今天应还',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: [],
      renewal: {
        eligible: true,
        status: 'Ok',
        renewalCount: 0,
        maxRenewals: 2,
        newDueOn: '2026-12-26',
        reasonText: '今日应还（当天不算逾期，剩余 0 天在窗口内），可续借延长至 2026-12-26'
      }
    },

    // --- 历史已归还（12 条，保证 11 本在榜书、无单册时间重叠）---
    {
      id: 1010,
      readerId: 101,
      copyId: 108,
      bookId: 5,
      borrowedOn: '2026-06-10',
      dueOn: '2026-07-10',
      returnedOn: '2026-07-02',
      displayState: 'Returned',
      daysDelta: 0,
      dueHintText: '按期归还',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: []
    },
    {
      id: 1011,
      readerId: 102,
      copyId: 112,
      bookId: 7,
      borrowedOn: '2025-09-01',
      dueOn: '2025-10-01',
      returnedOn: '2025-10-12',
      displayState: 'Returned',
      daysDelta: 0,
      dueHintText: '历史已归还',
      fineApplicable: false, // 罚金启用前已归还的旧记录，不追收
      overdueDays: 11,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: []
    },
    {
      id: 1012,
      readerId: 103,
      copyId: 115,
      bookId: 9,
      borrowedOn: '2026-10-01',
      dueOn: '2026-10-31',
      returnedOn: '2026-11-05',
      displayState: 'Returned',
      daysDelta: 0,
      dueHintText: '已归还（逾期 5 天，费用未结清）',
      fineApplicable: true,
      overdueDays: 5,
      accruedCents: 50,
      paidCents: 0,
      unpaidCents: 50,
      renewals: []
    },
    {
      id: 1013,
      readerId: 105,
      copyId: 116,
      bookId: 9,
      borrowedOn: '2026-09-01',
      dueOn: '2026-10-01',
      returnedOn: '2026-10-03',
      displayState: 'Returned',
      daysDelta: 0,
      dueHintText: '已归还且已结清',
      fineApplicable: true,
      overdueDays: 2,
      accruedCents: 20,
      paidCents: 20,
      unpaidCents: 0,
      renewals: []
    },
    {
      id: 1014,
      readerId: 103,
      copyId: 102,
      bookId: 1,
      borrowedOn: '2026-11-02',
      dueOn: '2026-12-02',
      returnedOn: '2026-11-18',
      displayState: 'Returned',
      daysDelta: 0,
      dueHintText: '按期归还',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: []
    },
    {
      id: 1015,
      readerId: 106,
      copyId: 103,
      bookId: 1,
      borrowedOn: '2026-10-29',
      dueOn: '2026-11-28',
      returnedOn: '2026-11-12',
      displayState: 'Returned',
      daysDelta: 0,
      dueHintText: '按期归还',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: []
    },
    {
      id: 1016,
      readerId: 101,
      copyId: 106,
      bookId: 3,
      borrowedOn: '2026-09-10',
      dueOn: '2026-10-10',
      returnedOn: '2026-10-01',
      displayState: 'Returned',
      daysDelta: 0,
      dueHintText: '按期归还',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: []
    },
    {
      id: 1017,
      readerId: 103,
      copyId: 113,
      bookId: 7,
      borrowedOn: '2026-10-30',
      dueOn: '2026-11-29',
      returnedOn: '2026-11-20',
      displayState: 'Returned',
      daysDelta: 0,
      dueHintText: '按期归还',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: []
    },
    {
      id: 1018,
      readerId: 101,
      copyId: 114,
      bookId: 8,
      borrowedOn: '2026-07-12',
      dueOn: '2026-08-11',
      returnedOn: '2026-08-05',
      displayState: 'Returned',
      daysDelta: 0,
      dueHintText: '按期归还',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: []
    },
    {
      id: 1019,
      readerId: 106,
      copyId: 117,
      bookId: 10,
      borrowedOn: '2026-08-01',
      dueOn: '2026-08-31',
      returnedOn: '2026-08-22',
      displayState: 'Returned',
      daysDelta: 0,
      dueHintText: '按期归还',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: []
    },
    {
      id: 1020,
      readerId: 104,
      copyId: 118,
      bookId: 11,
      borrowedOn: '2026-09-14',
      dueOn: '2026-10-14',
      returnedOn: '2026-10-08',
      displayState: 'Returned',
      daysDelta: 0,
      dueHintText: '按期归还',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: []
    },
    {
      id: 1021,
      readerId: 101,
      copyId: 119,
      bookId: 12,
      borrowedOn: '2026-05-03',
      dueOn: '2026-06-02',
      returnedOn: '2026-05-29',
      displayState: 'Returned',
      daysDelta: 0,
      dueHintText: '按期归还',
      fineApplicable: true,
      overdueDays: 0,
      accruedCents: 0,
      paidCents: 0,
      unpaidCents: 0,
      renewals: []
    }
  ];

  // 只读缴费历史事件（按整数分记账）
  var PAYMENTS = [
    {
      id: 201,
      readerId: 102,
      paidOn: '2026-11-26',
      totalCents: 70,
      allocations: [{ loanId: 1002, amountCents: 70 }]
    },
    {
      id: 202,
      readerId: 105,
      paidOn: '2026-10-05',
      totalCents: 20,
      allocations: [{ loanId: 1013, amountCents: 20 }]
    }
  ];

  // 预置读者费用汇总，直接对应 query::ReaderFineSummary 结构（金额以整数分为单位）
  var READER_FINE_SUMMARIES = {
    101: {
      readerId: 101,
      asOf: DEMO_AS_OF,
      overdueLoanCount: 0,
      totalAccruedCents: 0,
      totalPaidCents: 0,
      totalUnpaidCents: 0,
      fineLoanIds: [1001],
      paymentIds: []
    },
    102: {
      readerId: 102,
      asOf: DEMO_AS_OF,
      overdueLoanCount: 1,
      totalAccruedCents: 70,
      totalPaidCents: 70,
      totalUnpaidCents: 0,
      fineLoanIds: [1002, 1011],
      paymentIds: [201]
    },
    103: {
      readerId: 103,
      asOf: DEMO_AS_OF,
      overdueLoanCount: 0,
      totalAccruedCents: 50,
      totalPaidCents: 0,
      totalUnpaidCents: 50,
      fineLoanIds: [1012],
      paymentIds: []
    },
    104: {
      readerId: 104,
      asOf: DEMO_AS_OF,
      overdueLoanCount: 0,
      totalAccruedCents: 0,
      totalPaidCents: 0,
      totalUnpaidCents: 0,
      fineLoanIds: [1004, 1005, 1006],
      paymentIds: []
    },
    105: {
      readerId: 105,
      asOf: DEMO_AS_OF,
      overdueLoanCount: 2,
      totalAccruedCents: 190,
      totalPaidCents: 20,
      totalUnpaidCents: 170,
      fineLoanIds: [1007, 1008, 1013],
      paymentIds: [202]
    },
    106: {
      readerId: 106,
      asOf: DEMO_AS_OF,
      overdueLoanCount: 0,
      totalAccruedCents: 0,
      totalPaidCents: 0,
      totalUnpaidCents: 0,
      fineLoanIds: [1009],
      paymentIds: []
    },
    107: {
      readerId: 107,
      asOf: DEMO_AS_OF,
      overdueLoanCount: 0,
      totalAccruedCents: 0,
      totalPaidCents: 0,
      totalUnpaidCents: 0,
      fineLoanIds: [],
      paymentIds: []
    }
  };

  // 预置全库总览、逾期联系名单与欠费未结清名单
  var OVERVIEW_SNAPSHOT = {
    asOf: DEMO_AS_OF,
    activeLoanCount: 8,
    activeReaderCount: 5,
    overdueLoanCount: 3,
    overdueReaderCount: 2,
    activeLoanIdsSorted: [1007, 1002, 1008, 1009, 1005, 1006, 1001, 1004],
    overdueLoanIdsSorted: [1007, 1002, 1008],
    overdueContacts: [
      {
        readerId: 105,
        overdueCount: 2,
        earliestDueOn: '2026-11-14',
        unpaidCents: 170
      },
      {
        readerId: 102,
        overdueCount: 1,
        earliestDueOn: '2026-11-19',
        unpaidCents: 0
      }
    ],
    unpaidFinesOverview: {
      asOf: DEMO_AS_OF,
      unpaidReaderCount: 2,
      totalUnpaidCents: 220,
      items: [
        { readerId: 105, overdueCount: 2, unpaidCents: 170 },
        { readerId: 103, overdueCount: 0, unpaidCents: 50 }
      ]
    }
  };

  // 预置排行榜结果（按次数降序、同次数按书籍编号升序；零借阅书籍 #4 不入榜）
  var RANKINGS = {
    AllTime: {
      scope: 'AllTime',
      asOf: DEMO_AS_OF,
      rangeStart: null,
      rangeEnd: DEMO_AS_OF,
      matchedBookCount: 11,
      totalBorrowCount: 20,
      items: [
        { bookId: 1, borrowCount: 3 },
        { bookId: 2, borrowCount: 2 },
        { bookId: 3, borrowCount: 2 },
        { bookId: 5, borrowCount: 2 },
        { bookId: 6, borrowCount: 2 },
        { bookId: 7, borrowCount: 2 },
        { bookId: 9, borrowCount: 2 },
        { bookId: 8, borrowCount: 1 },
        { bookId: 10, borrowCount: 1 },
        { bookId: 11, borrowCount: 1 },
        { bookId: 12, borrowCount: 1 }
      ]
    },
    Last30Days: {
      scope: 'Last30Days',
      asOf: DEMO_AS_OF,
      rangeStart: '2026-10-28',
      rangeEnd: DEMO_AS_OF,
      matchedBookCount: 5,
      totalBorrowCount: 7,
      items: [
        { bookId: 1, borrowCount: 3 }, // L1001, L1014, L1015
        { bookId: 2, borrowCount: 1 }, // L1004
        { bookId: 5, borrowCount: 1 }, // L1006
        { bookId: 7, borrowCount: 1 }  // L1017
      ]
    }
  };

  // 修复累计榜统计数：20 条记录里书 1..12 共 11 本书次数合计 19？核对一次：
  // Book1: 1001,1014,1015 (3); Book2: 1002,1004 (2); Book3: 1005,1016 (2); Book5: 1006,1010 (2);
  // Book6: 1007,1008 (2); Book7: 1009,1011,1017 (3!); Book8: 1018 (1); Book9: 1012,1013 (2);
  // Book10: 1019 (1); Book11: 1020 (1); Book12: 1021 (1) -> 合计 20 次！把 Book7 改为 3 次，排序置第 2 位，与原贷款数据 100% 一致！
  RANKINGS.AllTime.items = [
    { bookId: 1, borrowCount: 3 },
    { bookId: 7, borrowCount: 3 },
    { bookId: 2, borrowCount: 2 },
    { bookId: 3, borrowCount: 2 },
    { bookId: 5, borrowCount: 2 },
    { bookId: 6, borrowCount: 2 },
    { bookId: 9, borrowCount: 2 },
    { bookId: 8, borrowCount: 1 },
    { bookId: 10, borrowCount: 1 },
    { bookId: 11, borrowCount: 1 },
    { bookId: 12, borrowCount: 1 }
  ];
  // 同步修正 Last30Days：区间 [2026-10-28, 2026-11-26]
  // L1001(Book1, 11-05), L1014(Book1, 11-02), L1015(Book1, 10-29) => Book1 = 3
  // L1004(Book2, 11-16) => Book2 = 1
  // L1006(Book5, 11-01) => Book5 = 1
  // L1017(Book7, 10-30) => Book7 = 1
  // 总计 4 本书、6 次借阅！（注意 L1009 是 2026-10-27，恰好在 30 天窗口前一天，精准展示范围边界）
  RANKINGS.Last30Days.matchedBookCount = 4;
  RANKINGS.Last30Days.totalBorrowCount = 6;

  global.LibraryMockData = {
    asOf: DEMO_AS_OF,
    rules: {
      maxActiveLoans: 3,
      loanDays: 30,
      renewalWindowDays: 15,
      renewalExtendDays: 30,
      maxRenewals: 2,
      dailyFineCents: 10
    },
    categories: CATEGORIES,
    books: BOOKS,
    copies: COPIES,
    readers: READERS,
    loans: LOANS,
    payments: PAYMENTS,
    readerFineSummaries: READER_FINE_SUMMARIES,
    overview: OVERVIEW_SNAPSHOT,
    rankings: RANKINGS
  };
})(window);
