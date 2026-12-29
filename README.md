# ntuh-progress-revolution

台大醫院 HIS 病程頁（`InsertProgressNoteContent.aspx`）的工作畫面：一支 Tampermonkey userscript，在病程頁右側嵌入生命徵象時間軸、用藥與醫囑變動、Lab、培養與藥敏等參考資料，並可把內容插進 note 的文字框。

**只讀資料**：腳本不寫病歷、不暫存、不改設定。插入的文字要使用者自己按 HIS 的暫存才會存檔。

## 功能與設計

- 內容：生命徵象、I/O、抗生素、培養共用一條時間軸；「自上一篇以來」的醫囑變動與 PRN；目前用藥；I/O 與體重；管路；Lab 表格（預設近 14 天，天數可改；欄位放不下時用 ‹ › 翻頁）；培養、未發報告與藥敏對照；影像報告；護理紀錄；護理交班。
- 隔離：工具列床號旁邊會標出這位病人目前的隔離，例如「隔離 MRSA VRE」。來源是醫囑清單裡的隔離醫囑：「空氣隔離-TB」取 TB、「接觸隔離-VRE」取 VRE，沒有後綴的（庫賈氏症隔離、防蚊隔離、飛沫隔離）取「隔離」前面那一段。只看括號前的醫囑本名，而且本名要以「隔離」或「隔離-XXX」結尾。檢查類醫囑常在括號註記裡寫「隔離」，例如心臟超音波的「(氧氣…隔離…)」，這些不算。開立算開始；被刪除，或另開一筆「取消「…隔離…」」算解除。滑鼠停上去看完整名稱與開立日。
- Lab 表格的分組：藥物濃度（Tacrolimus、Sirolimus、Everolimus/Certican、Vancomycin、Digoxin 等）自成一組 `Drug`。Multiplex PCR panel 的各個目標和抹片染色不放在 Lab 表格，改列在第三欄的「病原檢驗」（連同流感、新冠快篩），寫進 note 時屬於 `[Pathogen]`，例如 `<11/14> Pneumonia PCR: Haemophilus influenzae >=1.0E+07 copies/mL`，全陰性寫 `-`。
- Amylase（AMY）與 lipase（Lip）在血液 Lab 自成 `Pancreas`；體液的 AMY 留在原檢體分組。Blood gas 醫囑依當日 `A gas`／`V gas` 的血氣欄位比對，Lactic acid 對應 `LA`；有結果時不再另列 `Others pending`，明確指定動脈／靜脈的醫囑仍分開比對。
- 糞便潛血（Occult blood／Stool O.B.）的 pending 放在 `Stool`。常常隔天才留到檢體，所以同日沒有報告時，隔天的 O.B. 結果可以完成前一天唯一一筆還沒出的醫囑；一份報告只抵一筆，更早的醫囑不會被較晚的結果解除。醫囑名稱只寫 `P`（例如 `P (STAT)`）視為磷，對應 `Renal & e-` 的 P。檢體是嘔吐物（`Specimen:VOM`）等其他檢體的潛血不放 `Stool`，列在 `Others`。
- 抽血醫囑開立後隔幾天內被「修改」改期（例如 11/19 開、11/20 修改成 11/20 抽），原本那天不列 pending，跟培養醫囑的處理一樣。
- **檢驗帳本（v0.9.4 起，`src/lab-ledger.js`）：** 工作畫面與全病房交班單的 [Pathogen]、Lab 的 pending／rejected、not collected 都以帳本為準。帳本以檢體單號為單位，把三個來源對起來，規則是使用者 2026-12-08 定的：
  - **分類看科室。** 報告頁與未發送檢驗進度每個檢體都有「科室」。細菌室 B1–B6、黴菌室 MY、病毒 VF／VH／VI／VR／VS、P2 整個檢體是 [Pathogen]。其他科室是 Lab，但其中的病原項目拆到 [Pathogen]：染色（Gram、AFS、KOH、India ink，緊急檢驗組 RL 也做體液的染色）、培養，以及 `PNLab.pathoKey` 認得的病原檢驗（HIV Ag/Ab、梅毒、Aspergillus Ag、Cryptococcal Ag…）。血糖機 PO 與血庫 BK 不列。沒看過的科室先當 Lab，同時列進對帳。
  - **時間。** 有報告的用「採檢」時間，不用醫囑日；還沒出的用未發送頁的「登記」時間。未發送頁寫「登記: *」（SCC入站，還沒登記）時，用檢體單號前六碼的日期（YYMMDD）。
  - **狀態。** 報告頁有結果的寫結果；未發送頁的項目寫 `pending`；「退件」寫 `rejected`；「已採檢」超過一天還沒送到檢驗科寫 `not received`。醫囑有開、但同種檢體在開立前一天到之後三天內，報告頁與未發送頁都沒有，才寫 `not collected`。開立後被「修改」改到明天以後的不算。
  - **培養醫囑與檢體一對一。** 一個檢體能抵幾張培養醫囑，照它實際有的培養項目算（同一管糞便可以同時做 Salmonella/Shigella 與 Campylobacter）。痰 AFS＋TB 培養一次開三套是連續三天各留一套：第 k 套算在開立後第 k 天，那天過完還沒有才寫 `not collected`。C. difficile、抗原這類單項檢驗只要同種檢體有病原檢體就算收到。
  - **保留多久。** 病原的 pending 住院期間都留；入院前 7 天內（急診）的算這次住院，更早的（前一次住院還沒出的 TB 培養）不列。Lab 的 pending、rejected、not received 只留一週。rejected 之後同一種檢體已經重送（病原）或重抽有結果（Lab）就不寫。
  - **寫法。** 同一天的 B/C 各套照部位寫成一行，部位與結果用 `/` 對應：`B/C (peri/CVC/portA): -/K. pneumoniae; S. aureus/-`；各套結果一樣只寫一次（`B/C (peri x2): -`），未發送頁沒寫部位的寫 `B/C x2: pending`（v0.9.21 起寫 x，「×」存進 HIS 會變亂碼）。note 裡同一天的 B/C 行（含舊寫法 `B/C (peripheral)`）算同一行，還有 pending 的會換成最新的。其他培養同一天同一種併成一行；染色與單項檢驗同一天兩個檢體結果不同就分兩行。**染色併進同一天、同一種檢體的培養**（v0.9.21）：痰 GS 併進 Sp/C、AFS 併進 TB/C；培養有結果（含初報）只寫培養，培養還沒出就在培養那一行寫染色結果（`Sp/C: GNB 1+; GPB 4+…`、`TB/C (sputum): AFS Neg.`）；培養退件時兩行都留。**培養只長正常菌叢（Mixed flora）時，同一個檢體的 GS 接在後面**（v0.9.24）：`Sp/C: Mixed flora; GPC in cluster, GPC in chains 2+; GPB, GNB 4+; Epi. (>25/LPF); PMNs (10-25/LPF)`；同一天兩套培養結果不同就分兩行（note 裡同標題的兩行各對各的）。說明欄有「痰檢體品質不良建議重新送檢」的檢體，培養（或寫 GS 的那一行）最後加 `, 品質差`，培養長菌也加；交班單判斷陽性時 Mixed flora 後面的 GS 與「品質差」不算。MRSA PCR 與抗藥基因的 `N/A`（前一項陰性所以沒做）不寫。C. difficile 寫 `toxin -; GDH +`。梅毒分成 `Syphilis Ab`、`RPR/VDRL`、`TPPA`。Lab 的整行 pending 項目超過 4 個時只列前 4 個與總數（骨髓的分子檢驗一次幾十項）。
  - **對帳。** 每個檢體單號最後都要有去處（Lab、Pathogen 某一行、或明確略過），報告頁的每個 Lab 檢體採檢日都要在 Lab 表格有一列。對不上的、讀不到科室的、未發送頁或醫囑沒載入的，列在全病房交班單面板的「檢驗對帳」。
- 沒有帳本時（舊的批次用法）的判斷：還沒收到檢體的檢驗（診療頁狀態「報到」）寫 `not collected`，已送檢、報告還沒出的（「執行」）才寫 `pending`。醫囑簽收頁看不到這個狀態，所以用未發報告頁推斷：同種檢體（依醫囑的 `Specimen:` 代碼）在開立前一天到之後三天內都沒有登記，就當作還沒收檢體。未發報告頁沒載入或認不出檢體代碼時照舊寫 `pending`。已經出報告的檢體不會留在未發報告頁，所以抽血醫囑那天或隔天只要有任何血液檢驗結果，就不會寫 `not collected`。醫囑名稱的對照認得 `Bilirubin, total／direct`、`Total Protein`；對照表沒有的項目，當天任何一組有同名欄位的結果也不算 pending。[Lab] 與培養（[Pathogen]）都用同一套判斷；note 裡原本寫 `not collected` 的那一行，之後收到檢體會換成 `pending`，有結果會換成結果。工作畫面不讀診療頁：那是開醫囑的頁面，背景載入可能干擾開著的其他病人。
- 「Pathogen」整批插入包含近 7 天培養與已載入的病原檢驗；只有 PCR、快篩、染色而沒有培養時也能使用。痰培養簡稱統一為 `Sp/C`，補入時仍能辨認舊的 `Spu/C`，避免重複。
- 每個區塊標題左邊有展開／收合鈕。預設收合：自上一篇以來、護理紀錄、護理交班。Lab 表格的每個項目都顯示（v0.11.0 起，使用者怕漏看）；每列與每組標題前的勾選是「帶入」：沒勾的照樣顯示（變淡），只是插入、「補進 [Lab]」與「帶入」時不帶，也不會為它列 pending。預設不勾：eGFR、整組 DC；A gas 只勾 pH、PCO2、PO2、HCO3、BE、LA，V gas 只勾 pH、PCO2、HCO3、BE、LA（Na、K、SO2、FiO2 這些不帶）。勾選以「組名|項目」記在 localStorage 的 `pnw.labOn`（只記改過的），所以 A gas 與 V gas 的同名項目可以分開設；舊版 `pnw.labHide` 隱藏的項目第一次開啟時轉成不帶。收合設定記在 `pnw.fold`。這些設定所有病人共用。
- Lab 表頭第三列「帶入」可以勾選要帶進 note 的抽血日；「補進 [Lab]」、一鍵帶入與各組的插入鈕都只帶勾選的日子。沒改過勾選時是預設：上一篇之後的新日期（「補進 [Lab]」則是 note 裡 [Lab] 最後日期之後的全部）。勾選只在這次開著的頁面有效，工具列的「還原」回到預設。
- 每一列都有「插入」鈕，把文字插到 HIS 原生文字框的游標處。「補進 [Lab]」會把 note 裡 [Lab] 最後日期之後的新結果接到既有表格下面（用 `PNLab.process`）；只會加行，不會刪掉或改寫原有內容。
- 插入的目標欄位：
  - Free note 只有一個文字框，就插在那裡。
  - HIS 的結構化 Progress／Weekly／On-service／Off-service 有很多欄位：插進「使用者最後點過的那個欄位」，狀態列會寫出欄位名稱。
  - 還沒點過任何欄位時：V/S 進 Objective（On-service 進 Physical Exam and Assessment），其餘進目前這個 PAP 的 Assessment。
  - 「補進 [Lab]」優先找有 `[Lab]` 段的欄位。
- 一鍵帶入（工具列的「帶入」）：把今天要更新的資料放進目前這篇 note 對應的地方。原則是只填空的地方、只加不刪；每個欄位都能 Ctrl+Z 復原，不會存檔。
  - V/S：結構化 Progress 放進 Objective（On-service 是 Physical Exam and Assessment），Free note 放進 `[V/S]` 段。那裡是空的就填入；**每一行都是 V/S 數值**（前一篇帶過來的舊數值）就整段換成新的；夾了別的字（例如 HIS 帶的 Pain 分數、手寫的描述）就不動。在時間軸上選了時間點時，帶入的是那個時間的數值。
  - `[O2]`／`[Resp]`（也認 `[Respiratory]`、`[O2 demand]`、`[Oxygen]`、`[Ventilator]`）：有這一段才更新，寫成一行 `HFNC(30%,30L) SpO2: 99%`（和 V/S 同一筆 SpO2，時間軸選了時間點就用那個時間）。裝置以護理紀錄為準；紀錄只有數字時用當時有效的常規給氧醫囑補裝置（流量 ≥20 L 不拿 N/C、面罩的醫囑，推測 HFNC）；紀錄完全沒填寫 `RA`（停氧後 N/C、面罩、HFNC 的醫囑常沒刪；只有 BiPAP、CPAP、呼吸器的常規醫囑照醫囑寫）。段落裡只有裝置、設定、SpO2 的行算給氧狀態，換成新的；`keep wean FiO2` 這類手寫的行保留。游標停在這一段時，帶入列也有「更新 [O2]」。
  - 管路（v0.11.2 起改成更新）：結構化 Progress 放 Assessment of Catheterization，Free note 放 `[Tube]` 段（沒有這一段就不加）。已經寫的那一行只換 `since MM/DD (Dn)`，手寫的部位與說明保留（`鼻胃管 since 12/13 (D3), for feeding` → `(D11)`）；HIS 有、note 沒寫的接在段尾。對行的方法：名稱（HIS 的中文名、括號裡的英文名，或常用簡稱：`尿路導管` 認 `Foley`、`鼻胃管(Nasal-gastric tube)` 認 `NGT`、`人工動靜脈廔管` 認 `AVG`，對照表在 `page.js` 的 `TUBE_ALIAS`）加放置日期都一樣的先對，再對只有名稱一樣的（重新放置，日期換新的），最後對只有日期一樣的（自己取的簡稱）。note 裡有 `since MM/DD`、但 HIS 已經沒有的（可能已拔）不刪，狀態列列出名稱。Data 欄「管路」標題列有「更新管路」；游標停在 `[Tube]` 段或 Assessment of Catheterization 時，帶入列也有。每條管路右邊的按鈕只是插入那一行。
  - Lab：有 `[Lab]` 段就把新結果接在既有表格後面（同「補進 [Lab]」）。結構化 note 的 Assessment 沒有 `[Lab]` 段時，在最後加一段，只放上一篇之後的新抽血日。
  - 影像：寫進 `[Image]` 段，一筆一行 `<MM/DD> 檢查名稱: Impression`；有醫囑還沒報告的寫 `pending`。沒有 `[Image]` 段時接在 `[Lab]` 段後面新增；note 用的是 `[CXR]`、`[CT]` 這類分開的段落時不新增。
  - 病原：培養與病原檢驗（細菌、病毒、真菌…，流感與新冠快篩也算）寫進 `[Pathogen]` 段，一筆一行 `<MM/DD> 檢體或項目: 結果`，還沒發的寫 `pending`。沒有這一段時接在 `[Abx]` 段後面新增，沒有 `[Abx]` 就接在 `[Lab]` 後面。會新增的是：還在 pending 的、上一篇之後採檢的、以及採檢較早但上一篇之後才發報告的。「補進 [Lab]」也會一起補這一段。
  - 影像與病原這兩段會改到既有文字的只有三種情況，內容都不會少：原本寫 `pending`、現在有結果的那一行換成結果；舊寫法的 `[MM/DD]` 換成 `<MM/DD>`；舊版放在 `[Lab]` 底下的 `#. Culture:`、`#. Image:`，整段都是日期開頭的行時搬進新的段落（夾了手寫的字就留在原地）。
  - 做了什麼、哪些沒動和原因，都寫在狀態列（太長時滑鼠停在上面看全文）。再按一次不會重複加入。
- 時間軸：範圍有 24h／3 天／7 天／自訂（1–60 天）。在圖上點一個時間點，圖例與「插入 V/S」會改用那個時間的數值（一小時內最接近的各項）；再點一次或按「取消」回到最後一筆。
- 生命徵象（v0.7.0 重新設計，目的是讓變化和嚴重度一眼看得出來）：
  - **刻度（v0.10.0 起預設「放大」）：** 工具列「放大」開著時，各列的上下界依這段時間的數值決定（最少跨度：體溫 1.6 °C、心跳 30、呼吸 10、血壓 50、SpO₂ 8，不超出臨床刻度），起伏看得清楚。關掉回到固定的臨床刻度（體溫 35–40.5、心跳 40–160、呼吸 4–36、血壓 40–200、SpO₂ 80–100），跨天、跨病人比較嚴重度用。設定記在 `pnw.tlScale`。界線數值放在圖左邊一條 24px 的窄欄，資料從窄欄右邊開始畫。
  - **顏色：** 背景色帶照 NEWS2 各項的分段，黃是 1 分、橘 2 分、紅 3 分，白底是正常。點的顏色用同一套，正常的點是小空心圈。每個點都標數值（v0.11.0 起，使用者會把時間軸拉到最大看）：異常的與新的優先，先試點的上方、再試下方，和已標的字重疊就不標，所以時間軸拉得越大標得越多。血壓只標 SBP，MAP < 65 的那筆字標紅；血糖列也標。
  - **NEWS2 列（最上面）：** 每一筆紀錄的時間點，各項取 8 小時內最近的一筆，至少要有三項才算；有給氧再加 2 分。不含意識，因為生命徵象頁沒有 AVPU。色條是黃 1–4、橘 5–6 或單項 3 分、紅 ≥ 7，分數變了才寫數字。
  - **24 小時變化：** 圖例數值旁邊標出和 24 小時前（± 4 小時內最近的一筆）比的變化。變化夠大時改成紅底：體溫 1 °C、心跳 20、呼吸 6、SBP 30，SpO₂ 則是往下掉 3。
  - **血壓：** 收縮壓到舒張壓塗成一條帶子，上緣（收縮壓）是粗線，MAP 是虛線，另有一條 MAP 65 的線。MAP < 65 的點標紅。圖例寫成「111/60 (77)」：MAP 用護理紀錄括號裡的值（「109/62(78)N--」），沒有才用 (SBP + 2×DBP)/3 算。
  - **給氧列（v0.7.1）：** 上半是護理紀錄的實際給氧，下半是當時有效的給氧醫囑。
    - **紀錄的數字：** 每筆 SpO₂ 紀錄括號裡的 FiO₂ 與流量（列表只給「99%(45%,45L)」）。
    - **紀錄的供氧設備：** 生命徵象頁每筆 SpO₂ 紀錄點開後有「供氧設備」（1 Cannula、2 Mask、3 Non-Rebreathing、4 VCR、5 HFNC、6 Collar、7 Bi-PAP），只在單筆明細裡。抓取時跟原生頁點開紀錄一樣用 `VitalSign_getPopupWindowData.aspx?…&Type=getdata` 查（GET、只讀，和其他生命徵象查詢在同一把跨分頁鎖裡）。為了不要一筆一個請求，只查「數字和前一筆不一樣」的那筆與最後一筆；那筆沒勾設備就再查同一段的最後一筆，同一段的其他紀錄沿用。數字沒變、只換設備的情況看不出來。一位 HFNC、N/C、mask 換來換去的病人 7 天約 15 個請求，整體載入約 6 秒。
    - **給氧醫囑：** 醫囑清單裡本名以 On／Humidified／O2／Oxygen 開頭的（On O2 nasal cannula、On O2 mask、non-rebreathing mask、On BiPAP with facial mask、Humidified high flow oxygen therapy、On O2 collar、On Tracheal tube with ventilator）。只看「特殊醫囑」與括號前的本名，因為心臟超音波這類檢查醫囑的括號裡也會寫「mask > 5 L/min」。設定從醫囑選項取：FiO₂、流量、IPAP/EPAP、IP、PEEP。新增算開始，刪除算結束。同時有好幾筆時，代表的是常規優先於 PRN、再取裝置等級高的；只有 PRN 時畫虛線。
    - **裝置怎麼決定：** 優先用紀錄勾的設備；沒勾時用當時有效、非 PRN 的給氧醫囑（只在紀錄有填數字時）；都沒有就不猜，只用 FiO₂ 比輕重。流量 ≥ 20 L 當作 HFNC。沒填視為 room air。
    - **護理紀錄：** 是自由文字（「O2 nasal cannula 3L/min use」「On O2 mask 35% 8L」），寫法不一，沒有拿來畫圖，只在第三欄的護理紀錄裡看。
    - **畫法：** 輕重先比裝置等級（RA < N/C < 面罩／collar < NRM < HFNC < BiPAP < 呼吸器），同等級再比 FiO₂。相鄰同設定合併成一段，越重色條越深。設定一變就畫直線、寫新設定，加支持的標 ▲ 並畫紅線。標籤從最新的往回排，放不下的省略。
    - **圖例：** 寫目前設定、前一個設定與開始日期。滑鼠停上去看紀錄勾的設備、原始數字與當時的給氧醫囑。
  - **圖例寬度：** 圖例欄是 224px，數值、24 小時變化與範圍放得下。培養列的文字只寫在自己和下一個三角形之間（放不下就少寫幾種、標 +N），最右邊那個改寫在三角形左邊；體重太靠右就寫在點的左邊。
  - **其他：** 體溫圖例第二行是上次發燒（≥ 38 °C）的日期，在抓到的全部生命徵象裡找；沒有就寫幾天內無發燒。滑鼠停在時間軸上的說明框也會顯示 MAP、給氧設定與 NEWS2。
- 抓取範圍：生命徵象預設 7 天、I/O 7 天（最多 30 天）、檢驗 14 天；時間軸或 Lab 的天數調大時只重抓需要的來源。抗生素查到入院日（至少 31 天、最多 400 天），已停超過 10 天的收在「更早已停」，`[Abx]` 插入鈕帶整個住院期間。
- 多天的生命徵象走生命徵象頁的查詢介面，這個介面**不帶病人識別**（伺服器回「最後載入生命徵象頁的病人」）。防護有三層：同頁排隊、跨分頁的 Web Lock、以及拿帶病人識別的近兩天來源（OuterData）比對重疊時段，對不上就整份捨棄、只顯示近兩天並在時間軸標示。這次登入還沒開過生命徵象頁時，查詢會先失敗，腳本會用隱藏 iframe 載入一次該頁再重試（最多 8 秒）。
- 腳本查生命徵象前，會先打一次 `VitalSign_arrangeFieldGroupHandler.aspx?aa=…`。原生生命徵象頁每 16 分鐘也會這樣呼叫一次，用來延長登入，不寫入任何東西。這個 handler 只有帶 `mode=` 參數時才會改欄位設定，腳本不帶這個參數。
- **原生生命徵象頁只剩表頭和工具列、底下空白時（2026-11-28 遇過）：** 這是瀏覽器快取的問題，和這支腳本無關。
  - **原因：** HIS 在 11/16 更新了 `Nursing/javascript/windowTool.js`，配合「合併急診 TPR」的新功能。伺服器沒有給這個檔案快取期限，所以瀏覽器一直用快取裡的舊版。頁面本身不會被快取，已經在跑新程式，會呼叫只有新版 `windowTool.js` 才有的 `getERTPRRequestData()`。這一步丟出 ReferenceError，頁面就不會去查資料。
  - **修正：** 在生命徵象頁按 Ctrl+F5，或對那個檔案 `fetch(url, { cache: 'reload' })` 更新快取。
  - **確認方法：** 比對同一個 JS 檔用一般 `fetch` 和 `{ cache: 'no-store' }` 抓回來的內容，不一樣就是快取過期。
  - 之後其他 HIS 頁面突然空白或缺按鈕，先懷疑同一類問題。
- **只讀資料**。腳本不會按暫存、確認或新增；插入的內容要使用者自己按 HIS 的按鈕才會存檔。
- 不搬動 HIS 的表單元素，只加 CSS 讓出右側空間、把文字框拉高；工具列的「收起」可以回到原生版面。在 iframe 裡不會啟動（`ntuh-progress-writer` 的 `/pn` 寫入流程用隱藏 iframe 載入病程頁，兩者互不干擾）。
- 寬度：右側面板預設是 `視窗寬 − 700`，限制在 700–1240px；面板不到 1080px 時改成兩欄、整區一起捲，工具列分兩行（第二行是狀態、放大、精簡、清單、重抓、收起）。
- 拖曳調整（v0.10.0）：面板左緣拖曳改寬度（480px 到視窗寬 − 320px，`pnw.dockW`）；時間軸下緣拖曳改高度（`pnw.tlH`，預設視窗高的 58%，多出來的高度依比重分給體溫、心跳、血壓這幾列）；三欄之間的分隔線拖曳改欄寬（每欄至少 220px，記成比例 `pnw.cols`，兩欄的窄版不適用）。雙擊分隔線回到預設。視窗高度不到 820px 時時間軸預設用精簡模式。
- 原始碼在 `src/workspace/`：`his.js`（資料層）、`view.js`＋`view.css`（顯示層，放在 shadow DOM 裡）、`page.js`（嵌入與插入）。`build.js` 給檢驗整理加了一個 `PNLabSummary.structured()`，交出各項目的值、單位、參考值與高低判定。
- **HIS 的病程頁把 `Date.now()` 改寫成回傳 Date 物件**（舊版 date.js）。`Date.now() + n` 會變成字串相接，所以 `src/workspace/` 一律寫 `(+new Date())`。模擬頁也照樣改寫了 `Date.now`，這類錯在院外就測得到。
- 院外測試：`prototype/his-mock/InsertProgressNoteContent.aspx/` 是模擬病程頁（假資料），用專案根目錄起一個靜態伺服器後開
  `http://localhost:8770/prototype/his-mock/InsertProgressNoteContent.aspx/?SESSION=MOCK&AccountIDSE=26T00000000&PersonID=A000000000`。
  網址加 `&kind=progress` 是結構化 Progress note 的版面，加 `&kind=none` 是還沒開任何 note。
- 院外用真實資料的形狀（版面、生命徵象這類要看真實資料量與怪格式的改動）：網址再加 `&fixture=名稱`，模擬頁改載 `http://127.0.0.1:8771/名稱.js`，時鐘撥回抓資料的那一刻。檔案放在專案外的 `C:/Users/user/Desktop/Claude/tmp/pn-fixtures/`，用 `python -m http.server 8771 --bind 127.0.0.1 --directory <那個資料夾>` 另起一個伺服器。內容是在病程頁 `JSON.stringify(__pnw.M)` 匯出、拿掉 `M.P`（姓名、病歷號、身分證、帳號）並全文取代後的結果，數值與日期是真的，所以只能留在本機、不可進 repo（見「病人資料」）。2026-12-15 從 11D 抓了五位：`long-stay`、`long-stay-2`（BiPAP、低體溫、低血壓、NEWS2 4）、`mid`、`mid-2`、`new-admit`（剛入院，生命徵象 5 筆）；同資料夾的 `shot-*.png` 是同一天真病程頁的截圖（視窗 1524×826 CSS px、DPR 1.25，病人標頭已塗黑）。左邊的 note 和 note 清單仍是假的。直接開病程頁網址（沒從病房清單點進去）時，第一次的多天生命徵象常被比對防護捨棄（0/19），重新載入一次就對上。
- 狀態（2026-11-17）：v0.6.0 在 HIS 病程頁實測過資料載入、時間軸（含自訂天數、點選時間點）、版面嵌入（Free note 與 Weekly Summary 表單）、收合、Lab 天數與翻頁、護理交班、抗生素查整個住院期間、多天生命徵象與病人比對。v0.6.1 已在 Ego-lite 的兩個 HIS 病程案例唯讀確認：Acinetobacter 名稱變體移出 Lab、肺炎 PCR 摘要保留陽性病原、Sp/C 顯示，以及 A gas／V gas 與 LA 的結果比對不再誤列 pending；前後全部 145 個 textarea 內容均相同。Pancreas 因這兩個案例沒有相關結果，仍只以假資料驗證。Ego-lite 已安裝 v0.6.1，重新讀回的腳本與建置檔完全相同。v0.6.2 在同兩類 HIS 案例注入 console 版唯讀確認：隔日才留檢體的 stool O.B. 與 `P (STAT)` 不再出現 pending，前後 145 個 textarea 內容相同；Ego-lite 的 Tampermonkey 已更新為 v0.6.2，讀回與建置檔完全相同。v0.6.3–v0.6.6（2026-11-22）在一位 HIS 病人唯讀確認：隔天改期的 16 筆抽血醫囑不再讓前一天整排 pending，隱藏 DC 整組後輸出不含 DC；診療頁顯示「報到」的嘔吐物潛血改寫成 `not collected`；注入 console 版前後 145 個 textarea 內容相同，Tampermonkey 已更新為 v0.6.6。第二位病人重算後，原本誤列的 Bilirubin、Total Protein `not collected` 不再出現。Lab 抽血日勾選在模擬頁測過 Free note 的「補進 [Lab]」與結構化 Progress 的「帶入」；培養的 `not collected` 只有單元測試，那位病人沒有符合的培養。v0.6.7 修正隔離標籤：醫囑名稱後面「( Frequency:…細項:解除條件…」整段不再顯示，只留 MRSA、CRE 這類病原名；在 HIS 病程頁注入後確認，前後 145 個 textarea 內容相同，Tampermonkey 已更新為 v0.6.7。v0.6.8（2026-11-28）改時間軸的生命徵象刻度、正常範圍色帶與上次發燒；在一位 HIS 病人注入 console 版唯讀確認 3 天與 7 天畫面、多天生命徵象比對 13/13，前後 145 個 textarea 內容相同；Tampermonkey 已更新為 v0.6.8（自動重新載入頁面為關閉），讀回與建置檔完全相同。v0.6.9 把刻度數字移到圖左邊的窄欄，不再和最左邊的點重疊；在另一位 HIS 病人注入確認（含「7 天內無發燒」），多天生命徵象比對 12/12，前後 145 個 textarea 內容相同；Tampermonkey 已更新為 v0.6.9，讀回與建置檔完全相同。v0.7.0（2026-11-28）重新設計生命徵象，並修正把心臟超音波誤當隔離。檢查都在一位 HIS 病人上唯讀完成：
  - **隔離：** 那位病人有三筆心臟超音波醫囑，括號註記寫了氧氣設定，隔離欄只剩 CRE、VRE。
  - **給氧格式：** 確認了實際的紀錄格式（只有 FiO₂ 與流量，沒有裝置），原本用流量推裝置的比法改成只比 FiO₂。
  - **資料與寫入：** 那位病人 35 筆血壓都有 MAP；多天生命徵象比對 11/11；注入前後 145 個 textarea 內容相同。
  - **Tampermonkey：** 已更新為 v0.7.0，讀回與建置檔完全相同。
- v0.7.1（2026-11-28）加了 SpO₂ 紀錄的供氧設備與給氧醫囑，修了圖例與培養列被切掉的字。檢查都在一位 HFNC、N/C、mask 交替使用的 HIS 病人上唯讀完成：
  - **供氧設備：** 66 筆紀錄的設備全部取得（HFNC、N/C、Mask）。
  - **給氧醫囑：** 解析出 HFNC 40%/40L、N/C 4L PRN、Mask PRN、HFNC 45%/45L 等醫囑區段。
  - **版面：** 圖例沒有文字被截斷。
  - **資料與寫入：** 多天生命徵象比對 9/9；注入前後 145 個 textarea 內容相同。
  - **Tampermonkey：** 已更新為 v0.7.1，讀回與建置檔完全相同。
  - 所有會寫進文字框的動作仍只在模擬頁測過，真實 HIS 上不操作。
- v0.9.9（2026-12-09）交班單：[Code/Key person]、[Nutrition]、[O2]、[Cir]、[Tube]、[PE] 這類短欄位後面常直接接問題列表（「#. Septic shock」「#. CAP」）沒有段落標題，原本整段被併進短欄位（22-01 的 Code 底下有 A/P、20-03 的 Nutrition 底下有整段計畫）；現在看到「#」開頭的行就結束短欄位，後面歸到計畫（E 欄）。[Meds] 依 ATC 第一碼分類（=腸胃與代謝=、=血液=、=心血管=、=荷爾蒙=、=抗感染=、=抗腫瘤與免疫=、=神經=、=呼吸=…，沒有 ATC 的放 =其他=），類內照開始時間排，分類之間不空行，整欄一起對齊。note 裡只有「======」「-----」的分隔線不帶進交班單。timeline 裡縮排的續行「       [POCUS] no PE…」原本被當成 [POCUS] 段落標題，後面的事件全掉進 D 欄的 [POCUS]（20-03）；現在縮排而且同一行還有內容的 [X] 算行內標記。2026-12-09 在病房清單上唯讀跑過 22-01、20-03 確認。
- v0.11.3（2026-12-29）使用者在 20-01 看到兩個問題：
  - **[O2] 寫成 `N/C(3L)`，病人其實 room air：** 12/17 開的 `On O2 nasal cannula 3 l/min, with titration` 停氧後沒刪，最近幾筆 SpO2 紀錄都沒填給氧，`o2Line` 就拿這筆醫囑補。改成紀錄沒填一律 `RA`，和時間軸給氧色條的判讀一致；只有 BiPAP、CPAP、呼吸器的常規醫囑還拿來補（機器支持時護理紀錄常不填）。Codex 交班的 [O2] 同一條規則，醫囑還在時附註在括號裡。
  - **管路找不到「更新」：** 「更新管路」原本只在游標停在 `[Tube]` 段時出現在帶入列，Data 欄每條管路的按鈕是插入一行。Data 欄「管路」標題列加「更新管路」（和 Lab 的「補進 [Lab]」同位置），按下去找有 `[Tube]` 段（或 Assessment of Catheterization）的欄位更新。
  - 驗證：單元測試通過。2026-12-29 在 ego lite 的 20-01 病程頁（沒有開著的 note）注入 console 版唯讀確認：[O2] 變成 `RA SpO2: 97%`，Data 欄管路標題列有「更新管路」，按下去只提示 note 裡沒有 [Tube] 段，注入前後欄位內容相同。**還沒在真的 note 上按過更新管路。** 同日已更新 ego lite 的 Tampermonkey（使用者按「更新」）。
- v0.11.2（2026-12-23）管路改成跟 [Abx]、[O2] 一樣用更新的（使用者）：一鍵帶入與帶入列的「更新管路」換掉已寫那一行的天數，沒寫的補上，已拔的只提醒不刪，規則見上面「一鍵帶入」。
  - 驗證：模擬頁（free note 與 `&kind=progress`）用 `__pnw.dryRun(text, { bsi: true })` 與按「帶入」測過；`tests/workspace.browser.js` 與單元測試通過。2026-12-23 在 ego lite 的 11D 病房清單另開 4 位有管路病人的病程頁（沒有開著的 note）注入 console 版唯讀試跑：HIS 的名稱是 `鼻胃管(Nasal-gastric tube)`、`尿路導管`、`中心靜脈導管(CVC)`、`人工動靜脈廔管`（尿管沒有英文名，所以加了簡稱對照表）；假 note 寫 `NGT`、`Foley`、`CVC (R IJV)`、`AVG (L arm)` 都對上，日期寫錯的換成 HIS 的日期，手寫說明保留，HIS 沒有的 PICC 只列在狀態列，重按不變；注入前後所有欄位內容相同。**還沒在真的 note 上按過帶入。**
- v0.11.1（2026-12-16）Lab 表格兩個錯（使用者看一位病人時發現）：
  - **A gas 的順序：** 表格的血氣、體液分組照報告頁的順序排，沒用檢驗整理的順序表，所以 LA 排在最上面（文字輸出本來就對）。現在 `structured()` 多交出 `specialOrder`，表格照 `pH PCO2 PO2 HCO3 BE LA SO2 FiO2` 排，沒列到的（K、iCa、Glucose…）接在後面。
  - **沒抽血的日子也出現：** 抽血日原本只要報告頁那天有任何項目就算，那天只有培養或病原檢驗（不放在 Lab 表格）時，表格會多一欄全是「–」。現在只算表格裡真的有值的日子。
  - 驗證：2026-12-16 在 ego lite 另開同一位病人的病程頁注入 console 版：原本空白的兩個日子不見了，剩下的抽血日每欄都有值；A gas 照新順序。v0.11.0 的 Tampermonkey 那時已經更新（使用者按「更新」，病程頁有新的圖示）。v0.11.1 也已更新到 ego lite 的 Tampermonkey：沒有注入 console 版、只靠 Tampermonkey 開同一位病人的病程頁，A gas 順序與抽血日都是新的結果。
- v0.11.0（2026-12-16）時間軸標數字、Lab 全部顯示與帶入勾選、檢驗分組（使用者）：
  - 時間軸各列（體溫、心跳、呼吸、SBP、SpO₂、血糖）每個點都標數值，見上面「顏色」。
  - Lab 預設近 14 天；全部項目都顯示，勾選改成「帶入」，預設見上面「每個區塊標題…」那段。`src/pn-lab.js` 的 `opts.hide` 多認「組名|欄位」（只在那一組不帶）。
  - 檢驗整理（`vendor/lab-summary.user.js`）：FDP 放進 Coagulation（D-dimer 後面）；Cortisol（報告寫 `Cortisol DL`）、ACTH 新增一組 `Adrenal`，排在 Thyroid 後面；A gas 的順序改成 `pH PCO2 PO2 HCO3 BE LA SO2 FiO2`。`src/pn-lab.js` 的醫囑對照加 FDP → Coagulation、ACTH／Cortisol → Adrenal（pending 放回這兩組）。FDP 的報告欄位名稱還沒在真資料看過，先認 `FDP`、`F.D.P.`、`FDP(STAT)`；如果 FDP 還出現在 Others，就是名稱不一樣。2026-12-16 已同步（v0.11.1 的版本）：ntuh-progress-writer 的 `src/pn-lab.js`、`vendor/lab-summary.user.js` 與 ntuh-admission-writer 的 `vendor/` 兩個檔整份複製（原本和這邊上一版完全相同），兩邊建置通過，pn-lab 單元測試各 33 項、admission-writer 7 項通過；NTUH-helper-labtable 是另一版，只改分組那幾行（v0.8.3）。三邊都只在本機 commit。
  - 工具列圖示：清單、交班、放大、精簡、展開各用不同的圖示（原本清單與交班一樣、放大／精簡／展開一樣）。
  - 驗證：單元測試（含新增的「組名|欄位」與 FDP／Adrenal pending）、模擬頁 `&fixture=long-stay-2`。2026-12-16 在 ego lite 開一位 11D 病人的病程頁注入 console 版唯讀確認：Lab 近 14 天、DC 與 eGFR 不勾、A gas 的 LA 在 BE 下面且只勾 pH～LA 加 PO2（Na、K、Cl、Hb、iCa、Glucose、FiO2、SO2 不勾）、分組裡有 Adrenal；時間軸每個點都有數字、血壓只標 SBP；這位病人有自備藥，「自備」標籤在真資料上確認過。沒有按插入或帶入。
- v0.10.0（2026-12-16）目前用藥接給藥紀錄、生命徵象放大與收合、加 GCS／血糖／尿量／排便、分割畫面可拖曳（使用者）：
  - **給藥紀錄（MAR）：** `S.mar()` 讀昨天與今天的 `Ward/AsynchronousProcessHandler.ashx?Mode=Query`。每種藥的 `Pattern` 是 24 個 0/1（一小時一格，PRN 與 AS ORDER 是空的，有時不滿 24 格），是排定的給藥時間。`MAR > DrugGivenList` 每天固定 24 格，`IDSE=0` 是空格；有簽的那格有 `Hour`（排定時段）、`ConfirmGiveDrugTime`（實際時間）、`Disposition`（`0` 已給、數字是未給原因、`Deleted` 刪除）、`OrderDoseUsed`、`Remark`。未給原因的代碼：1 拒絕、2 檢查或手術、3 暫停、4 不適用、5 NPO、6 外出自服、7 缺藥、8 睡覺、9 提早給藥、10 點滴續用、11 其他藥品輸注中、12 病人/照顧者表示已服藥、13 病人/照顧者表示未服藥且已提醒服用。
  - 目前用藥每一列下面是「昨」「今」兩排時段：`09✓` 已給、`18 拒絕` 未給與原因、`13?` 排定時間過了一小時還沒簽、灰色是還沒到的時段，PRN 寫實際給的時間。滑鼠停上去看實際簽的時間、劑量與備註。抗生素那幾列也接上同一份紀錄。
  - **自備藥：** 學名是「自備藥」（或品名前綴 `[自備藥]`）的標「自備」，品名拿掉前綴。`IsSelfTake` 一律是 N，不能用。
  - **時間軸新列：** 都來自生命徵象頁的同一個查詢介面（Kind@Group）：GCS（`Coma@ComaIndex`，值寫成 `E@~sub~@4@~/sub~@M@~sub~@6@~/sub~@V@~sub~@T@~/sub~@`；V 是 T／E／A 時沒有總分，嚴重度改用 E＋M）、血糖（`PatCondition@BloodSugar`，「266(STAT)」，另外併入檢驗的血糖機 PO `Sugar(One touch)`，30 分鐘內同值算同一筆；< 70 紅、> 300 橘、> 180 黃；胰島素（今天處方 ATC A10A）已給的劑量標在血糖列上）、尿量（I/O 總表名稱有「尿」的輸出，不含沖洗／灌洗；整天 < 400 mL 標紅；那天有記其他輸出、尿量 0 才寫 0）、排便（`VitalSign@StoolFrequencyYesterday`，早上記前一天幾次，畫在前一天；加上 I/O 的大便量，連續 3 天以上 0 次標「N 天未解」）。`PatCondition@Urine`（小便量）在 HIS 上還沒看到有資料的病人，格式沒確認，目前以 I/O 為準。
  - **收合：** 工具列「生命徵象」收起整個時間軸，只留一行最新數值（NEWS2、各項 V/S、給氧、GCS、血糖、尿量、排便），設定記在 `pnw.vsFold`。收合時拖曳時間軸下緣會展開。
  - **不重寫病程頁：** 使用者問過要不要乾脆重寫 progress note 頁面。沒有做：存檔還是要走 HIS 的表單（viewstate、postback），`ntuh-progress-writer` 的隱藏 iframe 與使用者其他腳本的填入按鈕都依賴原生頁面，自己接管表單也多了未暫存內容遺失的風險。改成可拖曳的分割畫面與可收合的區塊。
  - 驗證：模擬頁（假資料加給藥紀錄、自備藥、GCS、血糖、胰島素）與 `&fixture=long-stay-2` 看過展開、收合、放大、三條分隔線拖曳與窄版工具列。2026-12-16 在 ego lite 開一位 11D 病人的病程頁（沒有開著的 note）注入 console 版唯讀確認：給藥紀錄 46 筆、排定時段 19 筆，「13 缺藥」「07 提早給藥」正確顯示；排便次數、血糖、體重列正常。這位病人沒有自備藥、GCS 與尿量紀錄，這三項在真資料上只確認過原始格式（探查時看過自備藥的 `GenericName`、GCS 的 `E4M6VT`），畫面只在模擬頁看過。2026-12-16 已更新 ego lite 的 Tampermonkey（使用者在安裝頁按「更新」；ego lite 現在不讓 agent 操作擴充功能頁面），開病程頁確認跑的是新版（有「生命徵象」鈕與面板左緣分隔線）；沒有從後台編輯器讀回原始碼比對。
- v0.9.26（2026-12-15）Anti-HBc 放進 Lab 的 Serology（使用者）：順序 `HBsAg  Anti-HBs  Anti-HBc  Anti-HCV  HIV  VDRL`。原本檢驗整理的對照表沒有 Anti-HBc，整項沒出現在 Lab（也不在 Others）。改的是 `vendor/lab-summary.user.js`。2026-12-15 連同 v0.9.25 的 Liver 欄位順序同步到 ntuh-progress-writer、ntuh-admission-writer 的 `vendor/`（整份複製，兩邊建置通過，admission-writer 單元測試 7 項、progress-writer 33 項通過）與 NTUH-helper-labtable（那邊是另一版，只改這三行，v0.8.2），三邊都只在本機 commit、沒有 push。驗證：單元測試通過；病房清單注入交班 console 版，01 床 12/15 的 Serology 出現 `Anti-HBc  Neg`。2026-12-15 已更新 ego lite 的 Tampermonkey（v0.9.26），從後台編輯器讀回的原始碼與 `dist/pn-workspace.user.js` 相同。
- v0.9.25（2026-12-15）帶入 progress note 的呼吸段落（使用者：`[O2]`、`[Resp]` 也想帶入）：
  - 一鍵帶入與游標所在段落的帶入列都會更新 `[O2]`／`[Resp]`，寫法照使用者 note：`HFNC(30%,30L) SpO2: 99%`、`N/C(2L) SpO2: 96%`、`RA SpO2: 97%`；BiPAP 從醫囑帶 IPAP／EPAP。只換給氧狀態那一行，手寫的行保留；note 沒有這一段就不加。
  - 給氧判讀修正（時間軸、交班單共用）：紀錄只有數字、流量 ≥20 L 時，不再拿 N/C、面罩的醫囑當裝置（原本會寫成 `N/C 30L`），改依流量推測 HFNC。
  - Lab 的 Liver 欄位順序改成 `AST ALT ALP GGT T-Bil D-Bil Alb`（之後 TP、NH3）：改的是 `vendor/lab-summary.user.js` 的 `LIVER`。note 裡已經有的 Liver 表格補新列時照原本的表頭對齊，不會打亂；新的表用新順序。病房清單注入交班 console 版確認 01 床的表頭是 `AST  ALT  ALP  GGT  T-Bil  D-Bil  Alb`。其他專案的複本 2026-12-15 已同步（見 v0.9.26）。
  - 驗證：單元測試通過；模擬頁 15 項通過（頁面載入後立刻跑偶爾會有幾項失敗，上一版也一樣，等 3 秒連跑 3 次都過）。11-02 病程頁（沒有開著的 note）注入 console 版，用 `dryRun` 試三種假 note：空的 `[O2]` 填入、HIS 存壞的舊行換掉、`[Resp]` 裡手寫的兩行保留，按第二次不重複；沒有寫進任何欄位。病房清單 5 位用真資料算 [O2] 一行：HFNC 那位是 `HFNC(30%,30L) SpO2: 98%`，和使用者 note 一致，其他是 RA。**還沒在真的 note 上按過帶入。** 2026-12-15 已更新 ego lite 的 Tampermonkey（v0.9.24 → v0.9.25），從後台編輯器讀回的原始碼與 `dist/pn-workspace.user.js` 相同。
- v0.9.24（2026-12-15）[Pathogen] 的 Sp/C（使用者：11-02 12/03 兩套痰只出現一行 `Sp/C: Mixed flora`，GS 其實有 GPC in cluster 這類可以參考）：
  - 培養只長正常菌叢時，同一個檢體的 GS 接在培養後面；同一天兩套培養結果不同分兩行（原本併成一行，兩套都是 Mixed flora 就只剩一行）。
  - 說明欄「痰檢體品質不良建議重新送檢」→ 那一行最後寫 `, 品質差`。
  - 工作畫面帶入：同一天同標題的兩行各自對上（第二套不會蓋掉第一套）；舊 note 只寫 `Sp/C: Mixed flora` 的會換成新的一行並補上另一套。交班單：Mixed flora 後面的 GS 不算陽性、不加 ★。
  - 驗證：單元測試（帳本、交班）、模擬頁 15 項通過。11-02 病程頁注入 console 版唯讀確認 [Pathogen] 預覽與 `dryRun`（舊寫法換成兩行、重按不重複、沒有 [Pathogen] 段整段帶入），沒有按帶入、沒有寫入 note。病房清單上 5 位用新舊帳本逐行比對：只有 01、02 床的 Sp/C 改變（加 GS、品質差、兩套分開），audit 都是 0。2026-12-15 已更新 ego lite 的 Tampermonkey（顯示已安裝 v0.9.24），從後台編輯器讀回的原始碼與 `dist/pn-workspace.user.js` 相同。
- v0.9.23（2026-12-14）併成一行的檢驗留檢驗種類（使用者：atypical 有 IgM、IgG、antigen 之分，要寫出來）：短名稱只拿掉 `pneumoniae`、`urine`、`viral load`，IgM／IgG／Ag／Ab／PCR 都留，例如 `Chlamydia IgM, Mycoplasma IgM, Mycoplasma IgG: -`、`Pneumococcal Ag, Legionella Ag: -`、`Cryptococcal Ag: -, Aspergillus Ag: -`；CMV、EBV 病毒量仍寫 `CMV: 552`。單元測試、模擬頁 15 項通過；6-1 病程頁注入確認，前後 144 個欄位相同；ego lite 的 Tampermonkey 已是 v0.9.23。
- v0.9.22（2026-12-14）[Pathogen] 帶入整個住院（使用者：6-1 有很多 microbiology survey，帶入只出現 5 行 pending）：
  - **原因：** 帶入只加「上一篇 note 之後採檢或發報告的」與還沒出的，假設上一篇已經寫了較早的。6-1 的 note 從來沒有 [Pathogen] 段，較早的結果就一直帶不進來。另外工作畫面的檢驗只抓 14 天，住了七週的病人 11 月的培養本來就沒抓到。
  - **現在：** 哪些算已經寫過，改看 note 的 [Pathogen] 段寫到哪一天（和 [Lab] 看最後日期一樣）：段裡結果行（不算 pending／not collected…）最晚的日期之後都帶；沒有這一段、或段裡只有 pending 行，就整個住院的都帶。上一篇之後才發報告的、還沒出的照舊一定帶。
  - **抓取範圍：** 培養與病原檢驗抓到入院前 7 天（最少 14 天、最多 60 天，`S.labs(days, { pathoDays })`）；比 Lab 範圍早的檢體只留病原的部分，Lab 表格、pending 與對帳照舊 14 天。6-1（10/25 入院）整份載入約 13 秒。
  - **分組修正：** 同一組短名稱撞在一起（Mycoplasma IgM／IgG）寫回原名；組內與組間照固定順序（Influenza A+B、A、B、SARS-CoV-2、RSV；CMV、EBV…）。
  - 驗證：單元測試、模擬頁 15 項；2026-12-14 在 6-1 病程頁注入 console 版，對開著的 note 複本 `dryRun()`：[Pathogen] 補進 10/19–12/12 共 38 行、3 行 TB/C pending 換成 AFS Neg.，[Lab] 補的表格和只抓 14 天時相同；帳本對帳 0 筆；注入前後 144 個欄位內容相同。**沒有在 note 上真的按過帶入。**
- v0.9.21（2026-12-14）[Pathogen] 精簡（使用者看 17-01 一天十幾行，眼花）與檢驗帳本修正：
  - **同一天日期寫一次：** `<12/09>` 只寫在那天第一行，其他行縮排 8 格對齊；一天裡照 B/C、U/C、Sp/C、其他培養、單獨的染色、PCR panel、各組檢驗排。工作畫面的整批插入、「補進 [Pathogen]」／一鍵帶入、交班匣、全病房交班單都用 `PNLedger.pathoGroups()`／`pathoLines()`。交班單陽性的續行寫成 `★` 加 8 格，Sheet 拿掉 ★ 後仍對齊。
  - **染色併進培養：** 見上面「檢驗帳本」的寫法。帳本給這種行標 `open`，培養出來後 note 裡寫著染色結果的那一行會換成培養結果。
  - **同類檢驗併一行：** Influenza＋SARS-CoV-2（＋RSV）、Chlamydia／Mycoplasma／Pneumococcal／Legionella、CRPA／CRAB／CRE／CRKP／VRE／MRSA screening、CMV／EBV、Cryptococcal／Aspergillus／β-D-glucan／PJP（最後一組是照使用者 note 裡手併的那行加的）。結果都一樣寫 `Chlamydia, Mycoplasma, Pneumococcal, Legionella: -`，不一樣寫 `Influenza A+B: Positive for Influenza virus type A, SARS-CoV-2: -`；只有一項照原名。
  - **併進 note（`datedMergeInto`）：** 認得縮排的續行；新的一行插進同一天那幾行的對的位置（排到第一行前面時，原本的第一行改成續行）；舊寫法一項一行的 note 也認得是同一筆，不重複加。併成一行的檢驗：舊行只寫這組的項目、而且還有 pending 或這次多了項目才換，多出來的項目 note 同一天另一行已經寫了就不換。
  - **帳本修正（`src/lab-ledger.js`）：**
    - 培養醫囑抵檢體改取時間最早、還沒被抵掉的檢體。原本取報告頁第一個（最新的），17-01 12/10 的痰培養醫囑抵掉 12/13 的痰、12/11–12/13 的 AFS 也錯開，12/13 多出 Sp/C 與 TB/C 的 `not collected`。
    - Lab 的 `not received` 也套用「已重抽」：17-01 12/09 有一管血氧標「已採檢」一直沒送，同一天另外抽的已有結果，不再寫 `12/09  not received (AGapK, FiO2, TCO2)`。
  - **[Lab] 裡過時的狀態（`staleLab()`，「補進 [Lab]」與一鍵帶入）：** note 裡整天一行的 `12/11  pending (HbA1c, Cortisol DL, Free T4, TSH)`，帳本近 7 天已經沒有那天那個狀態，就拿掉那一行，括號裡的項目在那天與前一天（前一晚抽、隔天登記）的結果補進來；表格裡寫 pending 的格子，同一欄現在有結果就只換那一格（欄名前綴相同也算，`Cortisol` 對 `Cortisol DL`）。只看近 7 天、帳本的未發送頁有載入時才做。`PNLab.process()` 多一個 `opts.also`（`{ MMDD: [項目] }`）。
  - `src/pn-lab.js` 改了（`open`、`opts.also`、`sameColName`，都是選用的）；2026-12-14 以 v0.9.23 的版本同步到 ntuh-progress-writer（已 push）與 ntuh-admission-writer `vendor/`（2026-12-14 新建 GitHub private repo 並 push），兩邊建置通過，admission-writer 單元測試 7 項通過。
  - 驗證：單元測試（帳本、交班單 Sheet 上色）、模擬頁瀏覽器測試（同一天日期一次、Sp/C 換成 GS 結果再換成培養結果、重按不重複）。2026-12-14 在 ego lite 的 17-01 病程頁注入 console 版唯讀確認：空白 note 的 [Pathogen] 從 36 行變 18 行，12/13 的 Sp/C、TB/C `not collected` 與 12/09 `not received` 不再出現；用 `__pnw.dryRun()` 對使用者開著的 note 複本試跑「補進 [Lab]」＋[Pathogen]：拿掉 12/11 pending 與 12/09 not received、補上 Thyroid 12/10、Others 的 Cortisol 格子換成 20.600，[Pathogen] 只換 5 行（Sp/C GS→Mixed flora、`B/C �2`→`x2`、三行 TB/C pending→AFS Neg.），沒有新增重複行；注入前後 144 個欄位內容相同。同一天在病房清單注入 `dist/pn-handoff.console.js`，只對 17-01 跑交班單 F 欄，格式與 ★ 正確。**沒有在 note 上真的按過帶入，交班單沒有貼進 Sheet。**
- v0.9.20（2026-12-10）「Codex 交班」加生命徵象與給氧，字型與上色比照「交班複製」：
  - **[V/S]、[O2]：** 每位多一段，放 D 欄。生命徵象用 OuterData 那支（帶病人識別），不用單筆明細。[O2] 以最近一筆 SpO2 為準：紀錄有寫裝置就用紀錄的；只有數字時用當時有效的常規給氧醫囑補，標「裝置依醫囑」；流量 ≥20 L 標「依流量推測」；都沒有標「裝置沒記錄」。沒填給氧寫 RA 並註明紀錄沒填（v0.11.3 起還有效的 N/C、面罩、HFNC 醫囑只附註；BiPAP、CPAP、呼吸器的醫囑照醫囑寫）。
  - **給氧的判讀**（`O2DEV`、`o2Orders`、`o2Of`）從 `view.js` 搬到 `handoff-core.js`，工作畫面的給氧列和 Codex 交班共用一份。
  - **字型、上色：** API 寫入不會觸發 Sheet 的 Apps Script，所以規則寫在 Codex 專案的 `docs/sheet-format.md`（附產生每一格文字與顏色的函式，拿掉標記的結果和 `sheets/handoff-color.gs` 一致），複製內容的開頭請 Codex 照做。影像報告不上色。縮寫補在 Codex 專案的 `docs/medical-abbreviations.md`。
  - 驗證：單元測試、假資料的病房清單頁與模擬病程頁（給氧列）跑過；已更新 ego lite 的 Tampermonkey（顯示已安裝 v0.9.20）。**還沒在真的病房清單上按過，Codex 也還沒照新規則寫過 Sheet。**
- v0.9.19（2026-12-10）病房清單多一個「Codex 交班」鈕：
  - **用途：** 把 v0.9.13 之前的「交班複製」（每位最新一篇 note 複製成一段文字，貼給 Codex 照 `Documents/ChatGPT/交班單` 的規則更新 Sheet）留成獨立的鈕；[Abx]、[Lab]、[Meds] 改用本專案整理的（使用者 2026-12-10），請 Codex 逐字貼進 F／G／H 欄。[Pathogen] 與其他欄位由 Codex 從 note 整理。「交班複製」「全病房交班單」照舊。
  - **讀什麼：** note、筆記（Abx 理由用）、檢驗、藥歷、給藥紀錄、醫囑與未發送（[Lab] 的 pending 用）；影像、管路、生命徵象、飲食不讀。讀取失敗的那一段標「⚠ 讀取失敗」，請 Codex 照 note 寫。點滴營養不在 [Meds] 裡，另外列一行請 Codex 放 [Nutri]。
  - 和舊版一樣有姓名、病歷號（Codex 要對列），只貼給 Codex，不要貼到別的地方。
  - 驗證：假資料的病房清單頁跑過（含給藥紀錄讀取失敗）。2026-12-10 已更新 ego lite 的 Tampermonkey（再開一次安裝網址，顯示已安裝 v0.9.19）。**還沒在真的病房清單上按過，也沒有貼進 Codex。Citrix 遠端 Chrome 那份還是 v0.9.16。**
- v0.9.18（2026-12-10）「交班複製」先出面板、Course 改回言簡意賅：
  - **原因：** 使用者說「交班複製」點了要很久，而且 v0.9.17 的 Course（不刪內容、逐日改寫）又雜又多，比較喜歡以前 Codex 寫的短 timeline。
  - **兩段讀：** 第一段只讀 note 與筆記，讀完就打開面板，可以先複製 ChatGPT 指令；檢驗、用藥、影像等在背景讀，讀完「複製交班單」才能按。背景讀完重畫面板時，貼到一半的回覆會留著；面板關掉了再按同一個鈕會打開、不重做。筆記內容改成一次讀 3 則。兩個鈕都適用。
  - **Course 指令（`PROMPT_HEAD`）：** 一天一行速記，每位 4–12 行（住院超過兩週最多 15 行），只留轉折與決定。家屬意見、DNR、正在調的 fluid／利尿／UF 仍然要留；檢驗數值、V/S、I/O、影像細節、劑量在別欄，不寫。v0.9.17 的「不刪內容」與「漏寫日期」提醒拿掉（略過日子是故意的）。每批上限從 1 萬字改成 2.4 萬字。
  - v0.9.17 改寫過的暫存不再用（暫存改名 `pnw.handoff.course2`，舊的會刪掉），每位病人要重送一次。
  - 面板的「每位病人的來源」列出 note 讀了幾秒、其他最慢的三項，之後要再加速時看這裡。
  - 驗證：單元測試；假資料的病房清單頁跑過按鈕、背景讀取、關掉再開、貼回覆與套用。**還沒在真的 HIS 上量過時間，也還沒看過 ChatGPT 用新指令的回覆。**
- v0.9.17（2026-12-09）交班單的 Course 一律請 ChatGPT 改寫成中英混寫：
  - **原因：** course 整句英文又長（22-01 一格 31 行、4466 字），上下佔很多空間、讀起來費力。使用者母語是中文，中文讀得快，很多句子寫中文也比較短。
  - **現在：** 每位病人的 course 都放進 ChatGPT 指令（原本只送只有敘述的）。腳本整理好的條列放在「【timeline】」底下，敘述照舊附上，ChatGPT 合成一份。規則（`handoff-core.js` 的 `PROMPT_HEAD`）：
    - 中英混寫，每句、每個詞看中文或英文哪個短。藥名、抗生素、病原、病名、檢查與檢驗名稱、數值、劑量頻率、呼吸器與管路設定、常用縮寫照英文。
    - **不刪內容**（使用者：家屬意見、DNR 會影響 plan；fluid 在調的時候 I/O、BW、UF 都要留），只改寫法。
    - 「(v)」做完了直接寫事件，「()」還沒做寫「待…」，「(x)」沒做成寫「未…」。
  - **分批：** 病人內容每批約 1 萬字，面板每批一個「複製 ChatGPT 指令」鈕（ChatGPT 一次回太長會截斷或自己縮短）。回覆每批分開貼或接在一起貼都可以。
  - **漏寫提醒：** 套用時比對【timeline】的日期，回覆裡沒有的（日期範圍涵蓋的算有）在面板列出床號與日期。
  - **腳本端（不經 ChatGPT 也有）：** 同一天的事件併成一行；「--------night shift--------」這種行內分隔寫成「night shift:」。22-01 從 31 行變 26 行。
  - 改寫過的 course 依送出內容的雜湊記在這台電腦，note 沒變就不用再送；舊版只記敘述的暫存不再使用。
  - 驗證：單元測試（指令、分批、漏寫日期、同日合併）。2026-12-09 用 Sheet 上 22-01 的 course 產生指令，在使用者電腦的 ChatGPT 桌面版送出一次：26 天全部回來、沒有漏日期，`parseReply()` 讀得到；4466 字變 2966 字，以 60 半形字寬換行估計，佔的列數從 89 變 69（約少 22%）。ChatGPT 在一處加了「（原文有問號）」的自己註記，指令已加一條不准加註記。另外試過加一條「寫精簡、像速記」的規則（省連接字、多用 → 與 +）：3005 字、70 列，沒有變短，反而更貼原文逐字寫，使用者選第一版的寫法，那條規則拿掉。不刪內容的前提下，中英混寫大約省兩成高度；要再省只能把 Sheet 的 Course 欄調寬。**還沒在病房清單面板上跑過、也沒有貼進 Sheet。**
  - 2026-12-10 已更新 ego lite 的 Tampermonkey（再開一次安裝網址，顯示已安裝 v0.9.17、只能「重新安裝」）。**Citrix 遠端 Chrome 那份還是 v0.9.16**（當時沒開 Citrix）。
- v0.9.16（2026-12-09）ChatGPT 回覆貼回來讀不到：
  - **原因：** 讀回覆時代號行只認「### P01」。ChatGPT 把代號加粗成「### **P28**」時整位病人被跳過；直接選取畫面文字複製時「###」與每行的「- 」都不見，也讀不到。
  - **現在（`parseReply()`）：** 代號行接受加粗、沒有「#」、後面帶冒號；事件行接受「-」「*」「•」「1.」，或沒有符號但以日期（MM/DD、??/??）開頭的行；行內的「**」拿掉。其他說明文字照舊不收。
  - ChatGPT 指令加一條：整份 timeline 放在同一個 ```text 程式碼區塊裡、代號不加粗，用區塊的複製鈕就是原始文字。
  - 驗證：用 ChatGPT 實際回的「### **P28**」那段在本機跑 `parseReply()`，6 行都讀到；沒有在面板上按過「套用」。2026-12-09 已更新 ego lite 與 Citrix 遠端 Chrome 兩邊的 Tampermonkey（Citrix 那份是在 Tampermonkey 編輯器貼上原始碼存檔）。
- v0.9.15（2026-12-09）Abx 理由的最後一步也翻筆記的 Course：
  - 最新 note 找不到理由句時，再翻筆記裡標題有 Course／Timeline／Event／Summary 的那幾則，取最後一次提到這個藥、有理由字眼的那句。
  - 筆記常寫整段住院經過，同一個藥會出現好幾次，所以那句裡的日期（「2026/11/13」「10/14 換 …」，沒有就看行首的「1028 UTI …」）要落在這段療程裡（前後各 2 天）。沒寫日期的只給這個藥最近的那段療程。
  - 抗生素清單行藥名後面的括號，要有中文或理由字眼才當理由；HIS 帶進來的「(based on piperacillin content)」「(tenofovir alafenamide)」不算。
  - 驗證：2026-12-09 經 Citrix 在 11D 病房清單唯讀跑 30 位的 Abx 欄，168 列有 123 列帶理由，逐列看過新增與消失的理由。沒有送 ChatGPT、沒有貼進 Sheet，2026-12-09 已更新到 ego lite 的 Tampermonkey（原本裝的是 v0.9.11，v0.9.12–v0.9.14 沒有單獨裝過）：再開一次安裝網址，Tampermonkey 顯示已安裝 v0.9.15、只能「重新安裝」。**病程頁與病房清單的 Tampermonkey 版還沒實際開過。**
- v0.9.14（2026-12-09）Abx 理由先翻 assessment 的抗生素清單；入摘的醫院與醫師名字保留：
  - **原本：** Abx 理由只看 note [Abx] 的「|」（使用者自己的寫法），沒有就從最新 note 找理由句。別人照顧的病人多半寫在 assessment 的抗生素清單，抓不到。
  - **現在（`abxReason()`，兩個鈕都適用）：**
    1. 先翻最新 note、Weekly／Off-service、筆記、入摘裡的抗生素清單行：藥名（商品名或學名）＋日期＋理由，例如「Tazocin 3000mg IF Q6H 11/28-11/30 emp. for HAP」「HD Brosym 1119-1202 def. wtAB」「Ceftriaxone emp. 11/29-12/07」「11/18-12/02 Ceftriaxone emp. for CAP/UTI」「11/28-30 Tazocin(Supecef意識差)」。清單上的開始日要和 HIS 那段療程差 2 天內，同一個藥用過幾次也能各自對上。沒寫日期的清單行（「Brosym emp for HAP」）只給這個藥最近的那段療程。理由從 emp／def／for／due to 開始取到句尾，箭頭或「換」後面的理由算下一個藥的。
    2. 再來是 note [Abx] 的「|」。「|」後面只是劑量說明的（「based on piperacillin content」「tenofovir alafenamide」）不算。
    3. 都沒有就照原本的方式，從最新 note 找理由句。別段療程的清單行不拿來當理由。
    - 理由只留第一句，括號配好，最多 90 字。
  - **入摘的醫院與醫師名字不再去識別化**（使用者：要知道之前在哪裡看誰，才好調病歷）。ChatGPT 指令也加上「醫院、診所與醫師名字照原文保留」。病歷號、身分證字號、病人姓名照舊換掉；「History taken by …」那行（寫入摘的住院醫師）照舊不送。
  - 驗證：2026-12-09 經 Citrix 在 11D 病房清單注入 `dist/pn-handoff.console.js`，30 位病人唯讀跑全病房交班單的 Abx 欄，168 列抗生素有 116 列帶理由，逐床對過 survey（每位病人提到抗生素的每一行）。沒有送 ChatGPT、沒有貼進 Sheet，Tampermonkey 還是 v0.9.11。
- v0.9.13（2026-12-09）「交班複製」改用全病房交班單的整理（自己的病人）：
  - **原本：** 「交班複製」只抓每位勾選病人的最新一篇 note，貼給 Codex 照 `Documents/ChatGPT/交班單` 的規則改寫，Abx／Pathogen、Lab、Meds 都是 note 裡的文字，格式、縮寫、字型和全病房交班單不一樣。
  - **現在：** 「交班複製」和「全病房交班單」是同一套整理與面板（`ward.js` 拿掉，兩個鈕都在 `handoff.js`），只做勾選的病人。Abx／Pathogen、Lab（↑↓）、Meds（ATC 分類）、縮寫、貼進 Sheet 的格式（8pt、等寬字型、★↑↓ 上色）都和全病房一樣，不再經過 Codex。
  - **自己的病人多的部分：** Course 前面放入院前的 presentation：入摘的病史（`hpiOf()`）一律標「【入院前】」交給 ChatGPT（去識別）濃縮成 1–4 行，放在 timeline 最前面。入院兩週前的事件不略過，最多 40 筆。計畫與入摘的 P 段不截短。
  - **Abx 理由（兩個鈕都適用）：** 先用 note [Abx] 那一行「|」之後的字；沒寫的話，從 note 的計畫與 Course 找提到這個藥、有理由字眼（for、due to、escalate、→、DC…）的最後一句，連同那行開頭的日期（`abxReason()`）。「(1)… (2)…」待辦清單一項一項切開，有問號的（「DC Baktar?」）不算。
  - **去識別：** 入摘病史的「History taken by …, revised by …」那行不送；病史裡醫師英文姓名換成「Dr. X」（v0.9.14 起保留醫院與醫師名字）。
  - 驗證：2026-12-09 經 Citrix 在 11D 病房清單注入 `dist/pn-handoff.console.js`，對 5 位（4 位自己的病人加 22-01）唯讀跑 `build(d, { mine: true })` 與全病房版比對：F／G／H 欄完全相同、計畫相同；Course 都轉成等 ChatGPT（入摘病史有送）；ChatGPT 指令裡沒有病人姓名與醫師署名。**沒有實際送 ChatGPT、沒有貼進 Sheet，Tampermonkey 還是 v0.9.11。**
- v0.9.12（2026-12-09）Lab 高低標記與 [Meds] 分類標題：
  - **參考值跟著值一起排序：** 檢驗整理把報告頁（新的在上）的值照時間重排時，參考值（`STORE_META`）沒有一起搬。只有部分日期有抽的項目（ALP、GGT、ALT、PT/INR、D-dimer、NT-proBNP…）參考值留在舊位置，高低判定拿不到參考值，就退回內建範圍；內建沒有的項目整個不標。22-01 的 ALP 179/167（34-104）、GGT 113/119（9~64）、ALT 100/80（0~41）原本都沒有 ↑。`vendor/lab-summary.user.js` 的 `sortByDate()` 現在連參考值一起搬。
  - **參考值寫法：** `parseRef()` 改成取最前面出現的範圍：hsCRP「<1 (評估感染…)；…Average 0.1~0.3」原本抓到 0.1~0.3，CRP 0.39–0.70 被標高、0.09 被標低，現在以 <1 判斷。年齡條件先拿掉（「成人(< 60 years)：0.8 - 2.4」原本讀成 <60）。也認得「serum: 635-1741」、「-2-+3」、en dash（急重症自行檢驗的「0.36–0.75」）與不斷行連字號（「0.92‑1.68」）。
  - **[Meds] 分類標題** 從「=腸胃與代謝=」改成「---------腸胃與代謝---------」（使用者 2026-12-09：Sheet 上比較好看）。
  - 同步到 `ntuh-progress-writer`、`ntuh-admission-writer` 的 vendor 複本與 `NTUH-helper-labtable`（v0.8.1）。`NTUH-helper` 主線的 lab-summary 是 v0.5.0，沒有參考值判讀，不受影響。
  - 驗證：2026-12-09 經 Citrix 在 11D 病房清單唯讀跑新舊版逐格比對（30 位、1944 格、無錯誤）：244 格不同，26 位有差異。多數是原本漏標的高低補上（ALP、GGT、ALT、D-Bil、PT/INR、D-dimer、NT-proBNP、Lip、Alb、Ca、血氧與甲狀腺）；拿掉標記的是 hsCRP 0.39–0.70（<1）、22-01 K 3.41（急重症自行檢驗 3.40–4.50）、10-01 Hb 13.3（報告頁男性 13.1~17.2，舊版用內建 13.5）。血氧照報告附的急重症自行檢驗範圍判讀，SO2 98.3（94.0–98.0）這類也會標。尿沉渣 Cast「Hy(6-9)」這種值取第一個數字和參考值比。**新版還沒裝進 Tampermonkey，交班單沒有在真的 Sheet 上看過。**
- v0.9.11（2026-12-09）抗生素接上入院前的急診：
  - **急診開的抗生素算進療程：** 藥歷原本只收類別「住」的列，在急診留觀時就開始的抗生素從入院日起算（11-02 急診 12/05 開的 Tatumcef 寫成 12/07-）。現在類別「急」的列也收，但只收一路接到這次入院的那段急診：從入院日往前，急診列的停用日不早於目前起點的前一天就把起點往前移；中間回過家的更早一次急診不收，門診列照舊不收。急診和住院同一個藥照原本的規則併成一段（停不到一天），所以 Tatumcef 寫 12/05-，急診先用過的 Cefin 寫成已停的 12/03-12/05。工作畫面、[Abx] 帶入與交班單都吃 `his.js` 的 `abx()`。
  - 藥歷查詢範圍改成入院日再往前 14 天（原本 2 天），住院超過一個月的病人也查得到入院前的急診。
  - 劑量不寫「in 無」與口服藥尾巴的給藥天數（「Cravit 750 mg IF QOD in 無」→「750 mg IF QOD」、「1 cap PO TID 5天」→「1 cap PO TID」）。
  - 驗證：院內 ego lite 的 11D 病房清單用真資料跑新舊版 `abx()` 逐行比對（30 位）：27 位有差異，全部是入院前急診的抗生素接上或開始日提前；22-01 10/23 那次較早的急診、13-02 10/10 的急診都沒有收進來。Vemlidy、Veklury 這類藥歷「抗生素」分類裡的抗病毒藥在急診開的也會出現（住院開的本來就列）。2026-12-09 在 11-02 的 HIS 病程頁（沒有開著的 note）唯讀確認：Tampermonkey 版與注入的 console 版都是 Tatumcef 12/05- (D5)、Cefin 12/03–12/05 已停，時間軸與目前用藥一致，資料全部載入沒有錯誤，注入前後 196 個欄位內容相同。2026-12-09 已更新到院內 ego lite 的 Tampermonkey（原本裝的是 v0.9.9），讀回的原始碼與 `dist/pn-workspace.user.js` 相同。
- v0.9.10（2026-12-09）病程頁：
  - **[Abx] 不寫流速與稀釋液：** 藥歷處方內容的「keep 流速:100mL/時」「in NS 100 mL」在讀藥歷時（`his.js` 的 `abx()`）就去掉，工作畫面的 [Abx] 帶入、用藥清單與交班單都吃同一份（原本只有交班單有去）。
  - **[Nutrition] 帶入：** note 有 `[Nutrition]`（或 `[Diet]`、`[Nutri]`、`[營養]`、`[飲食]`）段時，一鍵帶入與游標停在該段時的帶入列「更新 [Nutrition]」會放入飲食醫令與今天的含糖點滴、PPN／TPN，寫法和交班單一樣（`handoff-core.js` 的 `nutritionLines`）。只加不刪：已經有的行不動；同一種點滴（品名相同）劑量或頻率變了就換掉那一行，「IV ≈N kcal/d」總和換成新的；其他接在段尾。手寫的舊飲食（例如 NPO）不會自動刪。沒有這一段就不新增。
  - 建置順序：`handoff-core.js` 移到 `page.js` 前面（病程頁也用）。
  - 驗證：單元測試；模擬頁（free note）測過一鍵帶入的更新／新增與按第二次不重複、帶入列。**真的 HIS 還沒看過。**
- v0.9.8（2026-12-09）交班單縮寫第三批（使用者列的加上同類的）：血管 MCA／ACA／PCA／ICA／VA／BA／PICA…（「middle cerebral artery」「middle cerebral a.」都認）、冠狀動脈 LAD／LCX／RCA；菌名 Kp、PsA、AB、ECC、BCC、MAC、CoNS，抗藥性 CRKP／CRPA／CRAB，其餘「Carbapenem-resistant」寫 CR；WT、pIF、cIF、ChTx、DAPT、DOAC、LMWH、DES、DCB、HoTN、EVT、IVT、AIS、NIHSS、mRS、H&Y、AGE、CVC、PICC、HIVD、fx、CPCR、ECMO／VA-ECMO／VV-ECMO、HFimEF、B/C、U/C、Sp/C 等。[Pathogen] 各行現在也換縮寫（檢驗帳本寫的 K. pneumoniae → Kp、P. aeruginosa → PsA），上面的 Abx 表照舊不動。只有假資料測試（`tests/handoff-core.test.js`），還沒在真的交班單上看過。
- v0.9.7（2026-12-09）Gram 染色縮寫：檢驗帳本整理 GS 與培養初報時，「Gram (+) rods 3+; Gram (+) cocci in chains 3+」寫成「GPB 3+; GPC in chains 3+」。Gram (+)/(-)、Gram positive/negative、Gram-negative 都認得；cocci → C，rods／bacilli → B，coccobacilli 寫 GN／GP coccobacilli。工作畫面的 [Pathogen] 插入與全病房交班單都會變短。Epithelial cell(s) 也寫成 Epi.（Squamous epithelial cells → Squamous Epi.）。AFS 的「Acid fast bacilli - negative」寫成 Neg.（陽性寫 AFB），交班單原本會把它標 ★ 反紅；陽性判斷現在也認得「… - negative」「… not detected」「… (-)」這類結尾是陰性的寫法，這些和陰性一樣只留近 7 天。只有帳本的合成資料測試（`tests/lab-ledger.test.js`），還沒在真的報告上看過。
  - **抗生素的劑量與頻率：** 同一個藥停不到一天就併成一段療程，原本劑量與頻率取療程裡最晚開的那筆醫囑；最後一筆剛好是追加的 STAT／ONCE 時，打了好幾天的療程會寫成 STAT、ONCE。現在有常規醫囑就取最新的常規醫囑；整段都是單次醫囑（例如每次透析開一次 ONCE）才寫最新那筆，後面加「×次數」。工作畫面同一個函式。只有在程式裡看過原因，**那位病人的藥歷沒有實際對過**。
  - **[Nutrition] 加含糖點滴與靜脈營養：** 除了膳食醫令，也列今天給藥紀錄裡的 D5W、G5W、Taita、Bfluid (PPN)、TPN（Kabiven、SMOFlipid、Olimel…）。認法是名稱開頭、學名含 Glucose／Dextrose、或 ATC B05BA／B05BB02；PRN、STAT、ONCE（低血糖打的 D50 這類）、AS ORDER（洗腎室的 Vitagen 20 mL）與口服不算，用 D5W 稀釋的藥（學名是藥本身）也不算。一行寫成「Bfluid (PPN) 1000 mL QD ≈420 kcal/d」：品名、劑量、頻率、每天熱量，不寫濃度與流速；有兩種以上時最後加一行「IV ≈N kcal/d」。這些列進 [Nutrition] 後，[Meds] 不再重複。
    - **熱量怎麼算（`handoff-core.js` 的 `fluidKcal`）：** 每天量（劑量 × QD/BID/Q8H… 換成每天次數）× 濃度。糖與胺基酸都用 4 kcal/g，與 Bfluid 仿單的 420 kcal/1000 mL（Glucose 7.5%＋Amino acid 3%）一致；脂肪乳劑 10%／20%／30% 用 1.1／2／3 kcal/mL。濃度從學名（「Amino Acid 3%, Glucose 7.5%」）、藥名（D5W、Vitagen 50%）取得；台大五號的學名沒有濃度，用 Taiwan FDA 許可證的每 mL dextrose anhydrous 100 mg（10%）。Kabiven 這類三合一袋的學名濃度是各腔室的，不算熱量。頻率不是固定次數（AS ORDER、PRN）也不算。
    - 2026-12-09 在病房清單 31 位病人的給藥紀錄上唯讀跑過：Bfluid (PPN) 1000 mL ≈420、Taita No.5 400／800 mL ≈160／320、Vitagen 50% 250 mL ≈500 kcal/d，洗腎室與 PRN 的 Vitagen 20 mL 有排除。
- v0.9.6（2026-12-09）全病房交班單第二輪修正（使用者看過 v0.9.5 的回饋）：
  - **不算抗生素：** 藥歷的「抗生素」分類裡的 Plaquenil、Salazine（sulfasalazine）、mesalazine 這類風濕免疫／IBD 用藥，在 `his.js` 讀藥歷時就排除，工作畫面與交班單的 [Abx] 都不列。
  - **抗生素商品名：** 「Minocycline (HCl) (Menocik Inj 100 mg/vial)」原本取第一個括號，寫成 HCl；現在先拿掉 HCl、sodium、sulfate 這類鹽類括號，寫 Menocik（工作畫面同一個函式）。
  - **[Code/Key person] 底下跑出 Plan：** 結構化 note 的內容後面直接接 A/P，沒有段落標題，A/P 被併進內容的最後一段。現在 A/P 前面加 `==Assessment/Plan==`；[Code/Key person] 也只取到第一個空行（最多 5 行）。
  - **Normal flora 不是陽性：** Normal mixed flora、Normal throat／skin／oral flora 這類正常菌叢不加 ★，也和陰性一樣只留近 7 天。B/C 多套全陰（`-/-`）原本沒被當陰性、一直留著，現在也只留近 7 天。
  - **縮寫：** 加 Pneumonia → PNA（HAP、CAP、PJP 這些較長的先換；Klebsiella pneumoniae 不受影響）、Type 1–4 respiratory failure → T1RF–T4RF。
  - **影像改回分類：** 分成 [CXR]、[KUB]、[X-ray]、[CT]、[MRI]、[Sono]、[Echo]、[Image] 幾段，段內照日期排；[CXR]、[KUB] 底下不重寫名稱，其他段寫 CT-Abdomen、L-spine 這種短名稱。X 光每種最近 3 次、CT 等整個住院都留的規則不變。
  - **Sheet 端上色後拿掉標記（`sheets/handoff-color.gs`）：** 上完色就把標記拿掉。Lab 的 ↑↓ 換成空白（行尾的直接刪掉），同一列後面的值不會左移、表格照樣對齊；[Pathogen] 行首的 ★ 刪掉。只動開頭是 `[Lab]` 的格子和 `[Pathogen]` 段落，Course 裡自己寫的「Cr↑」不動。標記拿掉後再按「整張工作表重新上色」不會有變化。已裝過舊版的 Sheet 要把新版整段貼上取代、按儲存。2026-12-09 在測試用的 Sheet 實測：貼上後自動上色、標記拿掉、Lab 對齊、字型保留；文字處理另有 `tests/handoff-color.test.js`。
  - **驗證：** 單元測試與藥名解析用假資料測過；還沒在真的病房清單跑過。
- v0.9.5（2026-12-09）全病房交班單比較好讀：
  - **常見醫學名詞縮寫：** 診斷、Course、Condition、住院計畫四欄，把整個詞組換成縮寫（Type 2 diabetes mellitus → T2DM、Hospital-acquired pneumonia → HAP、End-stage renal disease → ESRD、status post → s/p…，約 175 組，在 `handoff-core.js` 的 `ABBR`）。只換前後不是字母的完整詞組，原本就附縮寫的「HAP (HAP)」只留一個。Abx、Lab、Meds 是對齊的表格，不動。
  - **影像：** 全部放進一段 [Image]，照日期排（v0.9.6 改回依類別分段）。一般 X 光每種只留最近 3 次，名稱寫 CXR、KUB、L-spine、XR-Rt Knee；CT、MRI、超音波這類整個住院期間（入院前 2 天起）都留，名稱寫 CT-Abdomen、CT-Brain、MRI-Brain、Sono-Abdomen；Echo、PET 只寫 Echo、PET；血管攝影、引流這類處置照原標題。名稱規則（`imgName`）是照模擬頁與常見的報告標題寫的，**還沒在真的 HIS 報告標題上看過**。
  - **Pathogen 陽性與 Lab 高低：** Google Sheet 貼上 HTML 時，一格只會套第一段的格式到整格（2026-12-09 在測試用的 Sheet 實測：第一段紅字整格變紅，第二段紅字沒效果），經 Citrix 更是只剩純文字，所以交班單本身改用文字標記：Lab 高的值後面加「↑」、低的加「↓」（判定和工作畫面 Lab 表格同一份，項目、抽血日、值都對上才標）；陽性病原那一行開頭加「★」（陰性、pending、not received、rejected 不算；GS、AFS 只有看到菌、酵母菌、菌絲才算）。
  - **Sheet 端上色（`sheets/handoff-color.gs`）：** 交班用的 Google Sheet 裝一次這段 Apps Script（「擴充功能 → Apps Script」，整段貼上取代原本內容，按儲存）。之後貼上交班單（含經 Citrix 的純文字）會自動把 ↑ 的值改成紅色粗體、↓ 藍色粗體、★ 整行紅色粗體；也可以用選單「交班單 → 整張工作表重新上色」。2026-12-09 在測試用的 Sheet 實測過：貼上自動上色、欄寬夠時 ↑↓ 不會讓 Lab 對不齊。
  - **驗證：** 單元測試（`tests/handoff-core.test.js`）與測試用 Sheet 的貼上測試，都是假資料。**還沒在真的病房清單跑過**：縮寫在真 note 上有沒有誤換、影像名稱、Lab 標記是否都對得上值。
- v0.9.4（2026-12-08）檢驗帳本：Lab／Pathogen 的分類、時間、pending、not collected 改成對報告頁、未發送檢驗進度與醫囑三個來源（規則見上面「檢驗帳本」）。
  - **修掉的錯：** 前一晚先抽的檢驗被寫成隔天 `not collected`；已有結果的 Ammonia、Cholesterol 被寫成 pending；同一天 Mg／Ca 出現兩欄 pending；緊急檢驗組做的 Gram stain、流感快篩、梅毒與 HIV 篩檢被分到 Lab；痰 GS 與培養混成一行；還沒登記的痰被寫成 `not collected`；已重抽的退件仍寫 rejected；前一次住院的 TB 培養一直掛 pending。
  - **工作畫面的插入按鈕：** 「培養與藥敏」的「Pathogen」整批插入，和每一列培養的插入鈕，都改用帳本的寫法（和「補進 [Pathogen]」、全病房交班單相同；B/C 插入的是同一天整行）。整批插入的是近 7 天的結果與還沒出的（pending、not collected…）；有藥敏的照檢體單號接在那一行底下。
  - **抗生素療程：** 藥歷同一個藥原本只取最早的開始日和最晚的停用日，中間停過也連成一段（例如 11/01–12/02）。現在停藥後隔了一整天以上才又開就算新的一段，照時間序各寫一行（11/01–11/10、11/25–12/02）；[Abx]「更新」對 note 裡已寫的那一行時，先用最近的那段。
  - **行為改變：** 全病房交班單與工作畫面的病原，入院前的範圍從 2 天放寬到 7 天（急診待好幾天的病人，急診的 B/C、U/C 原本被切掉）。工作畫面「培養與藥敏」的未發清單也不再列入院 7 天以前還沒出的培養。
  - **驗證：** 院內 ego lite 的 11D 病房清單用真資料跑過整個病房（31 位），新舊版逐行比對；有疑問的 not collected、rejected、時間與分類都回頭對過報告頁、未發送頁與醫囑的原始資料，最後一輪對帳 31 位全部 0 筆。工作畫面在兩位病人的 HIS 病程頁（沒有開著的 note）注入 console 版唯讀確認：資料全部載入、對帳 0 筆、[Pathogen] 與交班單一致、抗生素兩段療程分開（Tazocin、Targocid），注入前後 197 個欄位內容相同。B/C 取代 note 裡原本 pending 那一行，只在模擬頁（`tests/workspace.browser.js`）測過。2026-12-08 已更新到院內 ego lite 的 Tampermonkey，讀回的原始碼與 `dist/pn-workspace.user.js` 相同。
  - `src/pn-lab.js` 已同步到 `ntuh-progress-writer`（帳本是 `opts.ledger` 選用，批次照舊）；`ntuh-admission-writer/vendor/pn-lab.js` 那邊有進行中的修改，還沒同步。
- v0.9.3（2026-12-08）全病房交班單的 course 修正：
  - **timeline 後面另寫的敘述不再接進最後一筆：** 日期行後面原本任何沒日期的行都用「; 」接上去，course 是「條列＋空行＋一大段出院摘要式敘述」的病人，最後一筆會夾進幾千字。現在只有比日期行縮排深、`>`／`→`／`-` 開頭、或緊接在下面（沒空行）150 字以內的短行算續行；空行後頂格的句子、`Medical:`／`PT:` 這種小標、長段落、`#. 診斷` 清單都不接。
  - **沒寫年份的月日：** 原本比今天晚 30 天以上才算去年，12 月寫的「12/16 化療」這類過去病史會被當成今年、排在最後。course 記的是已經發生的事，改成比今天晚兩天以上就算去年。
  - **驗證：** 續行的修正在院內 ego lite 的 11D 病房清單用真資料跑過（31 位，原本夾帶敘述的三位都正常了）；年份判斷也在同一個病房清單重跑過，原本排在最後的去年 12/16、12/28–12/29、12/31 三筆改歸「入院兩週前」略過。
- v0.9.2（2026-12-06）全病房交班單：抗藥性篩檢改放 Pathogen、Lab 的 pending 列修正、Citrix 貼上的做法：
  - **抗藥性篩檢放 [Pathogen]：** 檢驗整理把 IMP／NDM／VIM／KPC／OXA-48、CTX-M 等基因篩檢放在 Others 表裡；交班單把這幾欄從 Lab 拿掉，改在 F 欄 [Pathogen] 寫一行（例如 `<12/06> IMP/NDM/VIM/CTX-M/KPC/OXA-48-like: Neg`，結果不一樣時逐項列出）。陰性跟其他病原檢驗一樣只留近 7 天。
  - **Lab 的 pending 列：** 第一格剛好是 pending 的表格列（例如 Renal 的 `12/04  pending  pending  -  2.40`）原本被當成「整天還沒出結果」的單行說明，擠到表格外面；現在只有「日期＋pending（＋括號裡的項目）」整行才算那種說明。
  - **經 Citrix 只帶純文字：** 2026-12-06 在 Citrix 遠端的病房清單按「複製交班單」，本機剪貼簿只有文字格式（UnicodeText 等），沒有 HTML，貼到本機的 Sheet 會是預設格式。同一天在測試用的 Sheet 試過：格子原本有格式時，只貼純文字會保留格式、只換內容。所以院外用的分頁先把 A–H 欄設成 8pt、靠上、自動換行，F–H 用等寬字型（例如 Roboto Mono，Lab 才對得齊），之後每天複製這個分頁再 Ctrl+V 即可。
  - **驗證：** 兩項修改都在 Citrix 的 11D 病房清單用真資料跑過（28 位）：Lab 欄不再有基因篩檢欄位，Pathogen 多出對應的行。在院內直接開 Sheet 貼上是否帶格式還沒試。
- v0.9.1（2026-12-06）全病房交班單貼進 Google Sheet 不用再手動調格式，Lab 精簡：
  - **貼上帶格式：** 「複製交班單」同時放純文字（TSV）與 HTML。在 Google Sheet 點 A2 按一般的 Ctrl+V，會是 8pt、靠上、自動換行，Abx／Lab／Meds 用等寬字型（Roboto Mono）；要沿用工作表原本的格式就按 Ctrl+Shift+V。HTML 用 Google Sheet 自己的剪貼簿格式（`<google-sheets-html-origin>`）：2026-12-06 在測試用的 Sheet 試過，沒有這個標記時連續空白會被壓成一格、自動換行也不會套用；儲存格裡的換行要寫成真的換行字元，只寫 `<br>` 會被吃掉。欄寬不會跟著貼上，複製前一天的工作表再貼最省事。
  - **對齊：** 中日韓字（「危」「住」）在等寬字型下算兩格寬，Lab、Abx、Meds 不再因為這些字歪掉。
  - **Lab：** 不放 DC；組名寫在表頭第一欄（不再另起 `#. Hemogram` 與 `Date` 行），組與組之間不空行；每組只留最後一次抽血往前 7 天內的列（最多 3 列），最後一次抽血超過 14 天就寫 `-`；單格超過 14 個字截短。用 11D 前一次的結果估算，28 位的 Lab 欄共從 1379 行降到約 592 行。
  - **還沒驗證：** 在真的病房清單按「複製交班單」再貼進 Google Sheet、經 Citrix 複製時 HTML 格式會不會被帶過來、新的 Lab 裁切在真的資料上的結果。
- v0.9.0（2026-12-06）病房清單的「全病房交班單」：整個病房一次整理成統一格式的交班單，欄位照個人交班單（病人基本資料、診斷、Course、Condition／影像／其他檢查、住院計畫、Abx／Pathogen、Lab、Meds）。
  - **用法：** OpenWard 左下角「全病房交班單」。有勾病人只做勾的，沒勾就問過後做整個病房。做完按「複製交班單」，到 Google Sheet 點 A2 按 Ctrl+V 貼上（v0.9.1 起帶格式，見上）。
  - **各家寫法對齊：** free note、結構化 note（連 PAP）、admission note、weekly／off-service 與左上角筆記本都讀。段落標題（`[resp]`、`[O2 demand]`、`[cv]`、`[Cir]`、`[diet]`、`[culture]`…，以及 `==X==`、`<X>`、`# 問題` 等寫法）依別名表歸成同一類（`src/workspace/handoff-core.js` 的 `KIND`）。note 沒寫的 Lab、影像、抗生素、培養、飲食、管路、V/S、升壓藥直接從 HIS 抓。
  - **Course：** 筆記本或 note 裡有日期條列（Timeline／Event）而且夠新，由腳本直接整理；只有敘述的，交給 ChatGPT 轉成 `- MM/DD 事件`。面板的「複製 ChatGPT 指令」去掉姓名、病歷號、身分證字號，病人以 P01、P02… 代稱；把 ChatGPT 的整段回覆貼回面板按「套用」。轉好的結果依敘述內容的雜湊記在 localStorage（`pnw.handoff.course`），60 天內敘述沒變就不必再送。
  - **新的讀取（`his.js`，都帶病人識別、只讀）：** `notebooks()` 讀病程頁 HTML 裡的筆記本清單（`#tblNoteBookList`，帳號不符就整份丟掉）再用 `GetNoteContent` 取內容；`noteParts()` 取一篇 note 的內容、Brief summary 與 PAP；`diet()` 讀飲食醫囑（`DoctorDietMain.aspx`）；`notes(limit)` 可指定篇數。
  - 院外經 Citrix 測試用 `dist/pn-handoff.console.js`（只有資料層＋交班單，會先收掉上次注入的按鈕）。
  - 驗證：2026-12-06 經 Citrix 在 11D 整個病房（28 位）跑過 console 版，沒有讀取錯誤；Course 9 位由腳本整理、18 位待 ChatGPT、2 位當天入院還沒有 note。用假的回覆測過「套用」。**還沒驗證：** 貼進 Google Sheet 的結果、真的 ChatGPT 回覆、Tampermonkey 版在病房清單上執行。
- v0.8.2（2026-12-03）[Image] pending 以 PACS 影像清單為準（使用者：實際做了什麼，PACS 會知道）：
  - **新來源：** `ElectronicMedicalReportViewer/PACSImageShowList.aspx?PersonID=…`（病房清單每列的「Pacs」）。表格欄位是病歷號、單號、檢查日（YYYYMMDD）、檢查名稱、儀器；報告還沒發的檢查也在上面。GET、只讀，取近 30 天（`S.pacsList`、`M.pacsList`）。回來的清單沒有這位病人的病歷號就整份丟掉。
  - **規則：**
    - PACS 上 10 天內做了、OuterData 影像報告還沒有的，照 PACS 的檢查日與檢查名稱寫 pending。
    - 醫囑在 PACS 上找得到同部位同種的檢查（起日前一天到之後 7 天），就不再另列；CT With Contrast 與 With/Without Contrast 算同一種。
    - PACS 上還沒有的醫囑（還沒做）照醫囑寫 pending。
    - PACS 清單沒載入或失敗時，退回 v0.8.1 只看醫囑的規則。
  - 2026-12-03 在 HIS 看過一位病人的 PACS 清單：11/30 之後只有 12/01 的 CT With/Without Contrast-Chest。醫囑那邊有兩筆起日 11/30 的 CT，改用 PACS 之後只會寫 `<12/01> CT With/Without Contrast-Chest: pending`。單元測試用同樣的情境，實際頁面的抓取與解析還沒在 HIS 跑過。
- v0.8.1（2026-12-03）修 v0.8.0 在 HIS 上看到的三個問題：
  - **[Abx]：** 一行寫成「Brosym 2000 mg IV Q12H 11/23- (D11)」，已停的寫「… 11/23-12/01」。帶入列的「更新 [Abx]」與一鍵帶入會更新已經寫的那一行（認藥名或學名開頭），手寫的「| Emp. for PnA」保留；還在用、或上一篇之後才停但沒寫的補在段尾。
  - **病原檢驗：** TB PCR、Chlamydiae Antigen、Mycoplasma、Legionella／肺炎鏈球菌尿液抗原、Aspergillus、Cryptococcal Ag、CMV／EBV／HIV／HBV 病毒量、PJP、C. difficile、IGRA 等歸 [Pathogen]（清單來自 ntuh-orders 個人套餐裡放在培養／其他 Pathogen 段的檢驗）。醫囑還沒出結果寫 `<MM/DD> TB PCR (sputum): pending`，不再列成 Lab 的 Others pending；結果在 Lab 表格（例如 Others 的 TB PCR 欄）時搬到 [Pathogen]，開單前一天到之後 7 天內有結果就不算 pending。HBsAg、Anti-HCV 留在 Serology。第三欄「其他未發檢驗」裡已經列在「病原檢驗」的項目不再重複。
  - **[Image] pending：** 影像醫囑被停用、取消也算撤掉（以前只認刪除）。同一天起日、同部位同種檢查改開（CT With Contrast → With/Without Contrast）只留最後開的那筆。日期取起日、開立日與之後「修改」改到的日子中最晚的（7 天內）。醫囑列多存了開立日與時間（`orderDay`、`at`）。
  - **還沒在 HIS 確認：** 那位病人的兩筆 CT 醫囑實際是什麼狀態（停用？修改？開立日？）沒有讀到原始資料；上面的規則是依畫面推的。更新後請在同一位病人看 [Image] 是否只剩 `<12/01> CT With/Without Contrast-Chest: pending`。
  - `src/pn-lab.js` 已同步到 ntuh-progress-writer。
- v0.8.0（2026-12-03）內科結構化 note 打字省時間：
  - **欄位展開（工具列「展開」，預設開）：** PAP 的診斷、Assessment、Plan 依內容自動拉高，不用在小格子裡捲；只放大、不縮得比 HIS 原本小。空的 Brief Summary of yesterday 收成一行，點進去或有內容時回到原本高度。關掉就回到 HIS 原本的高度，設定記在 `pnw.fit`。
  - **V/S：** HIS 開新 note 時 Objective 會自己帶「T/P/R、BP、Pain: 0 分」，以前「帶入」看到 Pain 那行就不動。現在 V/S 舊數值換成新的，Pain 那一行保留在後面。
  - **Lab 照日期插入：** 「補進 [Lab]」與「帶入」把新的抽血日插在表格裡對的位置（11/29、12/01 之間補 11/30），同一天已有一列就不再加。跨年時月份比現在大超過 6 個月當作去年。
  - **帶入列：** 游標停在 `[Abx]`、`[Lab]`、`[Pathogen]`、`[Image]`、`[Meds]`、`[I/O]`、`[Tube]` 段（或 Objective、Assessment of Catheterization 欄）時，工具列下面出現那一段可以帶入的資料，按一下插到游標處。
  - **[Event] → 筆記 Timeline：** HIS 的筆記本（左上角「筆記」，例如「Timeline; Course」）在同一個編輯區打開。腳本認內容裡有 `==Timeline==` 那一行的文字框；游標點進去，帶入列出現「接上 [Event]」，把 note 裡 `[Event]` 段的每一筆（`- MM/DD …` 開頭，連同底下的細節行）接在 `==Timeline==` 最後一行下面。已經有的那一筆只補缺的細節行，全部都有就不動。`[Event]` 取自這一頁剛看過的 note；換頁後沒有就讀最新一篇 note（含 PAP）。**不會存檔**，要自己按筆記的儲存。
  - **交班匣（工具列「交班」）：** 每位病人的病程頁按「加入這位病人」，收進最新一篇 note（結構化 note 連 PAP；admission note 轉成文字）與工作畫面的 V/S、I/O、Abx、培養、管路、影像、用藥、Lab。最後按「複製全部 N 位」，照床號排好複製成一段文字，到 Codex 貼一次。交班匣存在這台電腦瀏覽器的 localStorage（`pnw.tray`，分頁共用），20 小時後自動丟掉，也可以按「清空」。
  - **病房清單的「交班複製」：** 同一支 userscript 現在也在 `OpenWard.aspx` 啟動，左下角（PN 批次鈕上面）多一個「交班複製」鈕。勾好病人後按一下，一次兩位讀每位最新一篇 note，照床號排好複製。抓完時瀏覽器若不讓寫剪貼簿，按鈕會變成「抓好了，按這裡複製」。
  - 讀 note 全文用的查詢（`Notes.asmx/GetNoteContent`、`GetNoteTableContent`、`PAP.asmx/Get…PAP`）和 ntuh-progress-writer 的 PN 批次相同，都帶病人識別、只讀。
  - 驗證：模擬頁（`&kind=progress&case=v08`）測過欄位展開、V/S 保留 Pain、Lab 補中間日期的排序與不重複、帶入列（[Abx]、[Lab]）、[Event] 接上筆記（使用者給的例子逐字一致、按兩次不重複）、交班匣。**真的 HIS 還沒看過**：欄位展開後的版面、筆記本的文字框是否在同一頁、PAP 查詢的內容與病房清單的「交班複製」都要在 HIS 上再確認。
- v0.7.3（2026-11-30）「Screening for Vancomycin-resistant…」這類抗藥性菌篩檢醫囑歸 [Pathogen]，不再被當成 `#. Drug` 的 Vancomycin pending。
- v0.7.2（2026-11-29）開 note 時不再自動收起左邊的 note 清單；要收起時按工具列的「清單」。
- 安裝與更新：專案根目錄起靜態伺服器後，在裝有 Tampermonkey 的瀏覽器開 `http://localhost:8770/dist/pn-workspace.user.js`，Tampermonkey 會跳出安裝／更新頁。
- `prototype/index.html` 是最初的版面原型（純假資料）。

## 建置

```
node build.js
node --check dist/pn-workspace.console.js
node --test tests/pn-lab.test.js tests/lab-ledger.test.js
node tests/handoff-core.test.js
```

產生四個檔案：

- `dist/pn-workspace.user.js`：Tampermonkey userscript。
- `dist/pn-workspace.console.js`：同一份程式包成 IIFE，開發時直接注入頁面（重複注入時新版會先收掉舊的那份）。
- `dist/pn-workspace.core.js`：只有資料層，除錯用。
- `dist/pn-handoff.console.js`：資料層＋全病房交班單與交班複製，在病房清單頁注入（會先收掉舊版的兩個鈕）。

`tests/workspace.browser.js` 在載入完成的模擬病程頁執行，檢查整批 Pathogen、分類、舊 Spu/C pending 更新與重複補入。只接受 localhost 的模擬頁，不能在 HIS 執行。若瀏覽器有已安裝的舊版 userscript，先注入當次建置的 console 版，再重播模擬頁的假資料填入程式，避免測到舊版。

## 原始碼

- `src/workspace/his.js`：資料層，所有對 HIS 的請求都在這裡，全部是讀取。`ledger()` 把報告頁、未發送頁、醫囑交給檢驗帳本。
- `src/lab-ledger.js`：檢驗帳本，純函式，不碰網路與 DOM。
- `src/workspace/view.js`、`view.css`：顯示層，放在 shadow DOM 裡，不碰網路也不碰病歷表單。
- `src/workspace/page.js`：嵌進病程頁、決定插入到哪個欄位、「補進 [Lab]」。
- `src/workspace/handoff-core.js`：全病房交班單的純函式（段落分類、日期條列、Lab 裁切、ChatGPT 指令與回覆解析、TSV），不碰網路。
- `src/workspace/handoff.js`：病房清單的「全病房交班單」「交班複製」「Codex 交班」按鈕與面板（v0.9.13 起交班複製也在這裡，`ward.js` 已拿掉）。
- `sheets/handoff-color.gs`：交班用 Google Sheet 的 Apps Script，依 ↑↓★ 標記上色。
- `prototype/`：最初的版面原型與模擬病程頁，都是假資料。

與其他專案共用的檔案是**複本**，改的時候兩邊都要改：

| 檔案 | 來源 | 用途 |
| --- | --- | --- |
| `src/pn-lab.js` | `ntuh-progress-writer/src/pn-lab.js`（另一份在 `ntuh-admission-writer/vendor/pn-lab.js`） | Lab 的後處理：只留 note 最後日期之後的新結果、合併 Renal & e-、標 pending。`process()` 回傳整份文字（`text`，批次用）和分開的 `lab`、`pathogen`、`image`（這裡用） |
| `vendor/lab-summary.user.js` | NTUH-helper 的「檢驗整理」 | 把檢驗報告頁整理成表格；build 時去掉進入點、加上 `structured()` |

userscript 的 `@namespace` 仍是 `local.ntuh-progress-note`：改掉的話 Tampermonkey 會把它當成另一支腳本，已安裝的人會變成裝兩份。

## 病人資料

- 專案裡不放任何真實病人資料；`prototype/` 的內容全是捏造的。
- 在 HIS 上測試時，截圖、診斷輸出等含病人資料的檔案只放在工作階段的暫存目錄，不進這個資料夾，也不進 Git。
- 例外是院外測試用的去識別化 fixture（見「院外用真實資料的形狀」那一段）：放在專案外的 `Desktop/Claude/tmp/pn-fixtures/`，同樣不進這個資料夾與 Git。
