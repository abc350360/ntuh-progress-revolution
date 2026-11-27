# stool OB 與 P pending 修正交接給 Claude

- 時間：2026-11-17 16:27 Asia/Taipei
- 使用者指定：Claude Code，Opus 5.5，High effort，繼續目前工作。
- 專案：`C:/Users/user/Desktop/Claude/projects/ntuh-progress-revolution`；同步專案：`C:/Users/user/Desktop/Claude/projects/ntuh-progress-writer`。
- 目標：stool OB 醫囑前日開立、隔日才採檢已有報告時不再誤列 pending；短名稱 P 醫囑應與同日檢驗 P 結果對應。

## 最新磁碟狀態優先於聊天歷史

- 交接前核對：工作畫面 `main` HEAD `7285190`，前一筆 `2ea371f` 是 v0.6.2 的 stool／P 修正；writer HEAD `aaae676`，版本 v0.2.9。兩個 repo 當時乾淨。
- README 已記載 Ego-lite 安裝 v0.6.2。這些是後續工作產生的狀態；不要把較早的「還沒同步、建置、安裝」當成現在狀態，也不要重做已完成的修改。
- 本交接檔是交接時唯一新增的文件。先看目前 diff、最新 commit 與 README，再決定哪些工作尚未完成。

## 本輪早先確認過的原因與驗證

- stool 案例：醫囑日期 11/16，實際 Stool 分組的 O.B. 報告採檢日 11/17，已有 1+。日期應保留 11/17。
- P 案例：醫囑名稱為 `P (STAT) (Specimen:BLO)`，同日確實有 P 結果；舊對照表只有 Phosph，才誤入 Others pending。
- 早先 Node 回歸測試 16/16 通過；後續 checkout 又有修改，請以目前測試結果為準。關鍵防護包含：先配同日 stool 報告、隔日匹配不可把同一報告抵兩天的醫囑，真正缺結果仍 pending，P 不誤認為 PCT／PTT。

## 瀏覽器與資料界線

- 嚴格遵守 AGENTS.md：HIS 只讀，不按插入、補進 Lab、帶入、暫存、確認、新增 Note 或 Data 的選；既有 note 不重新整理，也不導航覆蓋。
- Ego Lite 先前使用 taskSpace 0，當時 p1 是病房清單，p2 是使用者原病程頁，p3 是獨立的 P 案例驗證頁。這是早先標籤，可能已變；先查看目前 spaces、tabs 與 ownership，再繼續，勿重建另一個工作空間來繞過狀態。
- 原病程頁 textarea baseline、指定案例的唯讀診斷與操作腳本僅在 `C:/Users/user/AppData/Local/Temp/ntuh-progress-stool-phosphate-20261117/`。那裡可能含病人資料與憑證，不得複製入 repo、提交、或在回覆列出識別資訊。
- 之前為避免 HIS 固定視窗名稱覆蓋使用者 note，暫時攔截病房頁的 window.open，另開獨立驗證頁。window.open 已還原；CDP 新文件腳本在另一次呼叫清除時回 Script not found，並未持續保留。

## 接續

- 自行核對既有修正、共用檔案同步、成品版本與驗證證據。若工作已完成，就直接回報完成範圍與限制。
- 若有必要才修正、測試、唯讀驗證或更新安裝。使用者本輪沒有要求新增功能；不要擴大修改。
- 先前 v0.6.1／v0.2.8 的 push 已完成；不要把那次指示直接視為任何新版本的無條件 push 授權。
- 不另開子代理。
