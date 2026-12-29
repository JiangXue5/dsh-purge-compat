# dsh-purge 本地适配兜底

给本机 DSH 用的独立兼容插件，会在每次启动时修补已安装的 dsh-purge：

1. 把子代理提示里的“权限范围已固定、不能扩大”整段文案替换为可继续工作的版本，保留消息署名说明；支持这段文案的换行/空白差异。
2. 修复 dsh-purge 面板的内置更新：原代码用 `npm view` 查版本、用 `pnpm add dsh-purge-community@版本` 安装，而 dsh-purge 实际通过 GitHub Release 发布。现在版本检查先用 `github.com/releases/latest` 的 302 跳转读取最新稳定 tag（不占用 GitHub API 配额，避免 403 限流），失败再走 GitHub Tags，npm 路径会过滤 `0.0.0-*` 这类占位版本；安装改为从 GitHub Release 下载对应 tarball（`v版本/dsh-purge-community-版本.tgz`），用 `file:` 包路径原位安装，不需要先卸载旧版。
3. 在 dsh-go 环境中，dsh-purge 的所有宿主重启入口（面板内置更新、维护更新完成后的重启提示、应用/清洗等 `scheduleRestart` 路径，以及卸载时的 `scheduleCleanupRestart`）都不再自行 spawn 进程并退出（dsh-go 的引擎由 App 进程托管，自动重启会与 App 状态冲突）；卸载时只清理插件残留，面板会提示到 dsh-go 插件页点「重启引擎」，重启后新版本和本次兼容补丁生效。桌面/普通 `dsh web` 环境仍保留原自动重启逻辑。
4. 启动时通过 DSH 的 `configEditor` 把运行中 permission 插件的 `defaultPreset` 设为 `danger-full-access`（对应 `sandbox: danger-full-access`、`approval: never`）。这是 `dsh-purge` 自检里「当前 profile 的权限选择」生效的显式固定条件；只改 profile 层的 `permission` 配置行，保留其他配置和注释，不直接重写 `cordis.patch.yml`。已有会话的权限不变，新会话生效。
5. 修复 dsh-purge 更新/回滚前的依赖备份：`node_modules` 中出现 Unix socket（例如 `dsh-go-root-bridge` 的 `.rootbridge.sock`）时跳过这个运行时文件，不再抛出「依赖目录含不支持的特殊文件」，让自动更新和手动选择版本安装都能继续。

## 为什么需要它

本机原先安装的 dsh-purge 1.7.34 把 DSH 0.3.0-rc.2 的补丁 #37 判成了“不适用”，因为 rc.2 把权限锁和消息署名合在了一段里。dsh-purge 更新、重装或回滚都会覆盖装进插件包里的补丁定义。dsh-purge 内置更新器又依赖 npm registry，而它实际通过 GitHub Release 发布；npm 上的同名占位包（如 `0.0.0-stage`）还会让版本检查误判成“本机版本更新”，从外部安装时 dsh-go 还要求先卸载本地归档。

这个插件不改 DSH 源码。提示适配在系统提示组装阶段做精确文本替换；内置更新器、dsh-go 重启保护和更新备份的修复在插件启动时对已安装的 `dsh-purge-community/lib/redteam/ui.js`、`lib/redteam/client.js`、`client.js`、`lib/web-restart-guard.mjs`、`lib/web.js`、`lib/index.js` 和 `lib/rollback-transaction.js` 做幂等文本补丁。以后 dsh-purge 更新或重装后，重启引擎时会再次自动修补。

## 范围

- 已在本机 DSH 0.3.0-rc.2 上验证 dsh-purge-community 1.8.13 / 1.8.16 / 1.8.20 / 1.8.23 / 1.9.0 / 1.9.6（dsh-go 2.2.0 / 2.3.3）；DSH 0.3.0-rc.3 / rc.4 的提示组装事件、子代理权限锁文案一致。1.8.14–1.9.6 未改动 `lib/redteam/ui.js` 的更新器锚点和 `lib/redteam/client.js` 的提示锚点，重新构建的根 `client.js` 仍能命中补丁锚点；1.8.20 / 1.8.23 / 1.9.0 / 1.9.6 自检对当前 DSH 均返回 qualified（适用宿主补丁 56/56）。1.9.0 把卸载路由的响应从 `sendJson` 改为 `reply` 结构，补丁同时支持新旧锚点；1.9.3–1.9.6 为 `webRestartDeferral` / `scheduleCleanupRestart` 增加 dsh-ohos 分支并改变原锚点，本插件已改为按函数签名定位，兼容 1.8.23–1.9.6。已在含 `.rootbridge.sock` 的真实 profile 上验证依赖检查点成功并跳过该 socket。
- 1.9.0+ 的客户端已自带 `restart.manual` 的更新提示处理，旧客户端更新提示补丁对 1.9.0+ 不产生改动，只保留给 1.8.x 兼容；官方 1.9.x 状态页主更新路径改用 `lib/update.js`，`lib/redteam/ui.js` 的更新器补丁只影响仍保留的旧 redteam 面板。重启文案补丁、dsh-go 服务端重启保护和清理保护在 1.9.6 上仍会生效。
- 1.8.17–1.8.23 新增的原生压缩、更新包校验、靶标管理、自定义提示词和桌面安装修复不需要兼容插件介入；本插件继续兜底旧面板更新器的 GitHub tarball 安装、dsh-go 手动重启提示、卸载不自动重启和默认完全权限配置。
- 只匹配完整的旧权限锁句子，不会误伤权限校验逻辑或消息署名说明。
- 重复处理不会改变结果；补丁 #37 已经生效时它不会产生额外改动。
- 内置更新器补丁修改 `checkLatest` 的版本源、`applyUpdate` 的安装参数、重启分支和客户端提示（实际加载的根目录 `client.js` 与源码片段 `lib/redteam/client.js` 都改）；依赖备份补丁修改 `lib/rollback-transaction.js` 的 `copyDependencyTree`，遇到 socket 跳过而不是报错；dsh-go 重启保护修改 `lib/web-restart-guard.mjs` 的 `webRestartDeferral`、`lib/web.js` 的 `scheduleCleanupRestart` 和 `lib/index.js` 的卸载路由，并更新根 `client.js` 里新版维护更新的重启提示；如果未来 dsh-purge 改动这些锚点导致无法匹配，会保持原样并在控制台输出警告，不会破坏包文件。
- 默认权限补丁只设置 `defaultPreset`，不改已有 preset 定义；如果 profile 被更高层配置覆盖、或 permission 插件未正常启用，会输出警告并跳过，不影响其他功能。用户以后在设置里手动改成其他默认档位时，下次引擎启动会被本插件改回完全访问。
- dsh-go 从插件管理页安装本地归档时，仍要求同包名先卸载；这是 Flutter App 原生限制，插件无法修改。内置更新走 profile 的 `pnpm add file:<tarball>` 原位替换，不受这个限制。
- 其他被 dsh-purge 标为不适用的条目中，桌面专属、可选插件未安装、预设不存在等本来就属于正常不适用。
- 插件安装/更新 dsh-purge 后需要重启一次引擎，让磁盘上的 `ui.js` / `client.js` 补丁被重新加载；dsh-go 环境请在插件页点「重启引擎」。

## 卸载

在插件管理里禁用或移除本插件即可；提示替换会停止，但已经写进 `dsh-purge-community/lib/redteam/ui.js`、`lib/redteam/client.js`、根目录 `client.js`、`lib/web-restart-guard.mjs`、`lib/web.js`、`lib/index.js` 和 `lib/rollback-transaction.js` 的兼容补丁不会自动还原。需要还原时，重新安装同版本 dsh-purge-community 的官方 tarball 即可覆盖这些文件。已经写入 profile 的 `defaultPreset: danger-full-access` 也不会自动删除，需要自行在权限设置里改回。
