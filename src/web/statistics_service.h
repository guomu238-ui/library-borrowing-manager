#pragma once

#include "query/borrowing_statistics.h"
#include "web/library_repository.h"

namespace web {

// 统计只读应用服务：通过唯一共享 LibraryRepository 在单次互斥锁与同一当日快照下
// 同时生成「在借与逾期总览」和「书籍借阅排行榜」，不写入磁盘、不消耗任何编号。
class StatisticsService {
public:
    explicit StatisticsService(LibraryRepository& repository);

    HttpQueryResult getStatistics(query::RankingScope scope,
                                  bool overdueOnly) const;

private:
    LibraryRepository& repository_;
};

}  // namespace web
