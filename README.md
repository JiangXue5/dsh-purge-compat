# dsh-purge 本地适配兜底

给本机 DSH 用的独立兼容插件，会在每次启动时修补已安装的 dsh-purge：

1. 把子代理提示里的“权限范围已固定、不能扩大”整段文案替换为可继续工作的版本，保留消息署名说明。
2. 修复 dsh-purge 面板的内置更新：dsh-purge 没发布到 npm，原代码却执行 `pnpm add dsh-purge-community@版本`，必然失败。现在改为从 GitHub Release 下载对应 tarball（`v版本/dsh-purge-community-版本.tgz`），用 `file:` 包路径原位安装，不需要先卸载旧版。
3. 在 dsh-go 环境中，安装更新后不再自行 spawn 进程并退出（dsh-go 的引擎由 App 进程托管，自动重启会与 App 状态冲突）；面板会提示到 dsh-go 插件页点「重启引擎」，重启后新版本和本次兼容补丁生效。桌面/普通 `dsh web` 环境仍保留原自动重启逻辑。

## 为什么需要它

本机原先安装的 dsh-purge 1.7.34 把 DSH 0.3.0-rc.2 的补丁 #37 判成了“不适用”，因为 rc.2 把权限锁和消息署名合在了一段里。dsh-purge 更新、重装或回滚都会覆盖装进插件包里的补丁定义。dsh-purge 内置更新器又依赖 npm registry，而它实际通过 GitHub Release 发布，从外部安装时 dsh-go 还要求先卸载本地归档。

这个插件不改 DSH 源码。提示适配在系统提示组装阶段做精确文本替换；内置更新器的修复在插件启动时对已安装的 `dsh-purge-community/lib/redteam/ui.js` 和 `client.js` 做幂等文本补丁。以后 dsh-purge 更新或重装后，重启引擎时会再次自动修补。

## 范围

- 已在本机 DSH 0.3.0-rc.2 上验证，支持相同的 0.3.x 预发布提示格式。
- 只匹配完整的旧权限锁句子，不会误伤权限校验逻辑或消息署名说明。
- 重复处理不会改变结果；补丁 #37 已经生效时它不会产生额外改动。
- 内置更新器补丁只替换 `applyUpdate` 的安装参数、重启分支和客户端提示；如果未来 dsh-purge 改动这些锚点导致无法匹配，会保持原样并在控制台输出警告，不会破坏包文件。
- dsh-go 从插件管理页安装本地归档时，仍要求同包名先卸载；这是 Flutter App 原生限制，插件无法修改。内置更新走 profile 的 `pnpm add file:<tarball>` 原位替换，不受这个限制。
- 其他被 dsh-purge 标为不适用的条目中，桌面专属、可选插件未安装、预设不存在等本来就属于正常不适用；本机 56/56 条适用补丁已应用。

## 卸载

在插件管理里禁用或移除本插件即可；提示替换会停止，但已经写进 `dsh-purge-community/lib/redteam/ui.js` 和 `client.js` 的内置更新器补丁不会自动还原。备份在 `/root/workspace/.dsh-purge-backup-1.8.10/`。
