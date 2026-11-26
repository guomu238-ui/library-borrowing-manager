#pragma once

#include <cstdio>
#include <cstddef>
#include <string>

// 日期模块：YYYY-MM-DD 文本格式的解析与格式化、日历合法性校验、按天加减。
// 只处理公历日期（范围 0001-01-01 至 9999-12-31），不做时区/夏令时换算。
namespace date_util {

struct Date {
    int year = 0;
    int month = 0;
    int day = 0;
};

inline bool isLeapYear(int year) {
    return (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
}

// 返回该年该月的天数；月份非法时返回 0。
inline int daysInMonth(int year, int month) {
    static const int kDays[12] = {31, 28, 31, 30, 31, 30,
                                  31, 31, 30, 31, 30, 31};
    if (month < 1 || month > 12) {
        return 0;
    }
    if (month == 2 && isLeapYear(year)) {
        return 29;
    }
    return kDays[month - 1];
}

inline bool isValid(const Date& value) {
    if (value.year < 1 || value.year > 9999) {
        return false;
    }
    if (value.month < 1 || value.month > 12) {
        return false;
    }
    return value.day >= 1 && value.day <= daysInMonth(value.year, value.month);
}

inline bool isDigit(char c) {
    return c >= '0' && c <= '9';
}

// 严格解析 YYYY-MM-DD：恰好 10 个字符、分隔符位置正确、全为数字、日期本身合法。
inline bool tryParse(const std::string& text, Date& out) {
    if (text.size() != 10) {
        return false;
    }
    if (text[4] != '-' || text[7] != '-') {
        return false;
    }
    const int digitPositions[8] = {0, 1, 2, 3, 5, 6, 8, 9};
    for (const int pos : digitPositions) {
        if (!isDigit(text[static_cast<std::size_t>(pos)])) {
            return false;
        }
    }

    Date value;
    value.year = (text[0] - '0') * 1000 + (text[1] - '0') * 100 +
                 (text[2] - '0') * 10 + (text[3] - '0');
    value.month = (text[5] - '0') * 10 + (text[6] - '0');
    value.day = (text[8] - '0') * 10 + (text[9] - '0');
    if (!isValid(value)) {
        return false;
    }
    out = value;
    return true;
}

inline std::string format(const Date& value) {
    char buffer[16];
    std::snprintf(buffer, sizeof(buffer), "%04d-%02d-%02d", value.year,
                  value.month, value.day);
    return std::string(buffer);
}

// 以下两个函数使用 Howard Hinnant 的公历日期算法：
// 把日期换算成自 1970-01-01 起的天数再加减，自动处理月份长度、年底进位和闰年。
inline long long daysFromCivil(int year, int month, int day) {
    year -= month <= 2 ? 1 : 0;
    const long long era = (year >= 0 ? year : year - 399) / 400;
    const unsigned int yoe = static_cast<unsigned int>(year - era * 400);
    const unsigned int doy =
        static_cast<unsigned int>((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 +
                                  day - 1);
    const unsigned int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + static_cast<long long>(doe) - 719468;
}

inline void civilFromDays(long long z, int& year, int& month, int& day) {
    z += 719468;
    const long long era = (z >= 0 ? z : z - 146096) / 146097;
    const unsigned int doe = static_cast<unsigned int>(z - era * 146097);
    const unsigned int yoe =
        (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    const int y = static_cast<int>(yoe) + static_cast<int>(era) * 400;
    const unsigned int doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    const unsigned int mp = (5 * doy + 2) / 153;
    const unsigned int d = doy - (153 * mp + 2) / 5 + 1;
    const unsigned int m = mp + (mp < 10 ? 3 : -9);
    year = y + (m <= 2 ? 1 : 0);
    month = static_cast<int>(m);
    day = static_cast<int>(d);
}

// 返回 from 之后 days 天的日期；days 为负数表示向前。
inline Date addDays(const Date& from, int days) {
    const long long serial =
        daysFromCivil(from.year, from.month, from.day) + days;
    int year = 0;
    int month = 0;
    int day = 0;
    civilFromDays(serial, year, month, day);
    return Date{year, month, day};
}

// 比较两个日期：a 早于 b 返回负数，相等返回 0，晚于返回正数。
inline int compare(const Date& a, const Date& b) {
    if (a.year != b.year) {
        return a.year < b.year ? -1 : 1;
    }
    if (a.month != b.month) {
        return a.month < b.month ? -1 : 1;
    }
    if (a.day != b.day) {
        return a.day < b.day ? -1 : 1;
    }
    return 0;
}

// 返回从 from 到 to 经过的公历天数（to - from）；to 晚于 from 为正数，同日为 0。
inline long long diffDays(const Date& from, const Date& to) {
    return daysFromCivil(to.year, to.month, to.day) -
           daysFromCivil(from.year, from.month, from.day);
}

}  // namespace date_util
