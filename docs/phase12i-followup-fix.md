# 第十二阶段 I 小修复后续：文档口径清单（交 Gemini）

> 来源：DeepSeek 复审 `docs/phase12i-minor-fix-report.md` 时发现的一处**文档内部自相矛盾**（R-1/R-2/O-1 的实现本身已复验通过，不需要再动代码）。
> 范围极窄：**只改 `docs/ui-contract-draft.md` 一个文件**。不涉及任何源码、测试、构建脚本与数据文件。

## 一、必须改（2 处，硬错误）

事实依据：`src/storage/library_store.cpp:29` 为 `constexpr int kFormatVersion = 9;`，当前任何一次成功写盘都落 `library-data 9`；同一份 `ui-contract-draft.md` 的 `:146`、`:153`、`:188` 也已经按 v9 描述。只有下面两行还写着 8。

1. `docs/ui-contract-draft.md:84`
   - 现文：`…复用 Library::borrowBook 与 storage::save_library 原子落盘（library-data 8）…`
   - 改为：`…原子落盘（library-data 9）…`
2. `docs/ui-contract-draft.md:114`
   - 现文：`…并由 storage::save_library 原子写入 library-data 8（保存失败自动回滚并返回 500 SaveFailed）…`
   - 改为：`…原子写入 library-data 9（…）…`

只改这两处括号里的版本号，其余句子一个字都不要动。

## 二、建议改（口径陈旧，1 处）

3. `docs/ui-contract-draft.md:3`
   - 现文：`…第十二阶段 A～H 已完成…；第十二阶段 I（四项管理完善规划）补充以下固定接口与状态契约：…`
   - 问题：第十二阶段 I 已经实现并审核通过，写成「规划」会让读者以为这些接口还没落地。
   - 建议：把 `第十二阶段 I（四项管理完善规划）` 改成 `第十二阶段 I（四项管理完善，已完成接入）`，或改写为 `…第十二阶段 I 已完成的四项管理完善，对应以下固定接口与状态契约：…`。
   - 这一条是措辞，允许按你的行文习惯微调，只要不再出现「规划」二字。

## 三、可选（1 处，若你想一并收拾）

4. `docs/ui-contract-draft.md:9` 的 `1. 只读优先，先接只读再接写操作：…写操作在后续独立阶段接入。` 是第十二阶段 A 时期的模板话；现在写接口（借还、缴费、资料修改、备份恢复）都已接入。若保留「原则」语气，可改为 `…写操作已在第十二阶段 C～I 分阶段接入，仍保持先只读后写入的交付顺序。`

## 四、红线（不做就会被打回）

1. **只允许改 `docs/ui-contract-draft.md`**。`src/`、`tests/`、`CMakeLists.txt`、`ui-prototype/` 一个字节都不要动。
2. **不许改历史文档**：`docs/phase10b-task.md`、`docs/phase11-task.md`、`docs/phase12d-fix-report.md`、`docs/phase12e-report.md`、`docs/phase12f-report.md` 里出现的 `library-data 8` 是各自阶段的真实记录，属**历史事实**，改了就是伪造历史。本清单只处理 `ui-contract-draft.md`。
3. **不许顺手把审核结论改成「已验收」**，也不要动 `docs/phase12hi-deepseek-review.md`。
4. 不许重写整份 `ui-contract-draft.md`，只能做定点替换（保持其余 185 行不变）。

## 五、自检（做完请贴输出）

```powershell
# 1) 本文档内不应再有 v8 写盘说法（期望：无输出）
Select-String -Path docs\ui-contract-draft.md -Pattern 'library-data 8'

# 2) 不应再有「规划」措辞（期望：无输出）
Select-String -Path docs\ui-contract-draft.md -Pattern '四项管理完善规划'

# 3) v9 说法应至少 5 处
(Select-String -Path docs\ui-contract-draft.md -Pattern 'library-data 9').Count

# 4) 只动了一个文件（除本清单外不应有其它新增改动）
git status --short

# 5) 文档改动不需要重新构建，但请确认源码零改动
git diff --stat -- src/ ui-prototype/ tests/ CMakeLists.txt
```

## 六、不需要做的事

- 不需要重新构建、不需要重跑任何验证器（纯文档改动）。
- 不需要改任何一行实现——R-1（控制台下架展示）与 R-2（前端「暂无法判定」）DeepSeek 已独立复验通过。
