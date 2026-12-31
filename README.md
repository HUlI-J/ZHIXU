# 知序（ZHIXU）

<p align="center">
  <img src="docs/images/zhixu.png" alt="知序" width="96">
</p>

<p align="center">
  <strong>把 AI 对话变成可执行的个人工作流。</strong><br>
  在一个本机工作台里连接项目、任务、文档、报告与工具。
</p>

<p align="center">
  <a href="https://github.com/HUlI-J/ZHIXU/releases/latest"><img src="https://img.shields.io/github/v/release/HUlI-J/ZHIXU?style=flat-square&label=release" alt="最新版本"></a>
  <a href="https://github.com/HUlI-J/ZHIXU/stargazers"><img src="https://img.shields.io/github/stars/HUlI-J/ZHIXU?style=flat-square" alt="GitHub Stars"></a>
  <img src="https://img.shields.io/badge/platform-Windows-2f855a?style=flat-square" alt="Windows">
  <img src="https://img.shields.io/badge/desktop-Electron-47848f?style=flat-square" alt="Electron">
  <img src="https://img.shields.io/badge/data-local--first-526ea3?style=flat-square" alt="本机优先">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT 许可证"></a>
</p>

<p align="center">
  <a href="https://github.com/HUlI-J/ZHIXU/releases/latest"><strong>下载最新版</strong></a>
  · <a href="docs/26-知序操作手册.md">操作手册</a>
  · <a href="docs/27-异地访问说明.md">异地访问</a>
  · <a href="docs/17-插件安装与管理.md">插件指南</a>
  · <a href="https://github.com/HUlI-J/ZHIXU/issues">反馈问题</a>
</p>

<p align="center">
  <img src="docs/images/readme-chat.png" alt="知序对话：AI 生成待确认的更新卡片，先确认、再写入" width="100%">
  <br><sub>对话可以读取有限的项目上下文，先生成可核对的更新卡片，确认后才写回任务和项目；执行后也能撤销。</sub>
</p>

知序是面向个人工作的 Windows 桌面工作台。它把自然语言对话放在工作流入口，把模型能理解的上下文限制在当前项目、任务和附件范围内；模型只生成可核对的草稿，写入任务、风险、项目或报告前需要经过确认。

## 适合什么工作

知序适合需要同时处理沟通、项目推进和资料整理的人：

- 从邮件、会议、聊天或手动记录中捕获事项，再确认归属和截止日期。
- 围绕项目查看任务、里程碑、风险、等待事项和进展备注。
- 上传 Word、Excel、PDF、PowerPoint 或文本资料，提取内容后整理成可修改的任务草稿。
- 用日报、周报、月报和项目状态报告回顾已经发生的工作。
- 在同一个工作区访问本机文件、网页、PowerShell 终端和受控插件。

## 功能一览

### 对话与模型

- 接入 OpenAI 兼容接口、DeepSeek 或自定义供应商，使用当前选定模型真实问答。
- 对话可使用有限的项目、任务和附件上下文；未提供的数据不会被当成事实补全。
- 任务、风险和新项目先生成待确认草稿，确认后才写入本机工作数据。
- 长对话会整理本机交接摘要，同时保留完整原文，可继续查看更早消息。
- 输入长消息时输入框会向上扩展。模型回复期间可用蓝色圆形按钮停止生成。鼠标移到消息上可复制内容，自己发出的消息也可编辑后重新发送。
- 在对话中描述接手的新项目，确认名称后即可创建。原消息中的卡片会标记已创建，阅读位置保持不动。
- 明确陈述的工作进展可以同步到实际任务和项目，并保留原话、来源和时间。
- AI 动作有操作日志：对话确认、自动同步、快速捕获和收件箱确认的执行记录保留最近 200 条 / 90 天，可撤销或重做任意一条；内容已被后续修改时先弹窗确认。插件与连接器的外部副作用不在撤销范围内。
- 内置免费 AI（体验版）：没有配置 API Key 时可用小额体验额度完成对话、解析、润色和文档分析；额度有限，可在“设置 → 模型”通过引导获取自己的免费 API Key 长期使用。

<p align="center">
  <img src="docs/images/readme-inbox.png" alt="知序收件箱：捕获事项后确认归属项目、截止时间和预计用时" width="100%">
  <br><sub>收件箱把捕获的事项整理成待确认安排：归属、截止时间和预计用时都可核对，确认后才进入今日安排。</sub>
</p>

### 项目与任务

- 「今天」汇总待办、逾期、等待跟进和今日会议，并把已安排工时与可用时间放在一起看，排不下时一眼可见。
- 左侧主导航和底部工作台保持可见，项目列表独立滚动，项目较多时也能快速切换。
- 项目台账、独立颜色、干系人、里程碑、风险和进展记录。
- 项目列表左侧圆点表示项目配色，右侧小点表示健康状态：绿色正常、黄色需关注、红色风险；悬停可查看文字说明。
- 任务捕获、改期、截止日期、优先级、预计工时、计时、状态和备注。
- 逾期、等待、收件箱和回收站支持归档、恢复与清理。
- 删除项目时保留关联任务并解除项目关系；失效项目不会回退显示成另一个项目。

<p align="center">
  <img src="docs/images/readme-today.png" alt="知序今天：今日安排工时、逾期提醒、待办与等待跟进" width="100%">
  <br><sub>「今天」把安排工时、逾期、待办和等待跟进放在同一页，先看容量再决定接不接新事。</sub>
</p>

### 文档与报告

- 批量上传 DOC、DOCX、XLSX、PDF、PPTX、TXT、Markdown、CSV，单文件上限 50 MB。
- 先保存原文件，再提取正文；解析失败时保留原文件和失败原因。
- 分析结果可以归档到已有项目、拆解为任务，或保留为待确认的新项目草稿。
- 支持日报、周报、月报、项目状态、风险分析和需求清单，并可导出 Markdown、Word、Excel、PDF。
- 报告模板和正文在桌面宽度下顶部对齐。窄窗口下，模板分两列，宽表格可在表格区域内横向滚动。
- 回顾按统计周期展示安排任务、已完成、完成比例和专注时间，数字采用统一、清晰的等高样式。

<p align="center">
  <img src="docs/images/readme-review.png" alt="知序回顾：统计卡片、任务趋势与项目状态" width="100%">
</p>

### 工作区与扩展

- 本机文件夹、文本和图片预览，系统打开文件，原生网页视图和 PowerShell 终端。
- 插件来源支持 npm、公开 GitHub 仓库和本地目录，可连接 MCP 服务。
- 连接器支持飞书、钉钉、企业微信、IMAP 和 ICS；导入前保留来源和身份信息。

### 数据与访问

- 工作数据使用本机 SQLite 存储，附件单独保存。
- 完整备份与恢复：「连接与数据 → 字段与备份」可导出单个 `.zhixubak` 备份包（数据库、全部附件与校验清单），恢复时先校验再替换，恢复前自动留底、失败可回滚；备份不含与本机绑定的密钥，换电脑恢复后需重新填写。
- 模型 Key、连接器凭据和插件环境变量使用 Windows 安全存储加密。
- 可选 HTTPS 网页访问：浏览器登录主机上的同一份工作数据，不提供独立云端账号或云同步。
- 点击“开启网页访问”，连接成功后即可按顺序查看 HTTPS 地址和本次访问密码。
- 应用可以匿名检查并后台下载公开 GitHub Release；安装更新仍需要用户确认。

<p align="center">
  <img src="docs/images/readme-backup.png" alt="知序连接与数据：字段与备份，导出完整备份与从完整备份恢复" width="100%">
  <br><sub>完整备份包含数据库与全部附件；恢复在应用内完成，不用手动搬文件夹。</sub>
</p>

## 快速开始

1. 从 [GitHub Releases](https://github.com/HUlI-J/ZHIXU/releases/latest) 下载 Windows 安装包，安装后打开桌面“知序”。
2. 在“设置 → 模型与供应商”中配置一个 OpenAI 兼容接口、DeepSeek、内置免费 AI（体验版）或本地规则模式。
3. 新建一个项目，或先在对话中输入需要处理的事项。
4. 上传文档时选择已有项目，或保留为待确认草稿；确认后再写入任务。
5. 在“今天”“项目”“报告”之间切换，检查待办、风险和下一节点。

安装包不需要另外安装 Node.js 或 Python。工作数据默认保存在当前 Windows 用户的 `%APPDATA%\Zhixu\`；升级时若检测到旧版 `%APPDATA%\Xiaoyu\`，会先复制到新目录，旧目录仍保留作为备份。也可以在设置中选择其他本机文件夹。

已有自定义数据位置和安装位置继续沿用，数据库文件名为 `workbench.sqlite`。源码说明对应当前分支，下载的安装包功能以其正式 Release 说明为准。

## 隐私边界

- 默认不使用知序自有云端后端；项目、任务、聊天记录、附件和配置留在本机。
- 只有在发起模型请求时，当前问题、选定的上下文和必要附件内容才会发送到你配置的供应商。
- 网页访问复用主机数据，使用密码和有期限的会话；主机 Key 不会下发到浏览器。
- 仓库不包含用户数据库、附件、日志秘密、API Key 或安装包。
- 备份请用应用内的「导出完整备份」（数据库+附件+校验清单），恢复也在应用内完成；手动复制数据文件夹时请先正常退出应用，单独复制 SQLite 不包含附件。

## 已知边界

当前版本尚未包含：

- 模型自动联网搜索和自动执行工作区工具。
- 扫描件 OCR、旧版二进制 XLS/PPT 的完整解析。
- 云端账号、云同步、离线合并和固定公网地址托管。
- 任意宿主插件的完全兼容。

网页访问是对本机工作台的浏览器入口，不是独立的远程 SaaS 服务。终端、插件和任意本机目录能力仍在桌面端使用。

## 文档

- [知序操作手册](docs/26-知序操作手册.md)：首次配置、项目与任务、文档分析、报告、插件和备份。
- [UI 字体与布局检查](docs/45-UI字体与布局检查.md)记录本轮排版修复及复测方法。
- [异地访问说明](docs/27-异地访问说明.md)：开启 HTTPS 网页入口、跨设备使用和故障排查。
- [插件安装与管理](docs/17-插件安装与管理.md)：插件来源、兼容性、MCP 连接和安全边界。
- [连接器配置与测试](docs/06-连接器配置与测试说明.md)：飞书、钉钉、企业微信、IMAP、ICS 的字段与权限。
- [开源项目与可复用方案调研](docs/04-开源项目与可复用方案调研.md)：产品定位和技术选型参考。
- [发布说明](https://github.com/HUlI-J/ZHIXU/releases)：版本变化和安装包。

## 开发

需要 Node.js 24。

```powershell
npm install
npm run dev          # Electron 桌面开发模式
npm run dev:web      # 浏览器预览
npm run build        # 类型检查与生产构建
npm test             # TypeScript 单元与集成测试
npm run test:desktop # 隔离数据的桌面回归
npm run test:chat    # 对话、模型和确认流程烟测
npm run dist         # 生成 Windows 安装包
```

目录结构：

```text
src/main/       Electron 主进程、数据库、模型与系统能力
src/renderer/   React 渲染入口
src/shared/     主进程与界面共享的数据契约
prototype/      工作台页面、交互和样式
tests/          单元测试与桌面/浏览器回归
docs/           使用手册、设计文档和版本说明
```

修改 `prototype/` 后，`npm run build` 会先同步工作台资源，再生成 Electron 产物。不要直接编辑 `out/`、`desktop-public/` 或 `release/`。

## 反馈与贡献

代码与文档变更通过分支提交 PR，审核合入 `main` 后再创建正式 Release。发布步骤见[发布与自动更新运维手册](docs/42-发布与自动更新运维手册.md)。

请通过 [GitHub Issues](https://github.com/HUlI-J/ZHIXU/issues) 反馈问题，尽量附上：

- Windows 版本、知序版本和复现步骤。
- 预期结果与实际结果。
- 已脱敏的错误信息或截图。

请不要提交数据库、附件、API Key、网页访问密码、GitHub 凭据或包含个人项目内容的日志。涉及安全问题时，请先通过仓库维护者可见的渠道联系，不要公开发布凭据或可复现的敏感数据。

## 许可证

本项目以 [MIT 许可证](LICENSE) 开源。安全问题请按 [SECURITY.md](SECURITY.md) 私密报告，不要公开开 Issue。

---

知序的定位是一个本机优先的个人工作台：让模型帮助你理解和整理工作，同时让每一次写入都能回到真实的项目、任务和原始记录。
