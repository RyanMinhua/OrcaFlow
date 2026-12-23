# Orca Flow

[简体中文](README.md) · **English** · [User guide](docs/guide.en.md)

**Give Codex a task, have a separate session review the work, and decide whether to accept it.** When a reviewer requests changes, Orca Flow sends the findings back to the original development session.

Orca Flow is a community plugin for the Orca desktop app. Build reusable workflows for development, testing, review and approval on a visual canvas. A task can wait for your input when it needs permission, reaches its revision limit or is ready for acceptance.

[Install](#install) · [Try the demo](#try-the-demo) · [Sharing workflows](#sharing-workflows) · [Development and testing](docs/guide.en.md#development-and-testing)

**0.5.0 development build (unreleased)** — [Delivery reports and pending tasks](docs/guide.en.md#delivery-reports-and-pending-tasks) bring review decisions and recorded test results together. Check the environment before starting a run and preview a Markdown report before sharing it.

![The demo shows a task ready for acceptance after an independent review caught an empty-list bug and Codex revised the fix.](docs/demo.png)

## Install

Enable plugins in **Orca desktop 1.4.318 or later**. The demo works without Codex. Real development and review tasks require Git, a local Git worktree managed by Orca and a working Codex Chat configuration. The plugin interface is in Simplified Chinese. This guide includes the labels you will see.

Finish any running tasks before upgrading and keep only one instance enabled. The commands below install the [latest tagged release](https://github.com/RyanMinhua/OrcaFlow/releases/latest). To try the 0.5.0 development build, replace `RyanMinhua/OrcaFlow` with `RyanMinhua/OrcaFlow@dev`. Both include the runtime files.

**Windows PowerShell** with the default Orca installation

```powershell
& "$env:LOCALAPPDATA\Programs\orca\resources\bin\orca.exe" plugin install RyanMinhua/OrcaFlow --json
```

**macOS** uses `orca plugin install RyanMinhua/OrcaFlow --json`. **Linux** uses `orca-ide plugin install RyanMinhua/OrcaFlow --json`.

For a local install, download the plugin ZIP and matching SHA-256 checksum from [Releases](https://github.com/RyanMinhua/OrcaFlow/releases/latest). Extract it, enter the directory containing `orca-plugin.json` and `bundle/`, and replace `RyanMinhua/OrcaFlow` in the command with `.`.

If Orca returns `approval_required`, check the source, location and permissions before using the exact `--approve` command it provides. This plugin runs a `trusted-worker` with your user account's access. It reads workspace information, stores its own data, shows desktop notifications and invokes local Git and the Orca CLI.

Open **Orca Flow** in Orca's right sidebar. For a full canvas, select **＋ → Orca Flow** in the tab bar.

## Try the demo

Select **Workflow templates (流程模板) → Try the demo (体验示例)** and follow the prompts above the canvas.

1. Select **提交初版** and **查看审查结果**. The reviewer finds a P1 issue in the progress calculation for an empty list and requests a revision.
2. Select **提交返工** and **完成复审**. Open the first review in the delivery report to see the original finding, then select **交付报告** to return. The developer reports testing the fix. The report also tells you that no separate test node ran.
3. Preview the Markdown report with **导出**. Select `src/progress.ts` to inspect the demo revision. Send it back with **退回修改** or accept with **同意继续**.

The demo uses scripted replies and sample changes. It runs in memory without calling a model, executing commands, modifying your project or saving task history.

## Run a real task

Select **Development with approval (开发与人工验收) → Run (执行)**. Check the worktree, branch and existing changes. Enter a small, verifiable task such as “Show 0% when the list is empty. Add tests for an empty list and a normal progress value.” Select **Start (开始执行)** to launch real Codex sessions.

Check **Tasks (任务执行) → Needs attention (待处理)** for outstanding decisions. Handle permission requests and questions in the corresponding Orca Chat. **快速开发** finishes after a successful review. **独立代码审查** reviews existing changes. The **TAPD 工单处理** workflow asks you to approve a plan before implementation. See [external dispatch](docs/guide.en.md#dispatching-tasks-from-tapd-and-other-tools).

> Development sessions can modify files. Read-only review is a prompt instruction. Actual access depends on your local configuration. Check commands and project scripts before allowing execution. Stopping a run leaves changes in place.

## Sharing workflows

- **Export** an executable template with **导出流程**. Review prompts, commands and subflows, then select **保存文件**. If your window has no save dialog, copy the full JSON and save it as a UTF-8 `.orcaflow` file.
- **Import** using **导入流程** to select a file or paste JSON. You can also open a `.orcaflow` file in Orca. Review commands, skills and prompts, then select **确认导入**. Opening a file never runs the workflow. Cancelling leaves the library unchanged.
- **Contents** include the root workflow and a single copy of each referenced subflow. Each import creates independent templates, remaps references and resolves name conflicts. Task history, sessions, worktree bindings, triggers and permissions stay local. Paths and secrets typed into configuration fields travel with the template.
- **Format** is UTF-8 JSON with `format` set to `orca-flow`, `version` set to `1` and the root workflow first in `flows`. Files are limited to 1 MiB and expanded workflows to 60 nodes. The template library also has a storage limit. Invalid or circular references and storage failures prevent a partial import.

### Examples

| Template | Use it for |
| --- | --- |
| [Bug fix](examples/bug-fix.orcaflow) | Verify reproduction, fix the issue and ask for approval |
| [Feature development](examples/feature-development.orcaflow) | Run separate parallel reviews of implementation and test coverage |
| [Pre-commit review](examples/code-review.orcaflow) | Check uncommitted changes and compatibility |
| [Test-driven development](examples/test-driven-development.orcaflow) | Run `npm test` in a subflow after checking the project's scripts |
| [Unity development](examples/unity-development.orcaflow) | Separate static analysis, editor tests and device acceptance |

These templates can run real tasks. Use the demo for a guided tour.

## Local development

Use Node.js 22.14+, npm and Orca. Install dependencies with `npm ci`, run checks with `npm run check` and run isolated UI tests with `npm run test:ui`. Development builds update `dist/`. Finish active tasks first if Orca is watching that directory.

Run `npm run package` to rebuild `bundle/` and generate a ZIP and SHA-256 checksum in `release/`. This only builds and validates locally. See [development and testing](docs/guide.en.md#development-and-testing).

## License

[MIT](LICENSE). See [third-party notices](bundle/THIRD_PARTY_NOTICES.txt) for the bundled dependencies.
