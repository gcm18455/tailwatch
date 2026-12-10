# Long Tail 黑客松 — 计划（TailWatch）

## 比赛（已核实）
- Long Tail，CoinGecko API × Superteam，提交在 Superteam Earn：https://superteam.fun/earn/hackathon/long-tail
- **提交截止 2026-12-15 23:59 UTC**（北京时间 12-16 07:59），结果 12-22。
- 奖金 USDC 共 $31,250，5 赛道 × 每赛道 5 名；每赛道第 1 名 $3,000、第 2 名 $2,000、第 3 名 $1,250，第 4、5 名只有 API 计划无现金。
- **API key 单独截止**：免费 Analyst 计划须 **12-12 23:59 UTC 前**填表领取：https://tally.so/r/4arjxO（要填 Earn 个人资料）。
- 赛道：**AI Agents**。README 必须含 setup 步骤、env.example、“How CoinGecko API is used”、“How Solana is used”、2–4 张截图；数据须注明来自 CoinGecko；自己算的分数/结论要在 UI 里声明是自己的、不是 CoinGecko 的字段。

## 做什么：TailWatch — Solana 长尾风险扫描 agent
一个自主 agent，不是看板：
1. **感知**：定时扫描 Solana 新池（`/onchain/networks/solana/new_pools`）与热门池（`trending_pools`），再用 Analyst 端点筛（`/onchain/pools/megafilter`，checks=good_gt_score）。
2. **研究**：对每个候选拉 token info（mint/freeze authority、GT Score、持有人数）、top holders（持仓集中度）、top traders（聪明钱动向）、top pools（流动性深度）、OHLCV（波动）。
3. **决策**：算风险分（0–100）+  verdict：Watch / Avoid / Deep-dive，每条 verdict 附理由和每个数字的来源。
4. **记录**：决策日志（decision log），每条记录可追溯到具体接口和数值；钱包模式：贴一个 Solana 钱包地址，agent 监控其持仓异动（价格、PnL、持仓变化）。

与官方 `market-agent` 参考实现的区别（不许换皮参赛）：market-agent 是“按钱包持仓做新闻简报”；TailWatch 是“主动扫描整个 Solana 长尾、算分、给 verdict、留决策日志”，钱包监控只是第二模式。Agent 的 sense→research→decide→log 闭环是核心。

## 为什么能进前 3
- 正对 AI Agents 赛道定义：research、monitor、decide、act，全部基于实时 CoinGecko 数据。
- 用了 Analyst 专属端点（megafilter、top_holders、top_traders、insights/news），不是免费档能做的。
- 赛道评审口径是“数字准不准、风险看不看得见”——风险分 + verdict + 可追溯决策日志正中靶心。
- 全程真实数据，不写死、不编数。

## 技术
- Node + TypeScript 后端（Express），代理 CoinGecko pro API，key 只放服务端 `.env`（`COINGECKO_API_KEY`），绝不进前端代码；前端纯静态页（无构建步骤，好部署、好录屏）。
- 开发期先用公开 API（api.coingecko.com，无 key、低限速）搭结构，Analyst key 一到切 pro 端点（base URL + key 全走 env）。
- 数据目录：`~/workspace/hackathon/long-tail/`；公开 GitHub 仓库另建（提交要求）。

## 时间表
- 12-10（今天）：注册 Earn + 填表领 key（浏览器任务，今天办）；脚手架 + CoinGecko 客户端跑通。
- 12-11：核心 agent（扫描→评分→verdict→决策日志）+ 前端。
- 12-12：钱包监控模式、README、截图；key 截止日，确认 key 在手。
- 12-13：3 分钟演示视频（真实运行录屏）、端到端测试。
- 12-14：缓冲、修 bug、提交材料备齐。
- 12-15：报主聊天确认后提交（不许自行提交）。

## 风险
- API key 表格要 Earn 个人资料：注册若强制 X 登录或钱包连接，停下报主聊天，不许硬闯。
- **2026-12-10 15:44 主聊天定夺：不要 key、只用公开端点参赛（浏览器不许新建账号是硬规则；让用户自注册违反死规矩）。提交也要 Earn 账号，12-15 前由主聊天再定，现在不承诺能提交。先把作品和演示视频做出来。**

## 核查（2026-12-10 16:17，旁聊亲核）
- 服务在跑（node dist/server.js，3000 端口），`/` 出真实页面，`/api/decisions` 回 `ok:true` + 真实决策数据；4 张截图全部目视过，真实渲染、数据真实；demo 视频 ffprobe 核实 108 秒、1280×720、H.264、970KB；git 两提交 f18292c、c90e5ca，树干净，.env 未进仓。
- **一处口径对不上**：dashboard 截图是 3 Avoid / 33 Deep-dive / 24 Watch，PROGRESS.md 写 boot 扫描是 30 Watch / 23 Deep-dive / 7 Avoid，同一批 60 池两处数字不同，须建造方解释（不影响“跑通了”的结论，但报数时以截图为准，别两处混用）。
- 演示视频是实拍图拼成的走查，不是实时录屏；要 3 分钟实时录屏版须浏览器对着运行中的 app 录。
- 还差：GitHub 公开仓 + push（须主聊天确认账号/仓库归属）、Analyst key（拿不到）、提交（须 Earn 账号，12-15 前再定）。
- 公开 API 限速低：开发期加缓存 + 节流，演示走 pro key。
- 5 天紧：先保最小可用版本（扫描+评分+verdict+日志），再加钱包模式。
- 演示视频、GitHub 公开仓、截图都是提交硬性要求，12-13 前必须齐。
