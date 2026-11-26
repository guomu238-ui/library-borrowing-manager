#include "web/reader_service.h"

#include "model/library.h"
#include "query/book_catalog_json.h"
#include "query/reader_query_json.h"

namespace web {

ReaderService::ReaderService(LibraryRepository& repository)
    : repository_(repository) {}

HttpQueryResult ReaderService::listReaders(
    const std::string& keyword,
    query::ReaderFilter filter,
    std::optional<date_util::Date> asOfOverride) const {
    return repository_.read([&keyword, filter, asOfOverride](
                                const Library& lib,
                                const date_util::Date& repoToday) {
        const date_util::Date asOf = asOfOverride.value_or(repoToday);
        const query::ReaderListResult result =
            query::list_readers(lib, keyword, filter, asOf);
        return HttpQueryResult{200, query::json::serializeReaderList(result)};
    });
}

HttpQueryResult ReaderService::getReaderDetail(
    int readerId,
    std::optional<date_util::Date> asOfOverride) const {
    return repository_.read(
        [readerId, asOfOverride](const Library& lib,
                                 const date_util::Date& repoToday) {
            const date_util::Date asOf = asOfOverride.value_or(repoToday);
            const query::ReaderDetailResult result =
                query::get_reader_detail(lib, readerId, asOf);
            const int statusCode =
                (result.status == query::ReaderQueryStatus::ReaderNotFound)
                    ? 404
                    : 200;
            return HttpQueryResult{statusCode,
                                   query::json::serializeReaderDetail(result)};
        });
}

HttpQueryResult ReaderService::createReader(
    const CreateReaderInput& input,
    std::optional<date_util::Date> asOfOverride) {
    HttpQueryResult fieldErr;
    if (!validateSingleLineField(input.name, "InvalidName", "姓名", fieldErr) ||
        !validateSingleLineField(input.phone, "InvalidPhone", "手机号",
                                 fieldErr) ||
        !validateSingleLineField(input.email, "InvalidEmail", "邮箱",
                                 fieldErr)) {
        return fieldErr;
    }

    int newReaderId = 0;
    return repository_.write(
        false,
        [&input, &newReaderId](Library& lib, const date_util::Date&, bool,
                               HttpQueryResult& errOut) {
            const AddReaderStatus addStatus = lib.addReader(
                input.name, input.phone, input.email, &newReaderId);
            switch (addStatus) {
                case AddReaderStatus::Ok:
                    return WriteDecision::Commit;
                case AddReaderStatus::EmptyName:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError("EmptyName",
                                                         "姓名不能为空。")};
                    return WriteDecision::Abort;
                case AddReaderStatus::EmptyPhone:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError(
                                 "EmptyPhone",
                                 "手机号不能为空，请填写 11 位 1 开头数字。")};
                    return WriteDecision::Abort;
                case AddReaderStatus::InvalidPhone:
                    errOut = HttpQueryResult{
                        400,
                        query::json::serializeError(
                            "InvalidPhone",
                            "手机号须为 11 位以 1 开头的 ASCII 数字（不含空格、全角数字或 +86）。")};
                    return WriteDecision::Abort;
                case AddReaderStatus::InvalidEmail:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError(
                                 "InvalidEmail",
                                 "邮箱格式无效（请填写常见 ASCII 邮箱，或留空）。")};
                    return WriteDecision::Abort;
                case AddReaderStatus::ReaderIdExhausted:
                    errOut = HttpQueryResult{
                        409, query::json::serializeError(
                                 "ReaderIdExhausted",
                                 "读者编号已达到上限，无法继续分配。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&newReaderId, asOfOverride](const Library& savedLib,
                                     const date_util::Date& repoToday, bool) {
            const date_util::Date asOf = asOfOverride.value_or(repoToday);
            const Reader* created = savedLib.findReader(newReaderId);
            if (created == nullptr) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "InternalError", "读者保存成功但未能读取新建资料。")};
            }
            const query::ReaderSummaryItem summary =
                query::build_reader_summary(savedLib, *created, asOf);
            return HttpQueryResult{
                201, query::json::serializeReaderCreated(asOf, summary)};
        },
        input.expectedGeneration);
}

HttpQueryResult ReaderService::updateReaderContact(
    const UpdateReaderContactInput& input,
    std::optional<date_util::Date> asOfOverride) {
    HttpQueryResult fieldErr;
    if (!validateSingleLineField(input.phone, "InvalidPhone", "手机号",
                                 fieldErr) ||
        !validateSingleLineField(input.email, "InvalidEmail", "邮箱",
                                 fieldErr)) {
        return fieldErr;
    }

    bool changed = false;
    return repository_.write(
        false,
        [&input, &changed](Library& lib, const date_util::Date&, bool,
                           HttpQueryResult& errOut) {
            const UpdateReaderContactStatus updateStatus =
                lib.updateReaderContact(input.readerId, input.phone,
                                        input.email, &changed);
            switch (updateStatus) {
                case UpdateReaderContactStatus::Ok:
                    return changed ? WriteDecision::Commit
                                   : WriteDecision::NoChange;
                case UpdateReaderContactStatus::NotFound:
                    errOut = HttpQueryResult{
                        404, query::json::serializeError("ReaderNotFound",
                                                         "指定的读者编号不存在。")};
                    return WriteDecision::Abort;
                case UpdateReaderContactStatus::CannotClearPhone:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError(
                                 "CannotClearPhone",
                                 "已有手机号的读者不能清空手机号。")};
                    return WriteDecision::Abort;
                case UpdateReaderContactStatus::InvalidPhone:
                    errOut = HttpQueryResult{
                        400,
                        query::json::serializeError(
                            "InvalidPhone",
                            "手机号须为 11 位以 1 开头的 ASCII 数字（不含空格、全角数字或 +86）。")};
                    return WriteDecision::Abort;
                case UpdateReaderContactStatus::InvalidEmail:
                    errOut = HttpQueryResult{
                        400, query::json::serializeError(
                                 "InvalidEmail",
                                 "邮箱格式无效（请填写常见 ASCII 邮箱，或留空）。")};
                    return WriteDecision::Abort;
            }
            return WriteDecision::Abort;
        },
        [&input, &changed, asOfOverride](const Library& savedLib,
                                         const date_util::Date& repoToday,
                                         bool) {
            const date_util::Date asOf = asOfOverride.value_or(repoToday);
            const Reader* updated = savedLib.findReader(input.readerId);
            if (updated == nullptr) {
                return HttpQueryResult{
                    500, query::json::serializeError(
                             "InternalError", "联系方式保存后未定位到读者资料。")};
            }
            const query::ReaderSummaryItem summary =
                query::build_reader_summary(savedLib, *updated, asOf);
            return HttpQueryResult{
                200, query::json::serializeReaderContactUpdated(asOf, changed,
                                                                summary)};
        },
        input.expectedGeneration);
}

}  // namespace web
