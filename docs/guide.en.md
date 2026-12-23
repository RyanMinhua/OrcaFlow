# Orca Flow user guide

[简体中文](guide.md) · [Delivery reports](#delivery-reports-and-pending-tasks) · [Installation and demo](../README.en.md) · [Sharing workflows](../README.en.md#sharing-workflows) · [Workflow editor](#building-a-workflow) · [Triggers](#triggers-and-statistics) · [Recovery](#recovery-and-notifications) · [Safety](#execution-limits-and-safety) · [Development](#development-and-testing)

The plugin interface is in Chinese. This guide includes the labels you will see in Orca. Run the commands in this guide from the repository root. You can use all built-in workflows and run real tasks without the optional TAPD companion.

## Running a task

1. Open **Orca Flow** in Orca's right sidebar, or select **＋ → Orca Flow** in the workspace tab bar for a larger canvas. Both views share the same templates and tasks. The tab opens an untitled `.orcaflow` document. You can leave it unsaved.
2. Choose **New task (新建任务)** or select **Run (执行)** on a template. Pick an existing local Git worktree. Check its path, branch and uncommitted changes, select a workflow and describe what you need.
3. If the workflow includes commands or tests, review every command that might run and the directory it will run in. Grant permission, then select **Start (开始执行)**. The canvas shows the current node, the path taken, the number of revisions and elapsed time. Select a node and a round to see its inputs, outputs, changes, sessions and settings. The execution log is at the bottom.
4. When the workflow asks for a decision, you can approve, send the task back for changes if the workflow allows it, or stop. Downstream nodes receive your feedback. Handle Codex permission requests and follow-up questions in the corresponding Orca Chat.
5. Open **Tasks (任务执行)** to filter by status or search by requirement, workflow, node or workspace. Tasks can run concurrently in different directories. Each run has its own record, so editing or deleting a template leaves existing runs intact. Deleting a finished run leaves the working directory and original sessions in place.

| Built-in template | What happens |
| --- | --- |
| Quick development (快速开发) | Codex implements the change. An independent reviewer checks it and can send it back to the original development session. The run ends when the review passes. |
| Development with sign-off (开发与人工验收) | Adds a decision after independent review. You can accept the result or send it back with feedback. |
| Independent code review (独立代码审查) | Reviews current uncommitted changes without starting a development session. Blocking issues require your decision. |
| TAPD work item (TAPD 工单处理) | Starts with read-only analysis. Once you approve the plan, the same session implements and tests the change. A primary reviewer and a regression reviewer work in parallel before final sign-off. The plan, review and sign-off stages can each send work back. |

## Delivery reports and pending tasks

### Before you start

Select a worktree and expand **Preflight (启动前检查)**. The Orca CLI checks the local worktree. Git checks its root directory, branch, HEAD and outstanding changes. Refresh the worktree list if the path or branch has changed. For workflows with explicit model or skill settings, Flow checks the local catalog, including reasoning effort, parallel reviewers and nested workflows. It identifies the source of a reused session. Refreshing also refreshes the catalog. A project skill may work even if it is absent from that list. Catalog warnings are advisory. Preflight never sends a model request or verifies account access or quota.

### Find tasks that need you

Open **Tasks (任务执行) → Needs attention (待处理)**. Tasks are grouped by permission request, follow-up question, review escalation, human decision, final acceptance, error or pause. Select a task to go to the relevant step. A permission request or question opens **Sessions (会话)**, where you can copy the session ID. Check each reviewer's receipt for parallel reviews. Answer questions and grant permissions in the matching Orca Chat. Flow continues tracking the same request.

Open **Notification preferences (通知偏好)** to choose from eight event types. Select **Only when I need to act (仅需介入时)** to mute completion alerts. The desktop notification switch works independently of these choices and the status bar count. Flow groups updates that arrive close together and drops requests resolved before delivery.

### Make a decision and share a report

- **Delivery report (交付报告)** opens when a task needs a decision, finishes or stops. Check what the current step asks you to approve. An intermediate plan approval lets the workflow proceed to the next step.
- **Codex response (Codex 自述)** shows an excerpt from the latest successful development step. Select it for the full reply. Review rounds show findings, requested revisions and manual decisions separately. Tests and commands show recorded process exits. A zero exit code alone cannot prove test coverage. Look for warnings about missing test steps, changes after a test, truncated output or shortened records. A resumed run counts only newly executed steps.
- Select a review round, command or decision to revisit that step. Return via **交付报告**. Use Orca’s Git view or the existing per-node **Changes (变更)** tab to inspect code. Add feedback and approve or send the task back if the workflow allows it. Stopping leaves edits in place.
- Select **Export (导出)** to preview Markdown. The default report includes only generated labels, outcomes and numbers. It omits local paths, session IDs, prompts, command text and logs. You can opt into requirement text, the developer response or review summaries. These may contain sensitive details, so read the preview first. Select **复制 Markdown** to copy, or press Ctrl / Cmd + C if clipboard access is unavailable. Supported windows can save a real report as a `.md` file. Export never posts it to another service.

## Dispatching tasks from TAPD and other tools

### TAPD companion

1. In **TAPD 待办 · Flow**, open a bug or story, select a local Git worktree and click **Send to Orca Flow (发派到 Orca Flow)**. The separate **一键派单** action still creates an agent session directly using the TAPD plugin's settings.
2. Orca opens the Flow sidebar with a new task draft. The draft uses the TAPD template and includes the work item's type, ID, title, link, status, priority and description. You can edit the draft or switch workflows and worktrees. Dispatch excludes TAPD credentials, comments and agent settings. It leaves the original work item unchanged.
3. Review the draft and click **Start (开始执行)**. Implementation waits for your approval at **Confirm plan (确认方案)**. Sending the draft alone never starts Codex, runs a command or creates a trigger.

If you have unsaved workflow edits or another task draft open, finish or close that view before handling the new draft. Select a worktree manually if the requested one has no unique match. Select a workflow manually if the requested template has been deleted. When the sender omits the worktree, Flow defaults to Orca's current local Git worktree.

#### Building the companion

In Orca 1.4.318 a plugin panel can call only its own worker. To keep the original installation and data intact, this repository builds a separate companion from Morin Li's [TAPD 待办](https://github.com/li363920783/orca-tapd-todo) 0.3.3 (MIT). Only the companion has the new dispatch button.

Install the [development prerequisites](#development-and-testing) and run `npm ci` before building.

```sh
npm run build
npm run build:tapd
node scripts/orca.mjs plugin validate dist-tapd --json
node scripts/orca.mjs plugin check dist-tapd --json
node scripts/orca.mjs plugin test dist-tapd --json
npm run test:dispatch
```

On Windows, the build looks for the installed TAPD plugin by default. You can also supply the source directory with `npm run build:tapd -- <source-directory>`. The build verifies the source and license files against the expected digest and stops on a mismatch.

Install or load `dist/` and `dist-tapd/` separately in Orca. Enable only one instance of Orca Flow that supports dispatch. The companion has its own plugin ID. Enter the project ID, assignee and credentials in its settings and configuration screens on first use. The companion does not copy private settings or secrets from the marketplace installation.

### Other local tools

Pipe one UTF-8 JSON object to `npm run --silent dispatch`. The sender uses the local Orca CLI to open the sidebar. On success it returns `queued: true` and a delivery ID. This PowerShell example opens a draft for review.

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
@{
  source = 'external'
  title = 'Check regression coverage'
  requirement = 'Review the current changes without editing files. List scenarios that still need tests.'
  workspace = 'path:E:\Projects\Demo'
  flowId = 'audit'
} | ConvertTo-Json -Compress | npm.cmd run --silent dispatch
```

| Source | Required fields | Optional fields |
| --- | --- | --- |
| General | `source: "external"`, `title`, `requirement` | HTTPS `link` |
| TAPD | `source: "tapd"`, `kind` (`bug` or `story`), numeric `id` as a string, `title`, HTTPS `link` to the matching TAPD item | `status`, `priority`, `description` |

Both sources accept `workspace` and `flowId`. Prefix an absolute path with `path:` or a worktree ID with `id:`. The built-in workflow IDs are `quick`, `acceptance`, `audit` and `tapd`. Flow rejects fields for commands, permission grants, triggers and automatic execution. Input is limited to 64 KiB. The assembled requirement, including the title and other details, must fit within 12,000 characters.

Flow stores pending drafts in the current user's `~/.orca-flow/inbox/` without opening a network port. It deletes each file when the sidebar picks it up. A later scan removes unclaimed drafts older than 15 minutes. Keep secrets out of work item descriptions. The delivery ID confirms that the draft was queued. Check **Tasks (任务执行)** for the actual run status.

## Building a workflow

Choose **New workflow (新建流程)** to start from scratch, or duplicate and edit a template. Click a node type or drag it onto the canvas. Drag from an output port to the input at the top of the next node. Each output port supports one connection. Select a connection to delete it, or click `+` on the main path to insert a node. In a narrow sidebar, use the toolbar's `+` and properties buttons to open the corresponding panels.

### Nodes and routes

- **Start and End (开始、结束)** receive the requirement and record the final output. Every forward path must reach an End node. You can save an incomplete workflow as a draft.
- **Codex development (Codex 开发)** has separate prompts for the first round and subsequent revisions. By default, it creates a session on the first round and reuses it for revisions. You can instead start a fresh session each round or reuse a development session from a node that every path to this node must pass through. Session bindings last for one run.
- **Independent review (独立审查)** always runs in a separate session from development. Follow-up reviews reuse the review session by default. You can choose a new session each round. Connect the bottom port for a pass and the left port for revisions. The optional right port routes decisions to a human approval node. Leave it disconnected to wait for a decision on the review node itself.
- **Human approval (人工确认)** continues through the bottom port on approval. Connect the optional right port to a development or review node to allow a return for changes. Use **Stop (停止)** in the task toolbar to end the run.
- **Subworkflow (子流程)** expands the most recently saved version of another template when the task starts. It inherits the requirement, worktree and previous output, then returns its last output to the parent. You can nest or repeat a template. Each occurrence has independent session bindings. Output variables can only reference nodes at the same level. Cycles, missing templates and workflows exceeding 60 nodes after expansion prevent launch. Review the commands inside subworkflows too. Remove references to a template before deleting it.
- **Custom command (自定义命令)** and **Run tests (运行测试)** execute a single shell command in the worktree root. The default timeouts are 300 and 900 seconds respectively. A nonzero exit code stops scheduling by default. To keep the exit code and let a condition decide what happens next, select **交给下一节点的条件分支**. Timeouts and process errors stop scheduling. Manual retries preserve earlier results.
- **Condition (条件分支)** evaluates up to 12 rules. Choose whether all or any must match. Matches take the bottom port and other results take the right port. Read the latest round of the previous node or an earlier node that every path must pass through. You can test output, exit code, review verdict, issue count, selected port, round number or a JSON field. Paths such as `stats.0.failed` access only the object's own properties. Missing fields, invalid numbers and text comparisons against truncated command output raise errors. The condition forwards the previous node's text.

### Parallel reviews

In an independent review node, select **Add reviewer (添加审查者)** to add up to three reviewers alongside the primary reviewer. Each has a separate session, focus, model, reasoning effort and skills. They share the overall review instructions and blocking severity threshold.

Flow combines the results in the order you configured. For findings with the same file, line and description, it keeps the highest severity, the corresponding suggestion and all reporting reviewers. If any reviewer requests a human decision or returns invalid output twice, Flow asks you to decide. Otherwise, any blocking issue or explicit request for changes sends the work back. Select the node to inspect each reviewer's input, original reply and request receipts alongside the combined result.

### Routing by test results

1. Connect **Start → Run tests → Condition**. Enter a test command supported by your project, such as `npm test`. Set the nonzero exit policy to **交给下一节点的条件分支**.
2. Set the rule to **Previous node → Command exit code → Equals → 0**. Connect the matching port (**满足**) to End or Independent review. Connect the other port (**否则**) to Human approval. If the workflow includes an earlier development node, you can send the work back there for a fix before rerunning the tests.
3. Save the workflow and run it from the template list. Select the test node to inspect the exit code, standard output and standard error. Flow retains up to 16,000 characters of command output, keeping the beginning and end of longer results.

### Codex settings and per-node changes

Development and review nodes offer models and reasoning effort levels from `orca agent models --agent codex`. Leave the model at its default to use Orca's settings. Flow passes the model and effort to the CLI when creating a session. Reused sessions retain their original settings.

Select **Add skill (添加 Skill)** to search the Codex and general skills returned by `orca skills installed`, or enter a project skill name manually. Each round requests the skill in the prompt as `$name`. Availability depends on the selected directory and Codex configuration. If the catalog cannot load, you can still use defaults or saved settings.

The **Changes (变更)** tab compares file contents before and after a development, review, command or test node. Select a filename for a unified diff. If a file had existing edits, the comparison starts from its contents at the beginning of that round. Edits by other people or processes during that interval may appear too. Flow marks staging status changes but cannot reconstruct each staging operation.

Each round shows up to 80 entries and about 48 KiB of diff data. A snapshot samples at most 256 files, 4 MiB in total and 256 KiB per file. It skips changes inside submodules. Warnings identify limitations involving binary files, links, large files or a changed Git HEAD. Flow reserves about 150 KB per run for change previews, keeping more recent rounds first.

By default, reviewers follow the requirement and review instructions. You can choose all uncommitted changes or only files observed during earlier development, command and test nodes. For the latter, Flow includes the recorded paths in the prompt. An empty, incomplete or oversized list requires a human decision. Both file scope and read-only behavior are prompt instructions.

### Shortcuts and prompt variables

| Action | Shortcut |
| --- | --- |
| New task from the template list | Ctrl/Cmd + Shift + Enter |
| Save, undo, redo, duplicate nodes | Ctrl/Cmd + S, Z, Y, D respectively |
| Select multiple nodes | Shift-drag a box or Ctrl/Cmd-click |
| Remove selection | Delete |
| Navigate the canvas | Scroll to zoom, drag empty space to pan, double-click empty space to add a node |

Prompts accept `{{input.requirement}}`, `{{input.path}}`, `{{input.branch}}`, `{{previous.output}}`, `{{feedback}}` and `{{nodeName.output}}`. Replace `nodeName` with the actual name, or use the node ID if names repeat. Reference only completed nodes. Flow appends the latest feedback to a revision prompt if the prompt does not already include it.

## Triggers and statistics

In **New task → Trigger (新建任务 → 触发方式)**, tasks run immediately by default. You can schedule one run at a local time, repeat daily or run when Git HEAD changes on the selected branch. Triggers require a clean worktree by default. Check the commands and conditions, approve automatic execution separately and select **Create trigger (创建触发器)**. Under **Triggers (触发器)** you can inspect the last result, open the linked task, pause, re-enable or delete a trigger.

Keep Orca running with the Flow panel loaded. Flow uses local time for schedules and checks HEAD about once per minute, acting only on the most recent change. It skips schedules more than five minutes late, changes missed while paused, busy worktrees and runs that fail the clean-worktree check. It does not catch up on skipped runs. Changes to the workflow, a subworkflow, the branch or the worktree path block launch until you review the configuration. If you are unsure whether a run started, check the task list before trying again.

**Statistics (统计)** covers all retained runs or a single workflow across its versions. It shows status counts, automatic and manual returns for changes, total, average, median and longest durations, and the 12 nodes with the most cumulative runtime. Durations include waiting. Finished runs include both completed and stopped tasks. Parallel reviews count as one round. Steps inherited from a checkpoint are counted only in the original run. Deleting run records updates the statistics.

## Recovery and notifications

After a worker restart, paused tasks and tasks waiting for a human keep their state. For an in-flight Codex request with a receipt, Flow checks the original request and verifies the full reply. It then pauses at the next step or waits for a decision. Flow never automatically resends requests without receipts or reruns interrupted commands. Check the original session or process before deciding whether to retry or release the worktree. Tasks that were stopping receive no new work.

To restart from an earlier step, open a completed or stopped task, select the node and round, then choose **Continue from this node (从此节点继续)**. Check the current worktree. Flow starts a new run with the original workflow snapshot and requirement, reusing results from before the selected round. It preserves the original record, leaves files as they are and creates fresh sessions. If a later step depends on a skipped session, restart at the node that created it or earlier. Runs shortened because they exceeded storage limits cannot serve as checkpoints.

Orca's status bar shows how many tasks need attention. Desktop notifications cover human decisions, permission requests, follow-up questions, pauses, errors and completion. Toggle notifications under **Tasks (任务执行)**. Orca and operating system settings also affect delivery.

## Execution limits and safety

- Flow lists local Git worktrees managed by Orca. The scheduler never creates, deletes or switches worktrees or branches, and never automatically commits or pushes changes. Each directory can have one unfinished Flow task at a time. Editors and other processes can still write to it.
- Before launch, Flow checks HEAD, the branch and Git status. It shows the total change count and up to 80 entries. The baseline fingerprint uses Git status, so further edits that leave the same status can go undetected.
- **Only run commands and project scripts you trust.** Commands run with your user account's permissions and can access the network, write files and invoke Git. Windows uses `cmd.exe /d /s /c` and requires a local drive-letter path. Other platforms use `/bin/sh -c`. Flow does not interpolate workflow variables in shell commands. Normal shell expansion still applies. Branches and revisions can run a command more than once.
- Real tasks use the local Orca CLI. Development sessions can modify files. Reviewers receive read-only instructions in their prompts. Actual access depends on Orca and Codex settings, so these instructions provide no filesystem isolation.
- Reviews use the JSON fields `verdict`, `summary` and `issues`. A verdict of `changes_requested` or a blocking finding requests a revision. P0 and P1 block by default. Flow allows up to three automatic revisions by default. If the format is invalid, it asks the same session to reformat the reply once. A second invalid reply, the revision limit or a `manual` verdict requires a human decision.
- **Pause (暂停)** lets the current node finish. **Stop (停止)** prevents further scheduling, waits for outstanding Codex requests and attempts to terminate the local command's process tree. Detached processes can keep running. Stopping leaves file changes intact. Before releasing a worktree early, verify that all writes have stopped.
- Flow stores request receipts and checks the same request after a timeout. Shared turns, intervening messages, truncated replies and replies that cannot be verified never count as a passing review. For a request with a receipt, use **Read again (重新读取)** to fetch the original reply. If you have no receipt, check the original session before retrying.
- Orca's private plugin storage holds templates and run snapshots, including requirements, replies, command output and per-node diffs. Each prompt has a 28,000-character limit. If a run exceeds record capacity, Flow stops scheduling and keeps a shortened record with session identifiers. Open Orca Chat for the full conversation.

## Development and testing

Use Node.js 22.14 or later, npm, Git and Orca desktop 1.4.318 or later. Development and review nodes also require Codex Chat. On Windows, the scripts look in Orca's standard installation directory. Set `ORCA_CLI_COMMAND` to point to a different executable.

```sh
npm ci
npm run check
npm run test:ui
npm run package
```

### Building and loading locally

- `npm run build` bundles React, React Flow, Dagre, styles and the Node.js worker into `dist/`. Use `npm run dev:load` to load that directory. Keep the directory in place and avoid enabling an installed copy alongside it. Rebuilding can trigger a host reload, so wait until active runs finish.
- If the first development load returns `approval_required`, review the files and permissions. Approve in Orca's plugin settings or use the current fingerprint from the CLI with `node scripts/orca.mjs plugin dev load dist --json --approve <fingerprint>`. Later code changes in an approved development directory can take effect directly.
- The `trusted-worker` profile runs a separate Node.js process with your account's permissions. Flow uses `workspace:read` for workspace information and `storage:own` for plugin data. Version 0.2.0 added `notifications:show`, so Orca may request approval when upgrading from an earlier version. Flow calls local Git, the Orca CLI and user-approved commands directly. It needs no separate web service.
- To inspect logs, run `node scripts/orca.mjs plugin logs local.flow-studio --json`. To unload the development directory, finish active runs and execute `node scripts/orca.mjs plugin dev unload dist --json`.

### Tests and packaging

- `npm run check` generates types for the installed Orca version, runs TypeScript checks and core tests, builds the plugin and runs Orca's `validate`, `check` and `test` commands.
- `npm run test:ui` runs Playwright against an isolated test host without sending real Codex requests. Windows uses local Chrome by default. Set `BROWSER_CHANNEL=msedge` to use Edge. On other platforms, install Playwright Chromium.
- After building both plugins, `npm run test:dispatch` loads their bundled workers under a temporary user directory. A mock Orca CLI exercises TAPD dispatch, standard input, sidebar pickup and invalid requests without connecting to TAPD or Codex.
- `npm run package` writes the runtime files and dependency licenses to `bundle/`. It packages the root manifest, runtime files, five examples, documentation and licenses, then extracts the archive and runs Orca's `validate` and `check` against it. Successful builds produce a ZIP and SHA-256 checksum under `release/`. Packaging never installs the plugin, creates tags or uploads files. Commit the updated `bundle/` alongside source changes so a fresh checkout contains every file referenced by the manifest.

## Source layout

| Location | Responsibility |
| --- | --- |
| `src/flow.ts`, `src/templates.ts`, `src/subflows.ts`, `src/transfer.ts`, `src/review.ts` | Workflow definitions, templates, expansion, file exchange and combined review results |
| `src/dispatch.ts`, `integrations/tapd/`, `scripts/dispatch.ts` | Dispatch payloads, TAPD actions and the general CLI entry point |
| `src/triggers.ts`, `src/statistics.ts` | Trigger conditions and run statistics |
| `src/worker/` | Orca integration, scheduling, prompts, concurrency and storage |
| `src/ui/` | Template list, launch dialog, canvas, properties and run details |
| `tests/core/`, `tests/plugin.test.ts`, `tests/ui/` | Scheduler and CLI contracts, Orca host bridge and UI interactions |
