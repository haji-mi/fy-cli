import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { confirm } from '@inquirer/prompts';
import { FyError } from './errors.js';
import type { FetchLike } from './openaiCompat.js';
import { dim, heading, info, startSpinner, success, warn, type IO } from './ui.js';
import { VERSION } from './version.js';

export const UPDATE_PACKAGE_NAME = '@haji-mi/fy-ai-cli';
export const DEFAULT_UPDATE_TARBALL_URL =
  'https://github.com/haji-mi/fy-cli/archive/refs/heads/master.tar.gz';
export const DEFAULT_REMOTE_META_URL =
  'https://raw.githubusercontent.com/haji-mi/fy-cli/master/package.json';
export const DEFAULT_NPM_LATEST_URL =
  'https://registry.npmjs.org/@haji-mi/fy-ai-cli/latest';

export interface CommandExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type RunUpdateCommand = (
  command: string,
  args: string[],
  options?: { cwd?: string; signal?: AbortSignal; timeoutMs?: number },
) => Promise<CommandExecResult>;

export interface InstallLocation {
  mode: 'git' | 'npm';
  packageRoot: string | null;
}

export interface RemoteVersionInfo {
  version: string;
  source: string;
}

export interface ParsedUpdateArgs {
  checkOnly: boolean;
  force: boolean;
  yes: boolean;
  unknownArgs: string[];
}

export interface SelfUpdateOptions {
  io: IO;
  args?: readonly string[];
  signal?: AbortSignal;
  currentVersion?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  fetchImpl?: FetchLike;
  runCommand?: RunUpdateCommand;
  confirmUpdate?: (message: string) => Promise<boolean>;
  detectLocation?: () => InstallLocation;
  timeoutMs?: number;
}

export function parseUpdateArgs(args: readonly string[] = []): ParsedUpdateArgs {
  let checkOnly = false;
  let force = false;
  let yes = false;
  const unknownArgs: string[] = [];

  for (const raw of args) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    if (token === 'check' || token === '--check' || token === '-c' || token === '检查') {
      checkOnly = true;
    } else if (token === '--force' || token === '-f' || token === 'force' || token === '强制') {
      force = true;
    } else if (
      token === '-y' ||
      token === '--yes' ||
      token === 'yes' ||
      token === 'auto' ||
      token === 'now' ||
      token === '立即'
    ) {
      yes = true;
    } else {
      unknownArgs.push(raw);
    }
  }

  return { checkOnly, force, yes, unknownArgs };
}

interface SemverParts {
  major: number;
  minor: number;
  patch: number;
  pre: string;
}

function parseSemver(raw: string): SemverParts | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ?? '',
  };
}

/**
 * Compares two semantic version strings. Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.trim().localeCompare(b.trim());
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre.localeCompare(pb.pre);
}

export function detectInstallLocation(
  entryScriptPath: string | undefined = process.argv[1],
  exists: (target: string) => boolean = existsSync,
  resolveRealPath: (target: string) => string = realpathSync,
  readText: (target: string) => string = (target) => readFileSync(target, 'utf8'),
): InstallLocation {
  if (!entryScriptPath) return { mode: 'npm', packageRoot: null };
  let resolved: string;
  try {
    resolved = resolveRealPath(entryScriptPath);
  } catch {
    resolved = path.resolve(entryScriptPath);
  }

  let dir = path.dirname(resolved);
  for (let depth = 0; depth < 6; depth += 1) {
    const pkgPath = path.join(dir, 'package.json');
    if (exists(pkgPath)) {
      try {
        const meta = JSON.parse(readText(pkgPath)) as { name?: unknown };
        if (meta?.name === UPDATE_PACKAGE_NAME) {
          const isGit = exists(path.join(dir, '.git'));
          return { mode: isGit ? 'git' : 'npm', packageRoot: dir };
        }
      } catch {
        // Keep walking up if package.json is unreadable
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return { mode: 'npm', packageRoot: null };
}

export function resolveNpmCommand(
  args: string[],
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    execPath?: string;
    exists?: (target: string) => boolean;
  } = {},
): { command: string; args: string[]; shell: boolean } {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  const exists = options.exists ?? existsSync;

  const npmExecPath = env.npm_execpath?.trim();
  if (npmExecPath && exists(npmExecPath)) {
    return { command: execPath, args: [npmExecPath, ...args], shell: false };
  }

  const nodeDir = path.dirname(execPath);
  const bundledNpmCli =
    platform === 'win32'
      ? path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
      : path.resolve(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (exists(bundledNpmCli)) {
    return { command: execPath, args: [bundledNpmCli, ...args], shell: false };
  }

  if (platform === 'win32') {
    return { command: 'npm.cmd', args, shell: true };
  }
  return { command: 'npm', args, shell: false };
}

export function defaultRunUpdateCommand(
  command: string,
  args: string[],
  options: { cwd?: string; signal?: AbortSignal; timeoutMs?: number; shell?: boolean } = {},
): Promise<CommandExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      windowsHide: true,
      shell: options.shell ?? false,
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;

    const timeoutMs = options.timeoutMs ?? 120_000;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new FyError('timeout', `命令执行超时（${Math.round(timeoutMs / 1000)}s）：${command} ${args.join(' ')}`));
    }, timeoutMs);
    timer.unref?.();

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      reject(new FyError('aborted', '已取消更新'));
    };
    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk) => outChunks.push(Buffer.from(chunk)));
    child.stderr?.on('data', (chunk) => errChunks.push(Buffer.from(chunk)));
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      reject(error);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
      });
    });
    child.stdin?.end();
  });
}

export async function fetchRemoteVersion(options: {
  fetchImpl?: FetchLike;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
} = {}): Promise<RemoteVersionInfo> {
  const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const env = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? 8000;
  const explicitMetaUrl = env.FY_UPDATE_META_URL?.trim();
  const candidates = explicitMetaUrl
    ? [{ url: explicitMetaUrl, source: explicitMetaUrl }]
    : [
        { url: DEFAULT_REMOTE_META_URL, source: 'GitHub master' },
        { url: DEFAULT_NPM_LATEST_URL, source: 'npm registry' },
      ];

  let lastError: unknown;
  for (const candidate of candidates) {
    if (options.signal?.aborted) throw new FyError('aborted', '已取消检查更新');
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    try {
      const response = await fetchImpl(candidate.url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      });
      if (!response.ok) {
        lastError = new Error(`HTTP ${response.status}`);
        continue;
      }
      const payload = (await response.json()) as { version?: unknown };
      if (typeof payload?.version === 'string' && payload.version.trim()) {
        return { version: payload.version.trim(), source: candidate.source };
      }
      lastError = new Error('远端元数据缺少 version 字段');
    } catch (error) {
      if (options.signal?.aborted) throw new FyError('aborted', '已取消检查更新', { cause: error });
      lastError = error;
    }
  }

  throw new FyError('network', '检查远端最新版本失败', {
    hint: `请检查网络连接或代理配置；也可手动执行：npm install -g ${DEFAULT_UPDATE_TARBALL_URL} --prefer-online --force`,
    cause: lastError,
  });
}

async function askConfirm(
  options: SelfUpdateOptions,
  message: string,
  defaultChoice = true,
): Promise<boolean> {
  if (options.confirmUpdate) return await options.confirmUpdate(message);
  if (!options.io.isTTY) return true;
  try {
    return await confirm({ message, default: defaultChoice });
  } catch {
    return false;
  }
}

function summarizeErrorOutput(res: CommandExecResult): string {
  const combined = `${res.stderr}\n${res.stdout}`.trim();
  if (!combined) return `退出码 ${res.code}`;
  const lines = combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.slice(-4).join(' | ');
}

export async function runSelfUpdate(options: SelfUpdateOptions): Promise<void> {
  const { io } = options;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const currentVersion = options.currentVersion ?? VERSION;
  const parsed = parseUpdateArgs(options.args);

  if (parsed.unknownArgs.length > 0) {
    warn(
      io,
      `未知更新参数：${parsed.unknownArgs.join(' ')}。可用：/update、/update check、/update --force、/update -y`,
    );
    return;
  }

  const location = (options.detectLocation ?? (() => detectInstallLocation()))();
  const tarballUrl = env.FY_UPDATE_URL?.trim() || DEFAULT_UPDATE_TARBALL_URL;
  const runCmd: RunUpdateCommand =
    options.runCommand ?? ((cmd, args, opts) => defaultRunUpdateCommand(cmd, args, opts));

  heading(io, 'fy-cli 更新');
  info(
    io,
    `当前版本：v${currentVersion} · 安装方式：${location.mode === 'git' ? `本地 Git 仓库（${location.packageRoot}）` : 'npm 全局包'}`,
  );

  const checkSpinner = startSpinner(io, '正在检查最新版本…');
  let remote: RemoteVersionInfo | null = null;
  try {
    remote = await fetchRemoteVersion({
      fetchImpl: options.fetchImpl,
      env,
      signal: options.signal,
    });
  } catch (error) {
    checkSpinner.stop();
    if (!parsed.force || parsed.checkOnly) throw error;
    warn(io, '无法获取远端版本号，因已指定 --force，将继续尝试强制更新。');
  } finally {
    checkSpinner.stop();
  }

  const cmp = remote ? compareSemver(remote.version, currentVersion) : 1;
  if (remote) {
    if (cmp > 0) {
      success(io, `发现新版本：v${remote.version}（来源：${remote.source}）`);
    } else {
      info(io, `远端版本：v${remote.version}（来源：${remote.source}），当前已是最新版本号。`);
    }
  }

  if (parsed.checkOnly) {
    if (cmp <= 0) {
      dim(io, '如需直接从 GitHub master 拉取最新提交重装，可输入 /update --force。');
    } else {
      dim(io, '输入 /update 即可开始自动更新。');
    }
    return;
  }

  if (remote && cmp <= 0 && !parsed.force) {
    dim(io, '无需更新。若需强制从 GitHub master 拉取最新提交重装，请输入 /update --force。');
    return;
  }

  if (location.mode === 'git' && location.packageRoot) {
    const statusRes = await runCmd('git', ['status', '--porcelain'], {
      cwd: location.packageRoot,
      signal: options.signal,
      timeoutMs: 15_000,
    });
    if (statusRes.code === 0 && statusRes.stdout.trim()) {
      warn(io, '检测到当前本地源码仓库存在未提交修改，为保护你的改动已跳过自动拉取。');
      dim(io, `可手动更新：cd "${location.packageRoot}" && git pull --ff-only && npm run build`);
      return;
    }
    if (!parsed.yes) {
      const ok = await askConfirm(
        options,
        `确认在本地仓库（${location.packageRoot}）执行 git pull --ff-only 并重新构建吗？`,
      );
      if (!ok) {
        dim(io, '已取消更新。');
        return;
      }
    }
    const pullSpinner = startSpinner(io, '正在拉取最新代码并重新构建…');
    try {
      const pullRes = await runCmd('git', ['pull', '--ff-only'], {
        cwd: location.packageRoot,
        signal: options.signal,
        timeoutMs: options.timeoutMs ?? 60_000,
      });
      if (pullRes.code !== 0) {
        throw new FyError('network', `git pull 失败：${summarizeErrorOutput(pullRes)}`, {
          hint: '请检查网络/代理或是否存在本地分支分歧。',
        });
      }
      const buildRes = options.runCommand
        ? await options.runCommand('npm', ['run', 'build'], {
            cwd: location.packageRoot,
            signal: options.signal,
            timeoutMs: options.timeoutMs ?? 120_000,
          })
        : await (() => {
            const npmBuild = resolveNpmCommand(['run', 'build'], { platform, env });
            return defaultRunUpdateCommand(npmBuild.command, npmBuild.args, {
              cwd: location.packageRoot,
              signal: options.signal,
              timeoutMs: options.timeoutMs ?? 120_000,
              shell: npmBuild.shell,
            });
          })();
      if (buildRes.code !== 0) {
        throw new FyError('api', `构建失败：${summarizeErrorOutput(buildRes)}`);
      }
    } finally {
      pullSpinner.stop();
    }
    success(io, '本地仓库已拉取最新代码并完成构建！');
    dim(io, '请退出当前会话（/exit）后重新运行 fy 以启用最新版本。');
    return;
  }

  if (!parsed.yes) {
    const label = remote && cmp > 0 ? `到 v${remote.version}` : '（从 GitHub master 强制重装）';
    const ok = await askConfirm(options, `确认立即自动更新 fy-cli${label}吗？`);
    if (!ok) {
      dim(io, '已取消更新。');
      return;
    }
  }

  const npmInstallArgs = ['install', '-g', tarballUrl, '--prefer-online', '--force'];
  const installSpinner = startSpinner(io, '正在下载并安装最新版本，请稍候…');
  let installRes: CommandExecResult;
  try {
    installRes = options.runCommand
      ? await options.runCommand('npm', npmInstallArgs, {
          signal: options.signal,
          timeoutMs: options.timeoutMs ?? 120_000,
        })
      : await (() => {
          const npmCmd = resolveNpmCommand(npmInstallArgs, { platform, env });
          return defaultRunUpdateCommand(npmCmd.command, npmCmd.args, {
            signal: options.signal,
            timeoutMs: options.timeoutMs ?? 120_000,
            shell: npmCmd.shell,
          });
        })();
  } finally {
    installSpinner.stop();
  }

  if (installRes.code !== 0) {
    const detail = summarizeErrorOutput(installRes);
    const permissionHint =
      platform !== 'win32' && /EACCES|permission denied/i.test(detail)
        ? `检测到全局目录权限不足，请手动执行：sudo npm install -g ${tarballUrl} --prefer-online --force`
        : `可尝试手动执行：npm install -g ${tarballUrl} --prefer-online --force`;
    throw new FyError('network', `自动更新失败：${detail}`, { hint: permissionHint });
  }

  success(
    io,
    remote ? `更新成功！（v${currentVersion} → v${remote.version}）` : '更新成功！已安装最新版本。',
  );
  dim(io, '提示：请先退出当前会话（输入 /exit），再重新运行 fy 即会加载新版本。');
}
