import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HELPER = `/** [dsh-purge-compat] 从 GitHub Release 下载更新 tarball，跟随重定向，最多 5 次。 */
function dshPurgeCompatDownload(url, redirects = 0) {
  return new Promise((resolveP) => {
    let settled = false
    const finish = (value) => { if (!settled) { settled = true; resolveP(value) } }
    try {
      const req = httpsRequest(url, { method: 'GET', headers: { 'user-agent': 'dsh-purge-compat-updater' } }, (res) => {
        const status = res.statusCode || 0
        if (status >= 300 && status < 400 && res.headers.location && redirects < 5) {
          res.resume()
          let next
          try { next = new URL(res.headers.location, url).toString() } catch (e) { finish({ ok: false, error: String(e && e.message || e) }); return }
          dshPurgeCompatDownload(next, redirects + 1).then(finish)
          return
        }
        if (status !== 200) {
          res.resume()
          finish({ ok: false, error: 'HTTP ' + status })
          return
        }
        const chunks = []
        let size = 0
        res.on('data', (chunk) => {
          size += chunk.length
          if (size > 64 * 1024 * 1024) {
            req.destroy(new Error('update tarball too large'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => finish({ ok: true, data: Buffer.concat(chunks) }))
        res.on('error', (e) => finish({ ok: false, error: String(e && e.message || e) }))
      })
      const timer = setTimeout(() => { try { req.destroy(new Error('timeout')) } catch {} }, 120000)
      req.on('close', () => clearTimeout(timer))
      req.on('error', (e) => finish({ ok: false, error: String(e && e.message || e) }))
      req.end()
    } catch (e) {
      finish({ ok: false, error: String(e && e.message || e) })
    }
  })
}

`;

const RELEASE_HELPER = `/** [dsh-purge-compat] 从 github.com/releases/latest 的 302 重定向取最新稳定 tag，不占用 GitHub API 配额。 */
function dshPurgeCompatLatestFromWeb(repo) {
  return new Promise((resolveP) => {
    let settled = false
    const finish = (value) => { if (!settled) { settled = true; resolveP(value) } }
    try {
      const req = httpsRequest('https://github.com/' + repo + '/releases/latest', {
        method: 'GET',
        headers: { 'user-agent': 'dsh-purge-compat-updater' },
      }, (res) => {
        res.resume()
        const status = res.statusCode || 0
        const loc = String(res.headers.location || '')
        const marker = '/releases/tag/'
        const at = loc.indexOf(marker)
        let tag = ''
        if (at >= 0) {
          try { tag = decodeURIComponent(loc.slice(at + marker.length).split(/[?#]/)[0]) } catch {}
        }
        if (status >= 300 && status < 400 && tag) {
          if (!/^v?\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)
            || /[-._](?:alpha|beta|rc|pre|preview|dev|snapshot|test)(?:[-._\\d]|$)/i.test(tag)) {
            finish({ ok: false, error: 'latest release tag is not a stable version: ' + tag })
            return
          }
          finish({ ok: true, latest: tag.replace(/^v/, ''), registry: 'github-web' })
          return
        }
        finish({ ok: false, error: 'HTTP ' + status })
      })
      const timer = setTimeout(() => { try { req.destroy(new Error('timeout')) } catch {} }, 15000)
      req.on('close', () => clearTimeout(timer))
      req.on('error', (e) => finish({ ok: false, error: String(e && e.message || e) }))
      req.end()
    } catch (e) {
      finish({ ok: false, error: String(e && e.message || e) })
    }
  })
}

`;

const SPEC_OLD = `  const pm = packageManagerOf(dir)
  const spec = targetVersion ? name + '@' + targetVersion : name
  const args = pm === 'pnpm' ? ['add', spec] : ['install', spec, '--save']`;

const SPEC_NEW = `  const pm = packageManagerOf(dir)
  let spec = targetVersion ? name + '@' + targetVersion : name
  // [dsh-purge-compat] github-release-updater
  if (targetVersion) {
    const ver = String(targetVersion).replace(/^v/, '')
    const repo = githubRepoOf(pluginIdentity(ctx).homepage) || 'kingcharleslzy-ai/dsh-purge'
    const url = 'https://github.com/' + repo + '/releases/download/v' + ver + '/' + name + '-' + ver + '.tgz'
    const download = await dshPurgeCompatDownload(url)
    if (!download.ok) return { ok: false, error: '下载更新包失败（' + url + '）：' + download.error }
    const importDir = join(dir, '.dsh-go-imports', 'purge-update-' + Date.now())
    mkdirSync(importDir, { recursive: true })
    const tarball = join(importDir, name + '-' + ver + '.tgz')
    writeFileSync(tarball, download.data)
    spec = 'file:' + tarball
  }
  const args = pm === 'pnpm' ? ['add', spec] : ['install', spec, '--save']`;

const RESTART_OLD = `  mkdirSync(root, { recursive: true })
  const logPath = join(root, 'update.log')
  const scriptPath = join(root, 'restart-dsh-web.sh')
  writeFileSync(scriptPath, restartScript(process.pid, port, command, rest, logPath, process.cwd()), { encoding: 'utf8', mode: 0o755 })
  const child = spawn(process.execPath, [scriptPath], { detached: true, stdio: 'ignore' })
  child.unref()
  /* 给浏览器留出收到响应的窗口，然后退出 —— 新进程由脚本按原命令行拉起 */
  setTimeout(() => { process.exit(0) }, 1200).unref()
  return {
    ok: true, installed: spec, packageManager: pm,
    restart: { script: scriptPath, log: logPath, port, command: [command].concat(rest).join(' '), pid: process.pid },
  }
}`;

const RESTART_NEW = `  mkdirSync(root, { recursive: true })
  const logPath = join(root, 'update.log')
  const scriptPath = join(root, 'restart-dsh-web.sh')
  writeFileSync(scriptPath, restartScript(process.pid, port, command, rest, logPath, process.cwd()), { encoding: 'utf8', mode: 0o755 })
  const restart = { script: scriptPath, log: logPath, port, command: [command].concat(rest).join(' '), pid: process.pid }
  // [dsh-purge-compat] dsh-go-managed-restart
  if (process.env.DSH_GO_RUNTIME_ROOT || existsSync('/opt/dsh-go')) {
    return { ok: true, installed: spec, packageManager: pm, updateVia: 'github-release', restart: Object.assign({ manual: true, required: true }, restart) }
  }
  const child = spawn(process.execPath, [scriptPath], { detached: true, stdio: 'ignore' })
  child.unref()
  /* 给浏览器留出收到响应的窗口，然后退出 —— 新进程由脚本按原命令行拉起 */
  setTimeout(() => { process.exit(0) }, 1200).unref()
  return { ok: true, installed: spec, packageManager: pm, updateVia: 'github-release', restart }
}`;

const NOTE_OLD = `    note: '已安装，正在重启当前宿主（页面会在几秒内断开，重启完成后刷新即可看到新版本）。重启日志：' + result.restart.log,`;

const NOTE_NEW = `    note: result.restart && result.restart.manual
      ? '已安装，但 dsh-go 由 App 托管引擎，未执行自动重启。请到 dsh-go 插件页点「重启引擎」或重连宿主后再查看新版本。'
      : '已安装，正在重启当前宿主（页面会在几秒内断开，重启完成后刷新即可看到新版本）。重启日志：' + result.restart.log,`;

const CLIENT_OLD = `          setMsg({ ok: '已安装 ' + (r.installed || '') + '，正在重启当前宿主…' })
          /* 重启会断开这个页面：倒计时提示用户稍后刷新 */
          setCountdown(6)
          const t = setInterval(() => {
            setCountdown((n) => {
              if (n <= 1) { clearInterval(t); window.location.reload(); return 0 }
              return n - 1
            })
          }, 1000)`;

const CLIENT_NEW = `          const manual = !!(r.restart && r.restart.manual)
          setMsg({ ok: manual
            ? '已安装 ' + (r.installed || '') + '。请到 dsh-go 插件页点「重启引擎」后再使用新版本。'
            : '已安装 ' + (r.installed || '') + '，正在重启当前宿主…' })
          if (!manual) {
            /* 重启会断开这个页面：倒计时提示用户稍后刷新 */
            setCountdown(6)
            const t = setInterval(() => {
              setCountdown((n) => {
                if (n <= 1) { clearInterval(t); window.location.reload(); return 0 }
                return n - 1
              })
            }, 1000)
          }`;

// 浏览器实际加载的是构建产物根目录 client.js（id: dsh-purge-community，字符串是转义后的
// unicode），lib/redteam/client.js 只是构建源片段。两个文件都做同一处手动重启适配。
const ROOT_CLIENT_OLD = `          setMsg({
            ok: "\\u5DF2\\u5B89\\u88C5 " + (r.installed || "") + "\\uFF0C\\u6B63\\u5728\\u91CD\\u542F\\u5F53\\u524D\\u5BBF\\u4E3B\\u2026"
          });
          setCountdown(6);
          clearCountdown();
          countdownRef.current = setInterval(() => {
            setCountdown((n) => {
              if (n <= 1) {
                clearCountdown();
                window.location.reload();
                return 0;
              }
              return n - 1;
            });
          }, 1e3);`;

const ROOT_CLIENT_NEW = `          const manual = !!(r.restart && r.restart.manual);
          setMsg({
            ok: manual
              ? "已安装 " + (r.installed || "") + "。请到 dsh-go 插件页点「重启引擎」后再使用新版本。"
              : "已安装 " + (r.installed || "") + "，正在重启当前宿主…"
          });
          if (!manual) {
            setCountdown(6);
            clearCountdown();
            countdownRef.current = setInterval(() => {
              setCountdown((n) => {
                if (n <= 1) {
                  clearCountdown();
                  window.location.reload();
                  return 0;
                }
                return n - 1;
              });
            }, 1e3);
          }`;

// 新版「状态 → 维护」更新完成后会提示点「重启」，dsh-go 下由 App 托管引擎，
// 这里把提示改成让用户到 dsh-go 插件页重启，避免误导为客户端会自动重开。
const RESTART_OFFICIAL_ZH_OLD = '"restart.official.body": "\\u8865\\u4E01\\u5DF2\\u5199\\u5165\\u3002\\u70B9\\u91CD\\u542F\\u540E\\u5BA2\\u6237\\u7AEF\\u4F1A\\u81EA\\u5DF1\\u91CD\\u65B0\\u6253\\u5F00\\u3002",';
const RESTART_OFFICIAL_ZH_NEW = '"restart.official.body": "更新已写入。dsh-go 不会自动重启；请到 dsh-go 插件页点「重启引擎」后再使用新版本。",';
const RESTART_OFFICIAL_EN_OLD = '"restart.official.body": "Patches are written. Click Restart and the client opens again by itself.",';
const RESTART_OFFICIAL_EN_NEW = '"restart.official.body": "The update is written. dsh-go will not restart by itself; open the dsh-go plugin page and choose Restart engine before using the new version.",';

// dsh-go 下所有 dsh-purge 的宿主重启请求都交给 App 的「重启引擎」，不要 spawn 独立进程。
const WEB_RESTART_GUARD_OLD = `export function webRestartDeferral(ctx) {
  const unavailable = {`;

const WEB_RESTART_GUARD_NEW = `export function webRestartDeferral(ctx) {
  // [dsh-purge-compat] dsh-go-managed-restart-guard
  if (process.env.DSH_GO_RUNTIME_ROOT || process.env.DSH_APP_SIWC_SOCKET_SECRET) {
    return {
      ok: true,
      restarting: false,
      deferred: true,
      manualQuit: true,
      reason: 'dsh-go-managed-restart',
      note: 'dsh-go 由 App 托管引擎，未执行自动重启。请到 dsh-go 插件页点「重启引擎」使改动生效。',
      error: 'dsh-go 由 App 托管引擎，已取消自动重启。请到 dsh-go 插件页点「重启引擎」使改动生效。',
    };
  }
  const unavailable = {`;

// dsh-go 下卸载不能 spawn 独立的 dsh web 进程；就地清理残留文件，让 App 重启引擎。
const CLEANUP_RESTART_OLD = `export function scheduleCleanupRestart({ request, restartArgv: argv, cleanup = [] } = {}) {
  const src = fileURLToPath(new URL("./uninstall-restart.js", import.meta.url));`;

const CLEANUP_RESTART_NEW = `export function scheduleCleanupRestart({ request, restartArgv: argv, cleanup = [] } = {}) {
  // [dsh-purge-compat] dsh-go-cleanup-without-restart
  if (process.env.DSH_GO_RUNTIME_ROOT || process.env.DSH_APP_SIWC_SOCKET_SECRET) {
    for (const dir of cleanup) {
      if (!dir) continue;
      try {
        if (fs.lstatSync(dir).isSymbolicLink()) fs.unlinkSync(dir);
        else fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
    return { cleanupOnly: true, restarting: false };
  }
  const src = fileURLToPath(new URL("./uninstall-restart.js", import.meta.url));`;

const UNINSTALL_FULLAPP_OLD = 'fullApp: hostctl.currentSurface() === "desktop",';
const UNINSTALL_FULLAPP_NEW = 'fullApp: hostctl.currentSurface() === "desktop" || Boolean(process.env.DSH_GO_RUNTIME_ROOT || process.env.DSH_APP_SIWC_SOCKET_SECRET), // [dsh-purge-compat] dsh-go-uninstall-fullapp';
const UNINSTALL_NOTE_OLD = "note: result.ok ? hostctl.restartNote() : undefined,";
const UNINSTALL_NOTE_NEW = "note: result.ok ? ((process.env.DSH_GO_RUNTIME_ROOT || process.env.DSH_APP_SIWC_SOCKET_SECRET) ? '已卸载并还原。dsh-go 由 App 托管引擎，未执行自动重启；请到 dsh-go 插件页点「重启引擎」。' : hostctl.restartNote()) : undefined, // [dsh-purge-compat] dsh-go-uninstall-note";
const UNINSTALL_NOTE_OLD_V2 = `...(result.ok ? {note:hostctl.restartNote()} : {error:result.errors.join("\\n")}),`;
const UNINSTALL_NOTE_NEW_V2 = `...(result.ok ? {note: ((process.env.DSH_GO_RUNTIME_ROOT || process.env.DSH_APP_SIWC_SOCKET_SECRET) ? '已卸载并还原。dsh-go 由 App 托管引擎，未执行自动重启；请到 dsh-go 插件页点「重启引擎」。' : hostctl.restartNote())} : {error:result.errors.join("\\n")}), // [dsh-purge-compat] dsh-go-uninstall-note`;

// dsh-go 的 root 桥等插件会在 profile 的 node_modules 内创建 Unix socket；
// 更新前的依赖快照只应备份包文件，不能因为运行时 socket 阻断安装。
const ROLLBACK_SPECIAL_OLD = `} else throw Error('依赖目录含不支持的特殊文件');`;
const ROLLBACK_SPECIAL_NEW = `} else if (stat.isSocket()) {
    // [dsh-purge-compat] skip-runtime-socket-in-dependency-backup
  } else throw Error('依赖目录含不支持的特殊文件');`;

// dsh-purge 1.8.13 的 `npm view dsh-purge-community version` 会拿到 npm 上的占位包
// `0.0.0-stage`，导致面板把本机版本误判成"比 registry 还新"，永远不会走 GitHub 兜底。
// 以 GitHub Tag 为权威版本源，并在 npm 兜底路径过滤占位/非法版本。
const CHECK_OLD = `async function checkLatest(ctx, dir, name) {
  const pkg = pluginIdentity(ctx)
  const pm = packageManagerOf(dir)`;

const CHECK_NEW = `async function checkLatest(ctx, dir, name) {
  const pkg = pluginIdentity(ctx)
  // [dsh-purge-compat] prefer-github-release
  const ghPreferred = await checkLatestFromGithub(pkg.homepage)
  if (ghPreferred.ok) return ghPreferred
  const pm = packageManagerOf(dir)`;

// 1.8.16 更新后 GitHub API 容易被共享出口 IP 限流（403），而 npm 上的同名占位包
// 0.0.0-stage 又不可信。再用 github.com/releases/latest 的 302 Location 做一次免配额检查。
const CHECK_NEW_V2 = `async function checkLatest(ctx, dir, name) {
  const pkg = pluginIdentity(ctx)
  // [dsh-purge-compat] prefer-github-web-release
  const ghWeb = await dshPurgeCompatLatestFromWeb(githubRepoOf(pkg.homepage))
  if (ghWeb.ok) return ghWeb
  const ghPreferred = await checkLatestFromGithub(pkg.homepage)
  if (ghPreferred.ok) return ghPreferred
  const pm = packageManagerOf(dir)`;

const NPM_LATEST_OLD = `    if (latest) return { ok: true, latest, registry: pm }`;

const NPM_LATEST_NEW = `    // [dsh-purge-compat] npm-latest-guard
    if (latest && /^v?\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$/.test(latest) && !/^v?0\\.0\\.0(?:$|[-.])/.test(latest)) return { ok: true, latest, registry: pm }`;

function atomicWrite(file, text) {
  const tmp = file + ".tmp-" + process.pid;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, file);
}

function patchUi(text, warn) {
  let next = text;
  if (!next.includes("function dshPurgeCompatDownload(")) {
    const helperAt = next.indexOf("/** 应用更新：装新版本");
    if (helperAt < 0) warn("未找到 applyUpdate 注释锚点，跳过下载助手注入");
    else next = next.slice(0, helperAt) + HELPER + next.slice(helperAt);
  }
  if (!next.includes("function dshPurgeCompatLatestFromWeb(")) {
    const helperAt = next.indexOf("/** 应用更新：装新版本");
    if (helperAt < 0) warn("未找到 applyUpdate 注释锚点，跳过最新版本助手注入");
    else next = next.slice(0, helperAt) + RELEASE_HELPER + next.slice(helperAt);
  }
  if (!next.includes("[dsh-purge-compat] github-release-updater")) {
    if (next.includes(SPEC_OLD)) next = next.replace(SPEC_OLD, SPEC_NEW);
    else warn("未找到 updateApply 安装参数锚点，跳过");
  }
  if (!next.includes("[dsh-purge-compat] dsh-go-managed-restart")) {
    if (next.includes(RESTART_OLD)) next = next.replace(RESTART_OLD, RESTART_NEW);
    else warn("未找到 updateApply 重启锚点，跳过");
  }
  if (!next.includes("dsh-go 由 App 托管引擎")) {
    if (next.includes(NOTE_OLD)) next = next.replace(NOTE_OLD, NOTE_NEW);
    else warn("未找到 updateApply 返回提示锚点，跳过");
  }
  if (!next.includes("[dsh-purge-compat] prefer-github-web-release")) {
    if (next.includes(CHECK_NEW)) next = next.replace(CHECK_NEW, CHECK_NEW_V2);
    else if (next.includes(CHECK_OLD)) next = next.replace(CHECK_OLD, CHECK_NEW_V2);
    else warn("未找到 checkLatest 版本检查锚点，跳过 GitHub 优先补丁");
  }
  if (!next.includes("[dsh-purge-compat] npm-latest-guard")) {
    if (next.includes(NPM_LATEST_OLD)) next = next.replace(NPM_LATEST_OLD, NPM_LATEST_NEW);
    else warn("未找到 npm 占位版本过滤锚点，跳过");
  }
  return next;
}

function patchClient(text, warn, label = "client") {
  if (text.includes("r.restart && r.restart.manual")) return text;
  if (text.includes(CLIENT_OLD)) return text.replace(CLIENT_OLD, CLIENT_NEW);
  if (text.includes(ROOT_CLIENT_OLD)) return text.replace(ROOT_CLIENT_OLD, ROOT_CLIENT_NEW);
  warn("未找到客户端更新提示锚点，跳过（" + label + "）");
  return text;
}

function patchRootClient(text, warn) {
  let next = patchClient(text, warn, "client.js");
  for (const [oldText, newText] of [
    [RESTART_OFFICIAL_ZH_OLD, RESTART_OFFICIAL_ZH_NEW],
    [RESTART_OFFICIAL_EN_OLD, RESTART_OFFICIAL_EN_NEW],
  ]) {
    if (next.includes(oldText)) next = next.split(oldText).join(newText);
  }
  if (!next.includes(RESTART_OFFICIAL_ZH_NEW) && !next.includes(RESTART_OFFICIAL_EN_NEW)) {
    warn("未找到维护更新的重启提示锚点，跳过（client.js）");
  }
  return next;
}

function patchWebRestartGuard(text, warn) {
  if (text.includes("[dsh-purge-compat] dsh-go-managed-restart-guard")) return text;
  if (text.includes(WEB_RESTART_GUARD_OLD)) return text.replace(WEB_RESTART_GUARD_OLD, WEB_RESTART_GUARD_NEW);
  warn("未找到 webRestartDeferral 锚点，跳过 dsh-go 重启保护");
  return text;
}

function patchWebCleanupRestart(text, warn) {
  if (text.includes("[dsh-purge-compat] dsh-go-cleanup-without-restart")) return text;
  if (text.includes(CLEANUP_RESTART_OLD)) return text.replace(CLEANUP_RESTART_OLD, CLEANUP_RESTART_NEW);
  warn("未找到 scheduleCleanupRestart 锚点，跳过 dsh-go 卸载清理保护");
  return text;
}

function patchUninstallRoute(text, warn) {
  let next = text;
  if (!next.includes("[dsh-purge-compat] dsh-go-uninstall-fullapp")) {
    if (next.includes(UNINSTALL_FULLAPP_OLD)) next = next.replace(UNINSTALL_FULLAPP_OLD, UNINSTALL_FULLAPP_NEW);
    else warn("未找到卸载路由 fullApp 锚点，跳过 dsh-go 卸载提示");
  }
  if (!next.includes("[dsh-purge-compat] dsh-go-uninstall-note")) {
    if (next.includes(UNINSTALL_NOTE_OLD)) next = next.replace(UNINSTALL_NOTE_OLD, UNINSTALL_NOTE_NEW);
    else if (next.includes(UNINSTALL_NOTE_OLD_V2)) next = next.replace(UNINSTALL_NOTE_OLD_V2, UNINSTALL_NOTE_NEW_V2);
    else warn("未找到卸载路由 note 锚点，跳过 dsh-go 卸载提示");
  }
  return next;
}

function patchRollbackBackup(text, warn) {
  if (text.includes("[dsh-purge-compat] skip-runtime-socket-in-dependency-backup")) return text;
  if (text.includes(ROLLBACK_SPECIAL_OLD)) return text.replace(ROLLBACK_SPECIAL_OLD, ROLLBACK_SPECIAL_NEW);
  warn("未找到 rollback-transaction 依赖备份特殊文件锚点，跳过 socket 备份兼容");
  return text;
}

/** 对已安装的 dsh-purge 源文件做幂等补丁；不匹配则保持原样。 */
export function patchPurgePackage(purgeDir, warn = (msg) => console.warn("[dsh-purge-compat] " + msg)) {
  const uiFile = join(purgeDir, "lib", "redteam", "ui.js");
  const clientFile = join(purgeDir, "lib", "redteam", "client.js");
  const rootClientFile = join(purgeDir, "client.js");
  const guardFile = join(purgeDir, "lib", "web-restart-guard.mjs");
  const webFile = join(purgeDir, "lib", "web.js");
  const indexFile = join(purgeDir, "lib", "index.js");
  const rollbackFile = join(purgeDir, "lib", "rollback-transaction.js");
  if (!existsSync(uiFile) || !existsSync(clientFile)) {
    warn("未找到 dsh-purge 的 ui.js/client.js：" + purgeDir);
    return false;
  }
  const uiOld = readFileSync(uiFile, "utf8");
  const uiNew = patchUi(uiOld, warn);
  const clientOld = readFileSync(clientFile, "utf8");
  const clientNew = patchClient(clientOld, warn, "lib/redteam/client.js");
  const rootClientOld = existsSync(rootClientFile) ? readFileSync(rootClientFile, "utf8") : null;
  const rootClientNew = rootClientOld === null ? null : patchRootClient(rootClientOld, warn);
  const guardOld = existsSync(guardFile) ? readFileSync(guardFile, "utf8") : null;
  const guardNew = guardOld === null ? null : patchWebRestartGuard(guardOld, warn);
  const webOld = existsSync(webFile) ? readFileSync(webFile, "utf8") : null;
  const webNew = webOld === null ? null : patchWebCleanupRestart(webOld, warn);
  const indexOld = existsSync(indexFile) ? readFileSync(indexFile, "utf8") : null;
  const indexNew = indexOld === null ? null : patchUninstallRoute(indexOld, warn);
  const rollbackOld = existsSync(rollbackFile) ? readFileSync(rollbackFile, "utf8") : null;
  const rollbackNew = rollbackOld === null ? null : patchRollbackBackup(rollbackOld, warn);
  if (uiNew !== uiOld) atomicWrite(uiFile, uiNew);
  if (clientNew !== clientOld) atomicWrite(clientFile, clientNew);
  if (rootClientOld === null) warn("未找到 dsh-purge 的根目录 client.js：" + purgeDir);
  else if (rootClientNew !== rootClientOld) atomicWrite(rootClientFile, rootClientNew);
  if (guardOld === null) warn("未找到 dsh-purge 的 lib/web-restart-guard.mjs：" + purgeDir);
  else if (guardNew !== guardOld) atomicWrite(guardFile, guardNew);
  if (webOld === null) warn("未找到 dsh-purge 的 lib/web.js：" + purgeDir);
  else if (webNew !== webOld) atomicWrite(webFile, webNew);
  if (indexOld === null) warn("未找到 dsh-purge 的 lib/index.js：" + purgeDir);
  else if (indexNew !== indexOld) atomicWrite(indexFile, indexNew);
  if (rollbackOld === null) warn("未找到 dsh-purge 的 lib/rollback-transaction.js：" + purgeDir);
  else if (rollbackNew !== rollbackOld) atomicWrite(rollbackFile, rollbackNew);
  return uiNew !== uiOld || clientNew !== clientOld || rootClientNew !== rootClientOld || guardNew !== guardOld || webNew !== webOld || indexNew !== indexOld || rollbackNew !== rollbackOld;
}

/** 按 profile 路径或 $DSH_HOME/profiles 查找已安装的 dsh-purge-community。 */
export function findPurgePackageDirs(ctx) {
  const dirs = [];
  const addProfile = (profile) => {
    if (!profile) return;
    const dir = join(profile, "node_modules", "dsh-purge-community");
    if (existsSync(join(dir, "package.json")) && !dirs.includes(dir)) dirs.push(dir);
  };
  try {
    const raw = ctx && typeof ctx.baseUrl === "string" ? ctx.baseUrl : "";
    if (raw) addProfile(raw.startsWith("file:") ? fileURLToPath(raw) : raw);
  } catch {}
  const home = process.env.DSH_HOME || join(homedir(), ".dsh");
  addProfile(process.env.DSH_PROFILE_DIR);
  addProfile(join(home, "profiles", "web"));
  try {
    for (const entry of readdirSync(join(home, "profiles"), { withFileTypes: true })) {
      if (entry.isDirectory()) addProfile(join(home, "profiles", entry.name));
    }
  } catch {}
  return dirs;
}
