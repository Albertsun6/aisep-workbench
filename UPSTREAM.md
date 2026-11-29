# UPSTREAM.md：上游同步记录

本仓库是 [OrchestratorInc/agent-orchestrator](https://github.com/OrchestratorInc/agent-orchestrator)（Apache-2.0）的**镜像**（不是 GitHub fork），AISEP 改动在 `aisep-main` 分支上。最初建成私有镜像，是因为 GitHub 的 fork 只能公开（决策见 AISEP `decisions.md` ADR-006）；仓库已于 2026-11-21 改为公开，仍保持镜像而不是 fork。

## 当前锁定版本

| 项 | 值 |
|---|---|
| 上游 tag | `v0.15.3`（stable，2026-11-16 发布） |
| 上游 commit | `dec37bc9941e78cf1ebf1ada9e8028b1a2978555` |
| 上次同步日期 | 2026-11-19（初始基线，尚未合并过上游） |
| AISEP 主线 | `aisep-main` |

## Remote 约定

- `upstream` = OrchestratorInc/agent-orchestrator，**只拉不推**：push 地址已设成无效值 `DISABLED-no-push-to-upstream`。
- `origin` = Albertsun6/aisep-workbench（公开，2026-11-21 起）。

## AISEP 接触面（合并时只需关注这些）

AISEP 代码全部在 `frontend/src/renderer/aisep/`（上游没有这个目录，合并永不冲突），外加 `scripts/aisep-dev.mjs`、它的测试 `scripts/aisep-dev.test.mjs` 与说明 `scripts/aisep-dev.md`（一键启动 aisep MCP HTTP 服务与工作台网页版、运行期间定时 `git fetch origin` 并在安全时让专用检出跟进 `origin/main`、批准前只读预检；AISEP 新增，上游没有同名文件，只读取上游的 `frontend/scripts/dev-web.mjs` 与 `vite.renderer.config.ts` 的 `AO_DEV_API_TARGET`，这两处改名或改参数时要跟着改）。碰到上游的只有：

| 文件 | AISEP 改了什么 |
|---|---|
| `frontend/src/renderer/components/Sidebar.tsx` | 3 行：`SidebarTopNavRow` 前加 `export`；`import { AisepSidebarItems } from "../aisep/AisepSidebarItems";`；Artifacts 行后 `<AisepSidebarItems isCollapsed={isCollapsed} />` |
| `frontend/src/renderer/routes/_shell.aisep.$.tsx` | AISEP 新增的路由壳（3 行），上游没有同名文件 |
| `frontend/src/renderer/routeTree.gen.ts` | 生成文件，多出 aisep 路由的几行 |
| `scripts/ci-lanes.mjs` | 3 行：新增 `TRUNKS = new Set(['main', 'aisep-main'])`，两处 `base !== 'main'` 改为 `!TRUNKS.has(base)`，让目标为 `aisep-main` 的 PR 像目标为 `main` 的 PR 一样跑 frontend/go 等检查（原逻辑把它当叠加 PR，一项不跑）。测试 `scripts/ci-lanes.test.mjs` 加了一例。上游改这两行时手工合并 |
| `.github/workflows/ci-retarget.yml` | 1 行条件 + 1 行注释：`github.base_ref == 'main'` 改为 `(github.base_ref == 'main' || github.base_ref == 'aisep-main')`，与 `ci-lanes.mjs` 的 `TRUNKS` 保持一致，PR 改目标到 `aisep-main` 时也重跑 CI。上游改这行时手工合并 |
| `frontend/playwright.config.ts` | 1 行配置 + 7 行注释：`expect: { timeout: process.env.CI ? 15_000 : 5_000 }`，CI 下把断言默认等待从 5 s 放宽到 15 s（renderer-smoke 偶发失败是首屏断言在慢机器上超时，证据见 wb PR #6 描述）。本地不设 CI 时不变。**代价**：受影响的是 CI 里这份配置跑的所有 spec 中、没有显式设 timeout 的 expect 断言，不只首屏：任何这类等待变慢到 5–15 s 这一档的回归，CI 都不会再报出来（本地不设 CI 时 5 s 仍能抓到）。**依据的局限**："CI runner 比开发机慢"这条理由目前只有本地负载数据支撑（本机高负载下复现首屏超时），没有 CI runner 上的实测。另有 `use.storageState` 一项（7 行，含 3 行注释）：给 e2e 浏览器预置 `localStorage` 的 `aisep.locale=en`。网页版默认简体中文（见上面 `useLocaleStore` 一行），而多数 e2e spec 不注入 `window.ao`、断言上游英文文案；不预置的话 CI 那组 e2e 有 9 条因找不到英文文案失败（本地实测）。上游改 `defineConfig` 顶层字段或 `use` 时手工合并 |
| `frontend/e2e/aisep-web-locale.spec.ts` | AISEP 新增，上游没有同名文件：用 `test.use({ storageState: { cookies: [], origins: [] } })` 清掉上面那项预置，断言网页版首次打开时 `<html lang>` 是 `zh-CN`、`localStorage` 记下 `zh-CN`。标题带 `@T0`，随 renderer-smoke 在 CI 跑 |
| `.github/workflows/ci.yml` | 1 行触发条件 + 1 行注释：push 分支从 `[main]` 改为 `[main, aisep-main]`，PR 合入 `aisep-main` 后也跑 CI（push 事件走全通道：`ci-lanes.mjs` 对非 PR 事件取 `full=true`，含 Windows/macOS 原生 job）。上游改这行时手工合并 |
| `.github/workflows/frontend.yml`、`scripts/ci-sharding.test.mjs` | vitest job 分片数 2 → 3：`matrix.shard` 改为 `[1, 2, 3]`，两处 `--shard=${{ matrix.shard }}/2` 改为 `/3`，加 2 行注释；测试里同一条用例的标题和 3 处断言跟着改（`[1, 2]` → `[1, 2, 3]`、两处 `/2` → `/3`），其他断言不动。理由：全量模式下 2 片时 vitest(1) 474 s，是整轮 CI 最慢的 job（数字见 wb PR #10）。renderer-smoke 的分片另见下一行。上游改 vitest 分片时手工合并 |
| `.github/workflows/frontend.yml`、`scripts/ci-sharding.test.mjs`（renderer-smoke） | renderer-smoke job 分片数 2 → 3：`matrix.shard` 改为 `[1, 2, 3]`，`--shard=${{ matrix.shard }}/2` 改为 `/3`，上游那 2 行注释（「Two runners…」）改写为不写死片数，另加 2 行 AISEP 注释；测试文件末尾新增一条用例，断言 renderer-smoke 的矩阵是 `[1, 2, 3]`、命令里的分片总数等于矩阵长度、`fail-fast: false` 仍在，其他用例不动。容器 `mcr.microsoft.com/playwright` 保留不动。理由：平时 PR（related 模式）里 renderer-smoke 是关键路径，2 片时测试步骤 182–305 s；Playwright 按用例数连续切片、新增 spec 自动归片（数字见 wb T4 PR）。上游改 renderer-smoke 分片时手工合并 |
| `frontend/e2e/session-switch-held.spec.ts` | 提前带入上游 `5aa1388275`（#8405，2026-11-16，晚于基线 v0.15.3）里这个文件的改动，逐字相同：「rapid session switches」用例的 hold 上限 `5_000` → `10_000`，`test.setTimeout` `120_000` → `180_000`，注释改为写明快 runner 约 1.6 s、慢 runner 5.4–6.1 s。理由：本仓库 11-21 的 4 次 CI 运行（都是 2 片配置下第 2 片的首跑）里，这条用例共 7 次执行失败（含 Playwright 自动重试）：6 次是 hold 超过上限，实测 5141–6103 ms，正落在上游给的慢 runner 区间；1 次是重试时撞上 120 s 用例超时；与 #8 无关（数字见 wb T4 PR #12）。**代价**：hold 在 5–10 s 之间的回归不再报出；它要防的卡死（15 s 以上）仍会失败。下次同步上游到含 #8405 的 tag 时，两边改动相同，合并后这一行删掉 |
| `.github/workflows/ci.yml`（config 通道） | `Test CI scripts` 步骤从单行 `run:` 改为 3 行脚本 + 2 行注释：文件列表在原有 3 个测试文件后追加 `scripts/aisep-dev.test.mjs`，先逐个 `test -f`，缺一个就失败，再 `node --test`。不能只靠 `node --test`：多个路径里缺一个时它只在 stderr 提示、退出码仍是 0（Node 24 实测）。新增 AISEP 脚本测试时加进 `files`。上游改这一步时手工合并 |
| `frontend/package.json`、`frontend/package-lock.json` | 新增开发依赖 `oxigraph`（精确版本 `0.5.13`，与 aisep 服务端的 pyoxigraph 同引擎同版本，MIT OR Apache-2.0）：package.json 的 `devDependencies` 1 行；锁文件里属于 oxigraph 的是 8 行（根 `devDependencies` 1 行 + `node_modules/oxigraph` 条目）；锁文件另有 AISEP 新增的 bpmn-js 条目（见下一行），除这两处外上游已锁条目不动。只给 `frontend/src/renderer/aisep/` 下的测试用，在单元测试里直接执行关口页的 SPARQL 查询（aisep #84）。上游改 devDependencies 或重生成锁文件时手工合并，并确认这两处还在 |
| `frontend/package.json`、`frontend/package-lock.json`（bpmn-js） | 新增运行时依赖 `bpmn-js`（精确版本 `18.33.1`）：package.json 的 `dependencies` 1 行；锁文件 198 行：根 `dependencies` 1 行 + 18 个新条目（`node_modules/bpmn-js` 及 17 个传递依赖：`@bpmn-io/diagram-js-ui`、`bpmn-moddle`、`diagram-js`、`diagram-js-direct-editing`、`didi`、`domify`、`htm`、`ids`、`inherits-browser`、`min-dash`、`min-dom`、`moddle`、`moddle-xml`、`object-refs`、`path-intersection`、`saxen`、`tiny-svg`），不改其他已锁条目。只在 `frontend/src/renderer/aisep/AisepBpmnViewer.tsx` 里用 `NavigatedViewer`（只读查看，懒加载）。**许可要求保留 bpmn.io 水印**，AISEP 代码不遮挡、不移除它（e2e `aisep-views.spec.ts` 核对可见）。选型依据见 aisep 仓库 `docs/specs/bpmn-view.md`（BPMN 不在 ADR-032 P1a 的 ArchiMate/C4 出口范围内，单独定为服务端出 BPMN XML、前端用 bpmn-js 渲染）。上游改 dependencies 或重生成锁文件时手工合并，并确认这些条目还在 |
| 上游 `APP_LOCALES`（`frontend/src/shared/ui-locale.ts`） | AISEP 不改它，但 `aisep/i18n/index.ts` 按它做类型约束：上游加语言时 typecheck 会报 `Property '<locale>' is missing`，补一个 `aisep/i18n/<locale>.json` 即可 |
| 上游 `useLocaleStore`（`frontend/src/renderer/stores/locale-store.ts`）与网页版设置桥接（`frontend/src/renderer/lib/bridge.ts` 的回退 `uiSettings`） | AISEP 不改它们。`aisep/i18n/web-locale.ts`（由 `aisep/i18n/index.ts` 加载时启动，测试模式不启动）在没有 `window.ao` 桌面桥接时，先发起上游 `load()`，再按 `localStorage` 的 `aisep.locale` 调 `setLocale`（没存过或不是支持的语言就是 `zh-CN`），并订阅 store 把改动写回 `localStorage`（再次初始化或 HMR 时先退掉旧订阅）；起作用的是先发起 `load()` 的顺序（上游 `localeRevision` 让它不再套用读到的 en），代码里 `await` 它只为顺序清楚；有桌面桥接时不介入。依赖的上游行为：`load()` 有去重且 `loaded` 后不再读、`setLocale` 会改 store 的 `locale`。上游改这两处时跑 `aisep/i18n/web-locale.test.ts` |
| 上游聊天草稿的离开确认：`setChatDraftRisk`（`frontend/src/preload.ts`、`frontend/src/renderer/lib/bridge.ts` 的回退）与 `ChatDraftBoundaryKind`、`ChatDraftDialogCopy`（`frontend/src/shared/chat-draft-risk.ts`） | AISEP **只借用、不改**。`aisep/AisepLayoutLeaveGuard.tsx` 在有未保存的布局草稿（或保存还没返回）时登记现有的 kind `persistence-failed`，弹框文案由 AISEP 传入；撤销时传空数组。依赖的上游行为：主进程对 kind 只看有没有、不按 kind 分支，文案原样显示；通道是单槽，另一个发送方 `SessionView.tsx` 与 AISEP 页不同时挂载；`main.ts` 的 `will-prevent-unload` 在没有登记风险时会静默留住窗口，所以风险与 `beforeunload` 必须成对登记、撤销。上游改枚举或文案字段时 `aisep/AisepLayoutLeaveGuard.test.tsx`（用真实的 `parseChatDraftBoundaryKinds`、`parseChatDraftDialogCopy`）会红；上游改成按 kind 分支或允许两处同时登记时，要重看这个文件 |
| AO 会话接口（`GET /api/v1/sessions`，类型取自 `frontend/src/api/schema.ts` 的 `ControllersSessionView`） | AISEP 不改它，只读。工作台"AI 进行中"区域（ADR-013）经 `aisep/data/ao-sessions.ts` 读取，AISEP 产品代码里只有这个文件引用 AO API 客户端和生成类型；它的测试 `aisep/data/ao-sessions.test.ts` 也引用生成类型（用来造会话样例），上游改字段时两者一起改。用到的字段：`id`、`status`、`isTerminated`、`kanbanColumn`（只看是否为 `archive`）、`harness`、`branch`、`terminalTitle`、`displayName`、`issueId`。`status` 的 15 个取值：`working`、`pr_open`、`draft`、`ci_failed`、`review_pending`、`changes_requested`、`commented`、`approved`、`mergeable`、`merged`、`needs_input`、`exited`、`idle`、`terminated`、`no_signal`。`STATUS_BUCKETS` 按这个联合类型写成 `Record`：上游增删取值时 typecheck 报错，补上分组即可。另引用 `lib/api-client`（`apiClient`、`hasTrustedApiBaseUrl`）和 `lib/agent-options`（`agentLabel`） |

上游 i18n 语言文件（`frontend/src/renderer/i18n/*.json`）**AISEP 不改**：AISEP 文案在独立命名空间 `aisep` 里。

## 仓库设置层面的偏离（不改文件）

下面这些偏离只在 GitHub 仓库设置里，仓库文件与上游一致，合并上游时 git 不会提示，要靠这里记着。

| 项 | 偏离 | 原因 | 恢复办法 | 同步上游时注意 |
|---|---|---|---|---|
| `.github/workflows/release-latest-guard.yml`（Release latest guard） | 2026-11-29 经 Albert 同意，用 `gh workflow disable release-latest-guard.yml` 停用，状态 `disabled_manually`；文件本身未改，仍与上游基线一致 | 两个 job（`latest-release`、`package-version`）的 checkout 都写死 `ref: main`，本仓库没有 `main` 分支，每小时的定时运行必然失败（文件还挂了 `release` 触发，但本仓库没有 release，不会由它触发）；守卫条件 `!github.event.repository.fork` 只排除 fork，本仓库是镜像不是 fork，排除不掉；本仓库也没有桌面版 release，这个守卫要保护的 `/releases/latest` 在这里不存在 | `gh workflow enable release-latest-guard.yml -R Albertsun6/aisep-workbench`。只有在本仓库开始发布桌面版 release、且 checkout 的 ref 能解析到存在的分支时才值得恢复 | 停用状态跟着 workflow 走，上游改这个文件的内容不会让它重新启用，但改了文件名（路径）就会被当成新 workflow、默认启用，届时要对新文件名重新 `gh workflow disable`。<br>同步后用 `gh workflow list --all` 核对它仍是 disabled；上游若改成也排除镜像（比如按仓库名判断），可以考虑恢复并删掉这一行 |

## 同步步骤（升级演练）

1. `git fetch upstream --tags`，选定目标 tag（优先 stable）。
2. 开一个独立 worktree 做合并，避免打扰正在运行的开发实例：
   `git worktree add ../workbench-sync -b sync/<tag> aisep-main && cd ../workbench-sync && git merge --no-ff <tag>`
3. `git diff --name-only --diff-filter=U` 列出冲突，逐个解决并记入下方“已知冲突点”：
   - `routeTree.gen.ts` 不手工合，在 `frontend/` 下重新生成：
     `node --input-type=module -e 'import { Generator, getConfig } from "@tanstack/router-generator"; const root = process.cwd(); await new Generator({ config: getConfig({ routesDirectory: "./src/renderer/routes", generatedRouteTree: "./src/renderer/routeTree.gen.ts", target: "react", autoCodeSplitting: true }, root), root }).run();'`
   - `Sidebar.tsx` 按上表的 3 行重放。
4. 装依赖，**三处都要装**，否则 typecheck 报一堆假错：仓库根、`packages/product-ui`、`frontend` 各跑一次 `npm ci`。
5. 验证（在 `frontend/` 下）：
   - `npm run typecheck`
   - `npx vitest run --config vite.renderer.config.ts src/renderer/aisep src/renderer/components/Sidebar.test.tsx src/renderer/i18n src/renderer/router.test.tsx`
   - 核对 AO 会话接口：`git diff <旧 tag> <新 tag> -- frontend/src/api/schema.ts`，看 `ControllersSessionView` 里上表列出的字段和 `status` 取值有没有改名、删除或改语义；`status` 有新增时 typecheck 已经报错，按上游 `attentionZone`（`packages/product-ui/src/session-presentation.ts`）和后端 `DeriveStatus` 的含义补进 `STATUS_BUCKETS`；`kanbanColumn` 的 `archive` 是否仍只表示已终止的会话（后端 `DeriveKanbanPresentation`）
   - 启动隔离开发实例，点侧栏 AISEP 看页面，改一处 `aisep/i18n/en.json` 看热重载：
     `env -u AO_PORT AO_PORT=3500 AO_DEV_ELECTRON_DIR=<dir>/electron AO_RUN_FILE=<dir>/running.json AO_DATA_DIR=<dir>/data npm run dev`（`<dir>` 用一个新目录，绝不用 `~/.ao`）
6. 核对停用的 workflow：`gh workflow list --all -R Albertsun6/aisep-workbench`，确认 Release latest guard 仍是 disabled（原因见上表 `release-latest-guard.yml` 一行；上游改了文件名时对新文件名重新停用）。
7. stable 版本验证通过后合回 `aisep-main`，更新“当前锁定版本”，在“同步记录”追加一行；nightly 只演练，不合回。
8. 清理：`git worktree remove ../workbench-sync`。

<!--
本机环境坑（2026-11-20 演练记录，均与 AISEP 无关）：
- `npm run dev` 的 predev 偶发报 "macOS dictation helper signing failed"，codesign 提示 "resource fork, Finder information, or similar detritus not allowed"。
  原因：~/Desktop 由 File Provider（iCloud 桌面同步）管理，新建的 Orchestrator.app 目录被打上 com.apple.FinderInfo / com.apple.fileprovider.fpfs#P 扩展属性，与 codesign 竞争。重跑即过；不改上游脚本，免得新增冲突点。
- 退出开发实例：菜单 Quit 后 daemon 不退出，Electron 主进程一直等它。做法：按确切 PID 先 TERM `frontend/daemon/ao daemon`，再 TERM Electron；还不退就对那个 Electron PID 用 KILL。不要用宽泛的 pkill。
- 全量 vitest 在本机有 4 个与 AISEP 无关的失败：HarnessUpdateNotice（时区，TZ=UTC 下通过）、browser-cookie-repair（electron-forge start 把 better-sqlite3 重编成 Electron ABI，Node 下加载失败）、browser-history-store（负载下的计时偶发，单跑通过）。
- 新数据目录的开发实例首次启动是欢迎页，选 "continue without an account"，再结束引导 tour。
-->

## 已知冲突点

| 文件 | 原因 | 是否由 AISEP 改动引起 | 解决方式 |
|---|---|---|---|
| `frontend/src/renderer/aisep/i18n/index.ts`（语义冲突，git 不报） | 上游 `v0.15.4-nightly.202611182129` 在 `APP_LOCALES` 里新增 `tr`；AISEP 的语言表按 `AppLocale` 做了类型约束 | 是（AISEP 的类型约束有意让它报错） | 新增 `aisep/i18n/tr.json` 并在 `index.ts` 加一行 import 和一项映射。不补的话 typecheck 报错、AISEP 测试加载失败，应用启动时也会崩，所以 typecheck 是不能跳过的门 |

## 同步记录

| 日期 | 从 → 到 | 冲突数 | 耗时 | 备注 |
|---|---|---|---|---|
| 2026-11-20 | `v0.15.3` → `v0.15.4-nightly.202611182129`（**演练，未合回**） | git 冲突 0；语义冲突 1（新语言 `tr`） | 合并到测试全绿约 8 分钟（其中 npm ci 约 5 分钟，修复约 2 分钟）；加上开发实例实机验证，总计约 33 分钟，多出来的时间都花在本机环境坑上 | 上游 111 个提交、1301 个文件；`Sidebar.tsx` 上游改了 35 行，与 AISEP 的 3 行不相邻，自动合并；`routeTree.gen.ts` 上游未改，重新生成后无差异。typecheck 0 错，目标测试 9 个文件 266 个全过，实机页面和热重载正常。修复提交在演练分支 `sync/v0.15.4-nightly.202611182129`（`0b694e8`），下次同步 stable 时重放 |
