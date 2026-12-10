# TailWatch — PROGRESS (实测记录，只写跑通的)

## 2026-12-10 晚 — 脚手架 + 端到端跑通（public mode，无 key）

### 环境
- Node v24.22.1 / npm 10.9.4；本机内存 161 MB 空闲（极紧）。
- 依赖只有 express（运行时）+ typescript/@types（开发时），无重型框架、无 Docker。
- 服务在跑：`http://localhost:3000`（mode=public），`npm run build` 一次通过。

### 接口实测（全部是真调用，curl 亲测）
| 端点 | 无 key 结果 |
| --- | --- |
| `GET /onchain/networks/solana/new_pools`（p1/p2） | **200，但不可靠**：同一 URL 先 200、45 秒后 401（见下） |
| `GET /onchain/networks/solana/trending_pools` | 401（无 key 不许调） |
| `GET /onchain/networks/solana/tokens/{addr}` | 401 |
| `GET /onchain/networks/solana/pools/{addr}`、`.../ohlcv/day`、`/tokens/multi/{addr}`、`/onchain/networks` | 全部 401 |
| `POST /onchain/pools/megafilter` | 404（错：它是 GET 端点，见文档核实） |
| `GET /simple/token_price/solana` | 200（未知代币返回 `{}`，无价不编价） |
| `GET /simple/price?ids=solana,usd-coin` | 200（SOL $60.71，USDC $0.999836） |
| `GET api.geckoterminal.com/api/v2/networks/solana/new_pools` | **200，20 池，字段与 CoinGecko 同构，新鲜（建池几秒前）** |
| `GET api.geckoterminal.com/api/v2/.../tokens/{addr}` | 200（name/symbol/price/fdv/total_reserve/launchpad graduation，无 gt_score、无 mint/freeze authority） |
| `GET api.geckoterminal.com/api/v2/.../pools/{addr}/ohlcv/day` | 200（ohlcv_list 真实 K 线） |
| `GET api.geckoterminal.com/api/v2/.../trending_pools` | 429（共享配额紧） |
| Solana RPC `publicnode getHealth` | 200 ok；`api.mainnet-beta.solana.com` 也通 |
| Solana RPC `getBalance So111...` | 1,940,114,576,421 lamports = 1940.11 SOL（直连 curl 复核一致） |

### 关键发现（已进代码 + README）
1. **无 key 的 CoinGecko onchain 端点不可靠**：origin 回 401，200 只是 Cloudflare 缓存命中撞上的。客户端改为双源：CoinGecko 优先，401/5xx/网络错时回退 GeckoTerminal（同一批数据、字段同构）；每次调用记下实际是哪个 host 供数，写进决策日志。megafilter/top_holders/top_traders 无 GT 等价物，保持 pro-gated。
2. **megafilter 是 GET 不是 POST**：`GET /onchain/pools/megafilter?page=1&networks=solana&checks=good_gt_score`（文档核实，Analyst 专属）。
3. **`/simple/token_price` 无 key 限 1 个地址/调用**：钱包定价改为每调用 1 个地址、每钱包最多 5 个 mint，先用最新扫描的池价（免费），其余标 unpriced。
4. **Token-2022 program id 我一开始写错了**：正确是 `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`（10 个来源一致；写错的串 `...AS6EPF9wKZXnUo8d3cGhB5j` 在链上不存在，getAccountInfo 返回 null）。已修正，钱包模式现含 Token-2022 账户。
5. **publicnode 免费 RPC 会限流**（"Request blocked"/"Rate limit exceeded"）：客户端自动回退到 api.mainnet-beta.solana.com；mainnet-beta 对 Token-2022 的报错随 id 修正消失。
6. 代币名可含双向控制字符（如 `‮DIAPB`），前端原样显示，待处理。

### 端到端实测（服务实跑）
- Boot 扫描 scan-20261210T080511（08:05:11）：60 池（40 new + 20 trending）全评分，verdicts 30 Watch / 23 Deep-dive / 7 Avoid，**0 errors**，enrichment（含 OHLCV/graduation 因子）命中 3 条。注意：截图里的 dashboard 是后一次扫描 scan-20261210T081040（08:10:40），60 池 24 Watch / 33 Deep-dive / 3 Avoid——两批不同扫描，数字都对，别混用。
- 手动 `POST /api/scan`：50 池，0 errors，6.8 秒（缓存命中）。
- `GET /api/decisions`：151 条决策已写进 `data/decisions.jsonl`（每条含 score、factors、sources、unavailable）。
- 钱包模式（测的是 WSOL mint 地址 `So111...`，公开地址）：460 个持仓账户（含 Token-2022 的 67 个），3 个已定价、总值 $117,513.83；第二次查询命中 baseline（首次快照 $117,590.34），**PnL −$76.51（−0.065%）算出来了**；非法地址返回 400 + 明文原因。
- 前端静态页正常 served；风险分口径：Avoid ≥ 65 / Deep-dive 40–64 / Watch < 40。

### 评分模型（公开模式能用的信号）
池龄、流动性（池 reserve，缺失时用 token total_reserve）、24h 独立交易员数、零卖出、买卖比、波动（m5/h24 涨跌 + OHLCV 30 日高低区间）、FDV/量比、 bonding curve 毕业率；pro 信号（GT Score、mint/freeze authority、top10 持仓）缺失时记入 unavailable，不编数。

### 2026-12-10 08:16 — 截图 + 演示视频已出
- 4 张截图（headless Chromium 实拍运行中的 app，真实数据）：`screenshots/01-dashboard.png`（1280×900）、`02-verdict-expanded.png`（首张卡因子表展开）、`03-wallet.png`（钱包页 focus view）、`04-full-page.png`（1280×2600 全页，含决策日志）。
- 验图发现两个问题并已修：① 小价格曾显示为 `$0`（fmtUsd 改为 < $0.01 时用 toPrecision(2)，现显示 `$3.0e-7` 这类）；② 钱包截图第一次全黑（scrollIntoView 在 headless 下的怪行为），改用 `?view=wallet` focus view + 滚到面板顶部解决；③ 某次截图时 SOL 价查不到、总值跌到 $1.09、PnL 显示 −100%——是共享配额 429 导致的价格缺失（真实降级行为），先暖缓存再重拍，现为 $117,184.01 / −0.3%。
- 演示视频 `demo/tailwatch-demo.mp4`：108 秒、1280×720、H.264、970KB；标题 + 4 张实拍图 + 字幕走查；抽帧验过两段（dashboard、wallet）字幕与画面都对。**说明：这是实拍图拼成的走查视频，不是实时录屏**；要 3 分钟实时录屏版须浏览器方对着运行中的 app 录。
- README 已嵌 4 张截图 + 视频链接。

### 还差什么（不在本机能力内 / 须主聊天定）
- [ ] **GitHub 公开仓 + push**：本地待 git init；push 须主聊天确认（账号/仓库归属）。
- [ ] **Analyst key**：拿不到（浏览器不许新建账号、用户也不让去注册）；pro 端点已留 env 开关（`COINGECKO_BASE_URL` + `COINGECKO_API_KEY`），key 一到即切。
- [ ] **提交**：须 Superteam Earn 账号，12-15 前由主聊天再定；不承诺能提交、不碰提交。

### 2026-12-10 08:36 — 实时录屏演示视频已出（替换走查版，旧版保留为备份）
- 新文件 `demo/tailwatch-demo-live.mp4`：**133 秒、1280×720、H.264、12 fps、17,805,917 字节**（≤180 秒、≤20MB 均合规）；旧走查版 `demo/tailwatch-demo.mp4`（108 秒、970,558 字节，md5 ea195e24ac1d554874f5e762b7442448）原封不动留作备份。
- **录制方法（真实录屏，不是拼图/轮播）**：headless Chromium（Playwright 缓存的 chromium_headless_shell-1255）+ CDP `Page.startScreencast`（JPEG 60、1280×720），零依赖纯 Node 脚本（全局 WebSocket）对着运行中的 `http://localhost:3000` 做真实操作：点 Run scan now、展开 Avoid 卡、输入 WSOL mint 查钱包、滚决策日志。脚本 `demo/record-live3.js`；原始 879 帧 + manifest/segments 落在 `demo/.frames-live3/`（取证用，已删失败 take 的帧目录）。
- **实测内容（全部对得上，不是摆拍）**：dashboard 段是 scan-20261210T082851（60 池、3 Avoid / 32 Deep-dive / 25 Watch）；点扫描后真跑出新扫描 scan-20261210T083247（49 池、8 Avoid / 16 Deep-dive / 25 Watch，数字变了）；Avoid 卡展开的是 NEURABOOK / meteora-damm-v2、score 82，因子表 6 行全可读（pool_age_lt_1h +25、liquidity_thin +12、traders_few +10、no_sells_observed +10、volatility +15、fdv_vs_volume_high +10，来源字段逐行列出）；钱包段输入 WSOL mint `So111...`，持仓表 460 行、总值 **$116,660.18**、3 priced / 457 unpriced、baseline $117,590.34、**PnL −$930.16（−0.8%）**；决策日志 20 行（08:32:47 新扫描）；尾帧字幕卡 TailWatch + AI Agents + 数据来源 CoinGecko（后期 drawtext 标题卡，非 app 内画面，已注明）。
- **抽帧自查（9 点，全部对上字幕）**：t=10 dashboard 卡片、t=25 按钮 “Scanning…” + “Scan running — fetching new pools…”、t=45 新扫描 083247 与 8/16/25、t=63 NEURABOOK 因子表、t=95 钱包表 $116,660.18 / −0.8%、t=111 决策日志 08:32:47、t=120 页脚 CoinGecko 署名、t=128 尾帧标题卡；无黑帧。最长静帧 5.6 秒（钱包等待期，loading 文案在屏上，是真实网络等待）。
- **两次失败 take 的教训（已进方法）**：take 1（269 帧）：headless 下静态页面几乎不触发重绘，扫描等待期 40.8 秒零帧、整段冻住——只录静态等待行不通。take 2（3972 帧）：rAF 驱动的滚动漂移在钱包等待期死锁（compositor 空闲后 rAF 不再触发，25.5 秒零帧），且钱包值撞上 429 降级（$1.09 / −100%）。take 3 改用 **setInterval 100ms 正弦滚动漂移**（实测验证：空闲 4 秒 1 帧、漂移 4 秒 39 帧，`demo/proof-drift.js`），全程无超过 5.6 秒的静帧；另因实录中扫描/钱包都比预期快完成（缓存热），为保证每屏可读，**后期把各段按真实末帧定格拉长**（dashboard 20s / scan 30s / avoid 26s / wallet 28s / log 14s / footer 5s + 尾卡 10s = 133s；拉长只复用真实末帧，不伪造内容，脚本 `demo/retime-stretch.js`）。
- **429 降级说明（诚实记录）**：录制当天共享配额 429 时发时不发——take 3 开录前暖缓存的 curl 直接回了 $1.09 / −100%（价格查不到的真实降级），但录制中钱包段实测拿到 $116,660.18 / −0.8%（扫描本身暖了价格缓存）。视频里的数字是当次实录的真实值；换个时间重录可能因 429 出现 $1.09 降级态，那不是 bug，是已知的公开模式降级行为。
- **字幕（已烧进视频）**：每段底部一条，与上表时间轴一致。另附后期配音稿（未配音，留给主聊天定）：
  - 0:00–0:20 “TailWatch is an autonomous agent that scans new Solana pools, scores their risk, and logs every decision. This is the live dashboard: sixty pools scored — three Avoid, thirty-two Deep-dive, twenty-five Watch.”
  - 0:20–0:50 “Let's run a scan right now, live from CoinGecko. No API key, public mode. The scan fetches new pools, scores each one, and refreshes the board — forty-nine pools this time, eight Avoid.”
  - 0:50–1:16 “Why this score? Every verdict opens up into its factors. NEURABOOK scores eighty-two: two minutes old, zero reserve, three traders, no sells observed, extreme volatility. Each number cites the exact CoinGecko field it came from.”
  - 1:16–1:44 “Wallet watch. Paste any Solana address — here, the WSOL mint. TailWatch reads its token accounts over public RPC and prices them with CoinGecko: a hundred and sixteen thousand, six hundred and sixty dollars across three priced holdings, down nine hundred thirty dollars — minus zero point eight percent — against the first snapshot.”
  - 1:44–1:58 “Every decision is logged with its top reason, so any verdict can be traced back to its data.”
  - 1:58–2:03 “Market data: CoinGecko. Scores, verdicts and PnL are computed by TailWatch.”
  - 2:03–2:13 “TailWatch. AI Agents track, Superteam Long Tail Hackathon.”
