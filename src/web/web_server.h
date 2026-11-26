#pragma once

#include <filesystem>
#include <functional>
#include <string>

namespace web {

struct WebServerConfig {
    std::string host = "127.0.0.1";
    int port = 4180;
    std::filesystem::path dataPath;
    std::filesystem::path uiRoot;
};

// 校验前端静态白名单文件是否存在并启动阻塞式本机只读 HTTP 服务。
// 仅绑定配置地址（默认 127.0.0.1），并在 Windows 上启用独占端口绑定。
int runWebServer(const WebServerConfig& config, std::string& error,
                 const std::function<void()>& onBound = {});

// Desktop host: stop this process's server, drain active handlers, then join its thread.
// Never terminates another process or exposes a public shutdown HTTP endpoint.
void requestWebServerStop();

// 校验 uiRoot 目录是否包含全部只读前端白名单资产。
bool validateUiRoot(const std::filesystem::path& uiRoot, std::string& error);

}  // namespace web
