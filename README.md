# Orca Flow

**简体中文** · [English](README.en.md) · [English user guide](docs/guide.en.md)

**让 Codex 开发，让独立会话审查。发现问题就回到原会话修改，最后由你验收。**

Orca Flow 是 Orca 桌面端的社区插件。把反复使用的开发、测试和审查步骤保存为可视化流程模板，下次只需选择工作树、填入需求。遇到授权请求、返工达到上限或需要人工验收时，流程会停下来等你处理。

[安装](#安装) · [体验示例](#体验示例) · [分享流程](#分享流程) · [使用手册](docs/guide.md) · [开发与测试](docs/guide.md#开发与测试)

**0.5.0 开发版（尚未发布）** 新增[交付报告与待处理中心](docs/guide.md#交付报告与待处理中心)。启动前核对环境，验收时区分开发回复、审查结论和实际测试记录，按需复制 Markdown。

![模拟体验中，独立审查发现空列表问题，开发返工一次后进入人工验收](docs/demo.png)

## 安装

需要 **Orca 桌面端 1.4.318 或更高版本**，在设置中启用插件。体验示例无需配置 Codex。运行真实开发或审查任务还需要 Git、Orca 管理的本地 Git 工作树和可用的 Codex Chat。

已有旧版时，先结束运行中的任务，避免同时启用多个实例。以下命令安装 GitHub [最新正式版](https://github.com/RyanMinhua/OrcaFlow/releases/latest)，无需安装 npm 依赖。要试用 0.5.0 开发版，请将命令中的 `RyanMinhua/OrcaFlow` 换成 `RyanMinhua/OrcaFlow@dev`。

**Windows PowerShell**（标准安装路径）

```powershell
& "$env:LOCALAPPDATA\Programs\orca\resources\bin\orca.exe" plugin install RyanMinhua/OrcaFlow --json
```

**macOS** 使用 `orca plugin install RyanMinhua/OrcaFlow --json`。**Linux** 使用 `orca-ide plugin install RyanMinhua/OrcaFlow --json`。

也可以在[发布页](https://github.com/RyanMinhua/OrcaFlow/releases/latest)下载 `OrcaFlow-版本号.zip` 和对应的 `.sha256` 校验文件。解压后进入含有 `orca-plugin.json` 和 `bundle/` 的目录，把上面命令中的 `RyanMinhua/OrcaFlow` 换成 `.` 即可从本地安装。

出现 `approval_required` 时，核对来源、目录和权限，再按 Orca 返回的本次 `--approve` 命令确认。插件使用 `trusted-worker`，以当前用户权限运行，可读取工作区、保存插件数据、发送桌面通知，并调用本机 Git 和 Orca CLI。

安装完成后，在 Orca 右侧栏打开 **Orca Flow**。想使用完整画布，可在标签栏点 **＋ → Orca Flow**。

## 体验示例

打开 **流程模板 → 体验示例**。跟着画布上方的提示推进任务，观察一次自动返工。

1. 点 **提交初版 → 查看审查结果**。独立审查发现进度计算遗漏了空列表，标记 P1 并退回开发。
2. 点 **提交返工 → 完成复审**。在交付报告中查看两轮审查。点第一轮回看 P1，再点 **交付报告** 返回。开发回复称已补测，报告会提醒你本次没有独立测试节点记录。
3. 可以点 **导出** 预览 Markdown，再点 `src/progress.ts` 查看示例里的返工差异。选择 **退回修改**，或点 **同意继续** 完成验收。点选历史节点并切换轮次，可以回看不同版本。

示例使用预设回复和差异，所有步骤在内存中运行。它不会请求模型、执行命令、修改项目或写入任务历史。

## 第一次真实运行

选择 **开发与人工验收 → 执行**，确认目录、分支和已有修改，输入一项可验证的小需求，例如「当任务列表为空时，进度显示 0%。补充空列表和正常进度两个测试」。点 **开始执行** 后会使用真实 Codex 会话。在 **任务执行 → 待处理** 中查看等待原因。需要 Codex 授权或追问时，到对应的 Orca Chat 处理。

内置 **快速开发** 会在审查通过后直接结束。**独立代码审查** 用于检查当前修改。**TAPD 工单处理** 会在实施前先让你确认方案，外部派单接入方式见[使用手册](docs/guide.md#从-tapd-或其他工具发派)。

> 开发会话可以修改文件。审查的只读要求通过提示词传达，实际权限取决于本机配置。请先核对命令和项目脚本。停止任务不会回滚文件。

## 分享流程

- **导出**　在可执行模板卡片上点 **导出流程**，核对提示词、命令和子流程，点 **保存文件**。若当前窗口不提供保存对话框，可展开 **查看完整 JSON**，复制内容并以 UTF-8 编码保存为 `.orcaflow` 文件。
- **导入**　点 **导入流程** 选择文件或粘贴 JSON，也可在 Orca 中直接打开 `.orcaflow` 文件。先核对命令、Skill 和提示词。点击 **确认导入** 后才会添加模板并打开编辑器。取消不会保存，打开文件不会运行任务。
- **范围**　文件包含主流程和它引用的全部子流程。同一子流程只打包一次。每次导入都会生成独立副本，重建内部引用，同名自动改名。编辑副本不会改写源文件。文件不含任务历史、会话、工作树绑定、触发器或授权。自行填写的路径、密钥和其他文本会随配置原样导出，请先检查。
- **格式**　`.orcaflow` 是 UTF-8 JSON，`format` 为 `orca-flow`，`version` 为 `1`，`flows` 首项是主流程。文件上限 1 MiB，展开后最多 60 个节点。目标模板库还受 Orca 单项存储容量限制。文件不完整、有循环引用或容量不足时不会写入部分模板。

### 可导入的示例

| 模板 | 适合的任务 |
| --- | --- |
| [缺陷复现与修复](examples/bug-fix.orcaflow) | 核对复现证据、修复问题，再人工验收 |
| [功能开发与并行审查](examples/feature-development.orcaflow) | 让两个审查会话分别核对功能与测试覆盖 |
| [提交前检查](examples/code-review.orcaflow) | 检查未提交改动与兼容性风险 |
| [测试驱动开发](examples/test-driven-development.orcaflow) | 通过子流程执行 `npm test`，需要先核对项目脚本 |
| [Unity 开发与验收](examples/unity-development.orcaflow) | 区分静态检查、编辑器测试和设备验证 |

这些文件导入后是可真正执行的模板。若只想了解工作方式，请用 **体验示例**。

## 本地构建

以下命令适用于完整源码仓库。开发环境需要 Node.js 22.14+、npm 和 Orca。使用 `npm ci` 安装依赖，`npm run check` 检查代码和插件，`npm run test:ui` 运行隔离界面测试。开发构建会更新 `dist/`，若已经开发加载该目录，请先结束任务。

运行 `npm run package` 更新仓库中的 `bundle/`，并在 `release/` 生成安装 ZIP 和 SHA-256 校验文件。这个命令只进行本地构建和验证。详见[开发与测试](docs/guide.md#开发与测试)。

## 许可证

项目使用 [MIT 许可证](LICENSE)。安装包中使用的第三方组件及许可见 [THIRD_PARTY_NOTICES.txt](bundle/THIRD_PARTY_NOTICES.txt)。
