# 官方叠号 vs Ovynia 白标 功能遗漏核对（2027-01-02）

基线：开源 v0.10.1（dd4f3b5）→ Ovynia HEAD b6964ef（v0.10.17 打包中），136 文件变更，绝大部分品牌替换；功能增删见下。官方版 = 开源仓 + 私有 Pro 扩展（diehao-pro，构建注入 server URL/Pro 验签公钥/中转/social-bridge），界面实测（用户 Mac 官方版）+ 代码预留接口推断，未拆包抄代码。

## 已有（开源核心，原样保留）
- 多账号隔离登录（Muse/Hark/Cue/小豆/ChatGPT/Gemini/自定义站点/API/CLI）、额度同步、Cookie 导入
- 多 AI 群聊 4 模式（并行/评审/A2A/指挥官）、@切号、媒体解析、大文件/PDF/Word 提取
- 一键群发、代理池 sing-box 按账号分 IP、订阅/测速/TUN 绕过
- 端到端加密同步（扫码/CF 中转/自建 Docker·CF/WebDAV/.maam 备份）
- 本地 MCP 服务（127.0.0.1 Bearer）+ 控电脑桌面工具/急停
- 通讯录/笔记本、浏览器伴侣扩展、微信 iLink/QQ 机器人、暗色/Liquid Glass、翻译
- 社交侧栏 split 拆分（左 AI/右社交）——开源已有，非多屏工作台

## 已有（Ovynia 自研/替换，官方没有或已换成我们的）
- 统一账号：顶栏 Ovynia 网站账号登录（密码/验证码）、积分显示（v0.10.13/14）
- 内嵌智能画布 board.ovynia.com 原生子 WebView 免登（v0.10.15/16，稳定性修复 v0.10.17 打包中）；生成走网站 API 扣积分
- 自有广告系统：5 广告位指向 ovynia.com/api/desktop/ads + 曝光/点击统计，服务器 JSON 配置（v0.10.8）
- 自研节点画布代码（文本/AI写作/AI出图/选图确认/AI视频/导出、DAG 连线、4 模板、localStorage 持久化）——入口已被内嵌画布替换，代码保留未启用
- 社交指纹容器预览（种子档案 UA/时区/语言/屏幕/核数、代理、换种子、iframe 预览）

## 部分（有壳/有入口，能力不完整）
| 功能 | 官方 | Ovynia 现状 | 缺口 |
|---|---|---|---|
| 创作工作台/无限画布 Pro | 节点 DAG、SQLite 持久化断点恢复、我的应用/最近项目/素材库/任务中心、多参考图生视频、30s+、单聊群聊驱动画布 | 自研节点画布（localStorage）+ 内嵌网站画布二选一现状 | 无 SQLite/断点恢复、无素材库/任务中心/我的应用、无群聊驱动、节点生成接口 /api/desktop/generate 网站侧未实现（真生成报错）、无客户账号额度通道 |
| 能力池 | 文案/生图/视频/视觉审阅分组、优先级/并发负载路由、未绑池自动选在线账号 | 无 | 全缺（Pro 私有）；这是用户要的「客户绑定账号跑画布」核心 |
| 指纹容器 | 内核级指纹 Chromium + CDP 驱动、Cookie 与主软件互通、社交平台隔离、群聊 Agent 模式 | 档案+iframe 预览，kernelPath 预留 | 无内核、无 CDP、无 Cookie 互通、无真实隔离（Pro 私有，extensions.rs 预留 eval/navigate_fingerprint_cdp 等接口为空实现） |
| 插件 | AI 平台插件市场/安装/导入、插件原生协议、Gemini 实验适配 | plugin_bridge.ts 只有接口定义，local/plugins/bridge.ts 不存在，顶栏插件按钮不显示 | 插件运行时全缺（pro-plugins feature + 私有 bridge） |
| 福利/公告/抽奖 | 福利页、抽奖报名/领奖、公告中心、赞助商轮播 | 广告位已换自有；公告/抽奖后端指向自有 ads 接口但返回空/关闭 | 无抽奖/领奖/公告内容运营（可做可不做，非核心） |
| 更新 | 官方 GitHub Release + 应用内更新 | 更新源指 ovynia.com 无实际更新源；GitHub 无 Release（Publish 依赖 android 附件失败） | 客户只能下 Actions artifact 直链 |
| 平台 | Mac/Win/Android/iOS 四端 | 仅 Mac/Win/Linux 桌面打包，Android/iOS 已禁用 | 移动端全缺（签名/商店问题） |
| 图标/签名 | 全套图标+自签 | O 标 PNG，icns/ico 未全、未签名公证 | 客户安装有拦截提示 |

## 缺失（Pro 私有，开源仓只有预留接口/空实现）
1. **能力池调度**（见上）——画布用客户账号额度的前提
2. **多屏工作台 2/4 分屏**：每格任意账号/群聊/社交账号同屏。Ovynia 顶栏无此入口（开源只有左右 split 社交拆分，不是多屏）
3. **Pro 会员授权**：验签公钥注入、会员状态/到期（官方免费靠广告，Pro 为标签；我们可用网站积分/授权码替代，未做）
4. **群自动化/中转模板**：is_group_automation_available 等预留接口空实现；部分群自动化、中转（relay）模板在 Pro
5. **social-bridge sidecar**：社交协议桥接（Go 构建，tauri-pro.mjs 引用私有仓），社交账号协议接入不完整
6. **远程控电脑 Pro 部分**：remote_control_sync 校验、inbound remote tool call 预留接口
7. **Studio MCP 工具**：execute_studio_mcp_tool 空实现，MCP 驱动画布工作流缺失
8. **插件运行时**（见上）：rquickjs 沙箱、插件账号 KV/额度/协议发送全在 Pro
9. **指纹群聊 Agent**：can_use_fingerprint_group_turn 等空实现
10. **Sync Server Docker**：改名后二进制路径不一致一直构建失败（非 Pro，是我们改名引入）

## 结论
- 开源核心功能面与官方一致，无遗漏；差距全部集中在 Pro 私有层：能力池、多屏、指纹内核、插件、群自动化/中转、会员授权。
- Ovynia 已用自研补了广告、统一账号、内嵌画布（官方没有网站积分通道，这是我们的优势）。
- 用户目标「画布二选一：网站 API / 客户绑定账号」缺的正是能力池 + 节点画布接账号通道 + 网站 generate 接口，三件套齐了才闭环。
- 优先级建议：①网站 /api/desktop/generate 落地（节点画布先能跑积分通道）②能力池最小版（按类型分组选在线账号）③节点画布入口与内嵌画布并存切换 ④多屏 2/4 ⑤指纹内核 ⑥插件。
