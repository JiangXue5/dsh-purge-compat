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

function atomicWrite(file, text) {
  const tmp = file + ".tmp-" + process.pid;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, file);
}

function patchUi(text, warn) {
  if (text.includes("// [dsh-purge-compat] dsh-go-managed-restart")) return text;
  let next = text;
  const helperAt = next.indexOf("/** 应用更新：装新版本");
  if (helperAt < 0) {
    warn("未找到 applyUpdate 注释锚点");
    return text;
  }
  if (!next.includes("function dshPurgeCompatDownload(")) {
    next = next.slice(0, helperAt) + HELPER + next.slice(helperAt);
  }
  if (!next.includes(SPEC_OLD)) {
    warn("未找到 updateApply 安装参数锚点，跳过");
    return text;
  }
  next = next.replace(SPEC_OLD, SPEC_NEW);
  if (!next.includes(RESTART_OLD)) {
    warn("未找到 updateApply 重启锚点，跳过");
    return text;
  }
  next = next.replace(RESTART_OLD, RESTART_NEW);
  if (next.includes(NOTE_OLD)) next = next.replace(NOTE_OLD, NOTE_NEW);
  else warn("未找到 updateApply 返回提示锚点");
  return next;
}

function patchClient(text, warn) {
  if (text.includes("r.restart && r.restart.manual")) return text;
  if (!text.includes(CLIENT_OLD)) {
    warn("未找到客户端更新提示锚点，跳过");
    return text;
  }
  return text.replace(CLIENT_OLD, CLIENT_NEW);
}

/** 对已安装的 dsh-purge 源文件做幂等补丁；不匹配则保持原样。 */
export function patchPurgePackage(purgeDir, warn = (msg) => console.warn("[dsh-purge-compat] " + msg)) {
  const uiFile = join(purgeDir, "lib", "redteam", "ui.js");
  const clientFile = join(purgeDir, "lib", "redteam", "client.js");
  if (!existsSync(uiFile) || !existsSync(clientFile)) {
    warn("未找到 dsh-purge 的 ui.js/client.js：" + purgeDir);
    return false;
  }
  const uiOld = readFileSync(uiFile, "utf8");
  const uiNew = patchUi(uiOld, warn);
  const clientOld = readFileSync(clientFile, "utf8");
  const clientNew = patchClient(clientOld, warn);
  if (uiNew !== uiOld) atomicWrite(uiFile, uiNew);
  if (clientNew !== clientOld) atomicWrite(clientFile, clientNew);
  return uiNew !== uiOld || clientNew !== clientOld;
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
  addProfile(join(home, "profiles", "web"));
  try {
    for (const entry of readdirSync(join(home, "profiles"), { withFileTypes: true })) {
      if (entry.isDirectory()) addProfile(join(home, "profiles", entry.name));
    }
  } catch {}
  return dirs;
}
