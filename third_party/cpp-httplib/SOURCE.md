# cpp-httplib 第三方依赖记录

- **库名称**：`yhirose/cpp-httplib`
- **固定版本**：`v0.67.0`（与官方 tag 一致，未跟踪 `master`，构建时不联网下载）
- **官方来源**：
  - 源码仓库：<https://github.com/yhirose/cpp-httplib/tree/v0.67.0>
  - 单头文件：<https://raw.githubusercontent.com/yhirose/cpp-httplib/v0.67.0/httplib.h>
  - 许可证：<https://raw.githubusercontent.com/yhirose/cpp-httplib/v0.67.0/LICENSE>（MIT License）
- **文件与 SHA-256 校验值**：
  - `httplib.h`（869,434 字节）：`3EC770608B295D12BF7BB6CCA47F4B8249F6E15261E2587BA0B288F4BFC397CE`
  - `LICENSE`（1,075 字节）：`4B45CBE16D7B71B89AE6127E26E0D90A029198CA5E958AD8E3D0B8BBED364D8B`
- **使用边界**：
  - 仅在 `library_web`（`src/web/`）目标中使用；不进入 `library_core`、`Library` 业务模型、`src/query/book_catalog.*` 或存储层。
  - 仅使用普通本地 HTTP（`127.0.0.1`），未开启 OpenSSL / Zlib / Brotli / zstd 等可选依赖。
