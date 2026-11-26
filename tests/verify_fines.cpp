#include <cstdint>
#include <iostream>
#include <limits>
#include <string>

#include "model/fine.h"
#include "model/library.h"
#include "query/fine_summary.h"
#include "util/date.h"

namespace {

int g_checks = 0;
int g_failures = 0;

void check(bool condition, const std::string& message) {
    ++g_checks;
    if (!condition) {
        ++g_failures;
        std::cerr << "[FAIL] " << message << "\n";
    }
}

date_util::Date d(int y, int m, int day) { return date_util::Date{y, m, day}; }

void checkPureFineMath() {
    check(fine::formatYuan(0) == "0.00" &&
              fine::formatYuan(10) == "0.10" &&
              fine::formatYuan(105) == "1.05" &&
              fine::formatYuan(12340) == "123.40",
          "金额格式化：纯整数分转两位小数元无误差");

    std::int64_t overflowOut = 0;
    check(!fine::checkedAdd(std::numeric_limits<std::int64_t>::max(), 1,
                            overflowOut),
          "整数溢出保护：加法溢出返回失败");
    check(!fine::checkedMultiply(std::numeric_limits<std::int64_t>::max() / 2,
                                 10, overflowOut),
          "整数溢出保护：乘法溢出返回失败");

    Loan loan;
    loan.id = 1;
    loan.readerId = 1;
    loan.copyId = 1;
    loan.borrowedOn = d(2026, 1, 1);
    loan.dueOn = d(2026, 1, 31);
    loan.fineApplicable = true;

    const fine::LoanFineDetail onDueDay =
        fine::calculateLoanFine(loan, d(2026, 1, 31), 0);
    check(onDueDay.status == fine::LoanFineStatus::Ok &&
              onDueDay.overdueDays == 0 && onDueDay.accruedCents == 0,
          "计费：应还当天 0 天 0 分");

    const fine::LoanFineDetail nextDay =
        fine::calculateLoanFine(loan, d(2026, 2, 1), 0);
    check(nextDay.status == fine::LoanFineStatus::Ok &&
              nextDay.overdueDays == 1 && nextDay.accruedCents == 10 &&
              nextDay.unpaidCents == 10,
          "计费：次日起算 1 天 10 分");

    const fine::LoanFineDetail threeDays =
        fine::calculateLoanFine(loan, d(2026, 2, 3), 0);
    check(threeDays.status == fine::LoanFineStatus::Ok &&
              threeDays.overdueDays == 3 && threeDays.accruedCents == 30,
          "计费：逾期 3 天 30 分");

    // 闰年跨月与跨年境界
    Loan leapLoan = loan;
    leapLoan.borrowedOn = d(2024, 1, 30);
    leapLoan.dueOn = d(2024, 2, 29);
    const fine::LoanFineDetail leapDay3 =
        fine::calculateLoanFine(leapLoan, d(2024, 3, 2), 0);
    check(leapDay3.overdueDays == 2 && leapDay3.accruedCents == 20,
          "计费：闰年 2024-02-29 次日起算跨月至 03-02 为 2 天 20 分");

    Loan yearLoan = loan;
    yearLoan.borrowedOn = d(2025, 12, 1);
    yearLoan.dueOn = d(2025, 12, 31);
    const fine::LoanFineDetail yearDay2 =
        fine::calculateLoanFine(yearLoan, d(2026, 1, 2), 0);
    check(yearDay2.overdueDays == 2 && yearDay2.accruedCents == 20,
          "计费：跨年 2025-12-31 至 2026-01-02 为 2 天 20 分");

    // 超额支付拒绝掩盖
    const fine::LoanFineDetail overpaid =
        fine::calculateLoanFine(loan, d(2026, 2, 3), 40);
    check(overpaid.status == fine::LoanFineStatus::Overpaid,
          "计费：实缴高于应收返回 Overpaid，不用 clamp(0) 掩盖");

    // 归还后金额固定且查询早于归还日返回 InvalidDate
    loan.returnedOn = d(2026, 2, 3);
    const fine::LoanFineDetail afterRet =
        fine::calculateLoanFine(loan, d(2026, 3, 10), 0);
    check(afterRet.status == fine::LoanFineStatus::Ok &&
              afterRet.overdueDays == 3 && afterRet.accruedCents == 30,
          "计费：归还后金额固定按归还日计算，不继续增加");
    check(fine::calculateLoanFine(loan, d(2026, 2, 2), 0).status ==
              fine::LoanFineStatus::InvalidDate,
          "计费：查询日期早于归还日返回 InvalidDate");
}

void checkFourEligibilityAndPaymentWorkflows() {
    Library lib;
    int b1 = 0, b2 = 0;
    lib.addBook("算法导论", "Cormen", "F-1", &b1);
    lib.addBook("操作系统", "Silberschatz", "F-2", &b2);
    int c1 = 0, c2 = 0, c3 = 0, c4 = 0, c5 = 0;
    lib.addCopy(b1, &c1);
    lib.addCopy(b1, &c2);
    lib.addCopy(b1, &c3);
    lib.addCopy(b2, &c4);
    lib.addCopy(b2, &c5);

    // 两位同名读者验证账目不串，其中 r2 缺手机号但有旧联系资料，验证同样受欠费规则与不漏名单
    int r1 = 0;
    lib.addReader("张三", "13800000001", "zhang1@example.com", &r1);
    LibrarySnapshot snap;
    snap.legacyV1 = true;
    snap.books = lib.books();
    snap.copies = lib.copies();
    snap.readers = lib.readers();
    snap.readers.push_back(Reader{2, "张三", "", "zhang2@example.com", "旧备注分机 9"});
    std::string err;
    check(lib.restoreFromSnapshot(snap, err), "准备同名缺手机号读者：" + err);
    const int r2 = 2;

    // 1. r1 借两册：c1 于 01-01 借（01-31 应还），c2 于 01-01 借（01-31 应还）
    int l1 = 0, l2 = 0;
    lib.borrowBook(r1, c1, d(2026, 1, 1), &l1);
    lib.borrowBook(r1, c2, d(2026, 1, 1), &l2);

    // 2. r1 在 01-20 续借 l1（剩 11 天） -> dueOn 变为 03-02；l2 不续借（dueOn 01-31）
    check(lib.renewLoan(l1, d(2026, 1, 20)) == RenewalEligibilityStatus::Ok,
          "窗口内正常续借准备");

    // 到 02-03：l1 正常（0 天未到期），l2 逾期 3 天（30 分） -> 仅有逾期未还且有欠费（两者都有）
    const BorrowEligibility both = lib.borrowEligibility(r1, d(2026, 2, 3));
    check(both.status == BorrowEligibilityStatus::HasOverdueAndUnpaidFine &&
              both.overdueCount == 1 && both.unpaidFineCents == 30 &&
              !both.canBorrow,
          "四种资格之一：既有逾期未还又有欠费（30分）");
    check(lib.borrowBook(r1, c3, d(2026, 2, 3)) ==
              BorrowLoanStatus::HasOverdueAndUnpaidFine,
          "借书入口拒绝两者都有状态");
    check(lib.renewalEligibility(l1, d(2026, 2, 3)).status ==
              RenewalEligibilityStatus::ReaderHasOverdueAndUnpaidFine,
          "续借入口同样拒绝有逾期+欠费");

    // 3. 先缴清后还：02-03 不还书先缴费 30 分 -> 变为“仅有逾期未还，无欠费”
    PaymentRecord pay1;
    check(lib.settleAllReaderFines(r1, d(2026, 2, 3), &pay1) ==
              SettleFinesStatus::Ok &&
              pay1.totalCents == 30 && pay1.allocations.size() == 1 &&
              pay1.allocations[0].loanId == l2 &&
              pay1.allocations[0].amountCents == 30,
          "未还书先全额结清截至当日费用 30 分");
    // 同日重复提交不再生成 0 元事件或消耗编号
    check(lib.settleAllReaderFines(r1, d(2026, 2, 3)) ==
              SettleFinesStatus::NoUnpaidFine &&
              lib.payments().size() == 1,
          "当日已结清后重复缴费返回 NoUnpaidFine，不创 0 元事件");

    const BorrowEligibility overdueOnly = lib.borrowEligibility(r1, d(2026, 2, 3));
    check(overdueOnly.status == BorrowEligibilityStatus::HasOverdue &&
              overdueOnly.overdueCount == 1 &&
              overdueOnly.unpaidFineCents == 0 && !overdueOnly.canBorrow,
          "四种资格之二：先缴清当日欠费但仍未还书 -> 仅有逾期（不可借）");
    check(lib.borrowBook(r1, c3, d(2026, 2, 3)) == BorrowLoanStatus::HasOverdue,
          "借书拒绝仅有逾期未还状态");

    // 禁止归还早于付款日
    check(lib.returnBook(l2, d(2026, 2, 2)) ==
              ReturnLoanStatus::ReturnBeforePayment,
          "回填归还日期早于付款日期被拒绝");

    // 次日（02-04）仍未还 l2 -> 又新增 1 天 10 分（已缴 30 分不重复收取）
    const query::ReaderFineSummary nextDaySummary =
        query::build_reader_fine_summary(lib, r1, d(2026, 2, 4));
    check(nextDaySummary.status == query::FineQueryStatus::Ok &&
              nextDaySummary.totalAccruedCents == 40 &&
              nextDaySummary.totalPaidCents == 30 &&
              nextDaySummary.totalUnpaidCents == 10,
          "先缴清次日未还仅新增 10 分，已缴 30 分不重复收费");

    // 02-04 归还 l2 但未缴这 10 分 -> 变为“仅有欠费，无逾期未还”
    check(lib.returnBook(l2, d(2026, 2, 4)) == ReturnLoanStatus::Ok,
          "先缴后还最终正常还书");
    const BorrowEligibility fineOnly = lib.borrowEligibility(r1, d(2026, 2, 4));
    check(fineOnly.status == BorrowEligibilityStatus::HasUnpaidFine &&
              fineOnly.overdueCount == 0 && fineOnly.unpaidFineCents == 10 &&
              !fineOnly.canBorrow,
          "四种资格之三：还清全部逾期书但仍欠 10 分 -> 仅有欠费（不可借）");
    check(lib.borrowBook(r1, c3, d(2026, 2, 4)) == BorrowLoanStatus::HasUnpaidFine,
          "借书拒绝仅有欠费状态");
    check(lib.renewalEligibility(l1, d(2026, 2, 20)).status ==
              RenewalEligibilityStatus::ReaderHasUnpaidFine,
          "续借窗口内但仍欠费被拒");

    // 全库欠费名单应包含已还清书但欠 10 分的 r1，且查询早于付款日 02-03 返回 InvalidDate
    const query::UnpaidFinesOverview unpaidOv =
        query::build_unpaid_fines_overview(lib, d(2026, 2, 4));
    check(unpaidOv.status == query::FineQueryStatus::Ok &&
              unpaidOv.unpaidReaderCount == 1 &&
              unpaidOv.totalUnpaidCents == 10 &&
              unpaidOv.items[0].readerId == r1 &&
              unpaidOv.items[0].overdueCount == 0 &&
              unpaidOv.items[0].unpaidCents == 10,
          "欠费名单包含已还清书但仍欠费的读者");
    check(query::build_reader_fine_summary(lib, r1, d(2026, 2, 2)).status ==
              query::FineQueryStatus::InvalidDate,
          "查询早于付款日期返回 InvalidDate，不负欠费不退款");

    // 02-04 缴清剩余 10 分 -> 变为“两者皆无（Ok）”，可借可续借；r2 账目依然清零
    PaymentRecord pay2;
    check(lib.settleAllReaderFines(r1, d(2026, 2, 4), &pay2) ==
              SettleFinesStatus::Ok &&
              pay2.totalCents == 10,
          "结清剩余 10 分");
    const BorrowEligibility clearState = lib.borrowEligibility(r1, d(2026, 2, 4));
    check(clearState.status == BorrowEligibilityStatus::Ok &&
              clearState.canBorrow && clearState.unpaidFineCents == 0,
          "四种资格之四：两者皆无恢复借阅与续借资格");
    check(lib.renewLoan(l1, d(2026, 2, 20)) == RenewalEligibilityStatus::Ok,
          "欠费结清后进入续借窗口成功续借至 04-01");

    // r2（同名、缺手机号、有旧备注）也借两册并逾期3天（60分），日期在 r1 付款日 02-04 之后
    int r2l1 = 0, r2l2 = 0;
    lib.borrowBook(r2, c4, d(2026, 1, 5), &r2l1);  // due 02-04
    lib.borrowBook(r2, c5, d(2026, 1, 5), &r2l2);  // due 02-04
    const query::UnpaidFinesOverview twoBooksOv =
        query::build_unpaid_fines_overview(lib, d(2026, 2, 7));
    check(twoBooksOv.status == query::FineQueryStatus::Ok &&
              twoBooksOv.unpaidReaderCount == 1 &&
              twoBooksOv.items[0].readerId == r2 &&
              twoBooksOv.items[0].unpaidCents == 60 &&
              twoBooksOv.items[0].overdueCount == 2 &&
              twoBooksOv.items[0].phone.empty() &&
              twoBooksOv.items[0].legacyContact == "旧备注分机 9",
          "两册各逾期 3 天合计 60 分；同名不串账且保留缺手机号与旧联系资料");

    // 同日缴清并归还两册
    PaymentRecord r2pay;
    check(lib.settleAllReaderFines(r2, d(2026, 2, 7), &r2pay) ==
              SettleFinesStatus::Ok &&
              r2pay.totalCents == 60 && r2pay.allocations.size() == 2 &&
              lib.returnBook(r2l1, d(2026, 2, 7)) == ReturnLoanStatus::Ok &&
              lib.returnBook(r2l2, d(2026, 2, 7)) == ReturnLoanStatus::Ok,
          "同日缴清多册并归还不重复收费");
    check(lib.borrowEligibility(r2, d(2026, 2, 7)).canBorrow &&
              query::build_unpaid_fines_overview(lib, d(2026, 2, 7))
                      .unpaidReaderCount == 0,
          "同日缴清并归还后欠费名单清空且资格恢复");
}

}  // namespace

int main() {
    checkPureFineMath();
    checkFourEligibilityAndPaymentWorkflows();

    std::cout << "CHECKS: " << g_checks << "，FAILURES: " << g_failures
              << "\n";
    return g_failures == 0 ? 0 : 1;
}
