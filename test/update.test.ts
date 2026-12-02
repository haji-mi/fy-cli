import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_REMOTE_META_URL,
  DEFAULT_UPDATE_TARBALL_URL,
  compareSemver,
  detectInstallLocation,
  fetchRemoteVersion,
  parseUpdateArgs,
  resolveNpmCommand,
  runSelfUpdate,
  type RunUpdateCommand,
} from '../src/update.js';
import { createIO } from '../src/ui.js';
import { jsonResponse, memoryStream } from './helpers.js';

function makeIo(isTTY = false) {
  const stdout = memoryStream();
  const stderr = memoryStream();
  return { io: createIO(stdout, stderr, isTTY), stdout, stderr };
}

describe('update helpers', () => {
  it('compares semantic versions accurately', () => {
    expect(compareSemver('0.7.0', '0.6.0')).toBe(1);
    expect(compareSemver('v0.10.0', '0.6.9')).toBe(1);
    expect(compareSemver('0.6.0', '0.6.0')).toBe(0);
    expect(compareSemver('0.6.0-beta.1', '0.6.0')).toBe(-1);
    expect(compareSemver('0.5.9', '0.6.0')).toBe(-1);
  });

  it('parses /update flags and Chinese aliases', () => {
    expect(parseUpdateArgs([])).toEqual({ checkOnly: false, force: false, yes: false, unknownArgs: [] });
    expect(parseUpdateArgs(['check', '-y'])).toEqual({
      checkOnly: true,
      force: false,
      yes: true,
      unknownArgs: [],
    });
    expect(parseUpdateArgs(['--force', 'auto'])).toEqual({
      checkOnly: false,
      force: true,
      yes: true,
      unknownArgs: [],
    });
    expect(parseUpdateArgs(['--bogus'])).toEqual({
      checkOnly: false,
      force: false,
      yes: false,
      unknownArgs: ['--bogus'],
    });
  });

  it('detects git checkout vs npm global install from entry script', () => {
    const repoRoot = path.resolve('/repo/fy-cli');
    const entry = path.join(repoRoot, 'dist', 'index.js');
    const gitLoc = detectInstallLocation(
      entry,
      (target) => target === path.join(repoRoot, 'package.json') || target === path.join(repoRoot, '.git'),
      (target) => target,
      () => JSON.stringify({ name: '@haji-mi/fy-ai-cli' }),
    );
    expect(gitLoc).toEqual({ mode: 'git', packageRoot: repoRoot });

    const npmLoc = detectInstallLocation(
      entry,
      (target) => target === path.join(repoRoot, 'package.json'),
      (target) => target,
      () => JSON.stringify({ name: '@haji-mi/fy-ai-cli' }),
    );
    expect(npmLoc).toEqual({ mode: 'npm', packageRoot: repoRoot });
  });

  it('resolves npm executable safely across Windows and Unix', () => {
    const winExec = resolveNpmCommand(['install', '-g'], {
      platform: 'win32',
      env: {},
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      exists: (p) => p.endsWith('npm-cli.js'),
    });
    expect(winExec.command).toBe('C:\\Program Files\\nodejs\\node.exe');
    expect(winExec.shell).toBe(false);
    expect(winExec.args[0]).toContain('npm-cli.js');

    const fallbackWin = resolveNpmCommand(['install', '-g'], {
      platform: 'win32',
      env: {},
      execPath: 'C:\\nodejs\\node.exe',
      exists: () => false,
    });
    expect(fallbackWin).toEqual({ command: 'npm.cmd', args: ['install', '-g'], shell: true });
  });

  it('fetches remote version from GitHub master and falls back to npm registry', async () => {
    const primary = await fetchRemoteVersion({
      fetchImpl: async (url) => {
        expect(url).toBe(DEFAULT_REMOTE_META_URL);
        return jsonResponse({ version: '0.7.0' });
      },
    });
    expect(primary).toEqual({ version: '0.7.0', source: 'GitHub master' });

    const fallback = await fetchRemoteVersion({
      fetchImpl: async (url) => {
        if (url === DEFAULT_REMOTE_META_URL) return jsonResponse({}, 503);
        return jsonResponse({ version: '0.6.5' });
      },
    });
    expect(fallback).toEqual({ version: '0.6.5', source: 'npm registry' });
  });
});

describe('runSelfUpdate', () => {
  it('checks version without modifying files in /update check mode', async () => {
    const { io, stderr } = makeIo();
    const runCommand = vi.fn();
    await runSelfUpdate({
      io,
      args: ['check'],
      currentVersion: '0.6.0',
      detectLocation: () => ({ mode: 'npm', packageRoot: null }),
      fetchImpl: async () => jsonResponse({ version: '0.7.0' }),
      runCommand,
    });
    expect(runCommand).not.toHaveBeenCalled();
    expect(stderr.text()).toContain('发现新版本：v0.7.0');
    expect(stderr.text()).toContain('/update');
  });

  it('skips reinstall when already up-to-date unless --force is given', async () => {
    const { io, stderr } = makeIo();
    const runCommand = vi.fn<RunUpdateCommand>(async () => ({ code: 0, stdout: '', stderr: '' }));
    await runSelfUpdate({
      io,
      currentVersion: '0.6.0',
      detectLocation: () => ({ mode: 'npm', packageRoot: null }),
      fetchImpl: async () => jsonResponse({ version: '0.6.0' }),
      runCommand,
    });
    expect(runCommand).not.toHaveBeenCalled();
    expect(stderr.text()).toContain('无需更新');

    await runSelfUpdate({
      io,
      args: ['--force', '-y'],
      currentVersion: '0.6.0',
      detectLocation: () => ({ mode: 'npm', packageRoot: null }),
      fetchImpl: async () => jsonResponse({ version: '0.6.0' }),
      runCommand,
    });
    expect(runCommand).toHaveBeenCalledWith(
      'npm',
      ['install', '-g', DEFAULT_UPDATE_TARBALL_URL, '--prefer-online', '--force'],
      expect.any(Object),
    );
  });

  it('auto-updates npm global install when newer version is confirmed and respects cancel', async () => {
    const { io, stderr } = makeIo(true);
    const runCommand = vi.fn<RunUpdateCommand>(async () => ({ code: 0, stdout: 'added 1 package', stderr: '' }));

    await runSelfUpdate({
      io,
      currentVersion: '0.6.0',
      detectLocation: () => ({ mode: 'npm', packageRoot: null }),
      fetchImpl: async () => jsonResponse({ version: '0.8.0' }),
      confirmUpdate: async () => false,
      runCommand,
    });
    expect(runCommand).not.toHaveBeenCalled();
    expect(stderr.text()).toContain('已取消更新');

    await runSelfUpdate({
      io,
      currentVersion: '0.6.0',
      detectLocation: () => ({ mode: 'npm', packageRoot: null }),
      fetchImpl: async () => jsonResponse({ version: '0.8.0' }),
      confirmUpdate: async () => true,
      runCommand,
    });
    expect(runCommand).toHaveBeenCalledOnce();
    expect(stderr.text()).toContain('更新成功！（v0.6.0 → v0.8.0）');
    expect(stderr.text()).toContain('/exit');
  });

  it('protects dirty git worktrees and updates clean git repos with pull + build', async () => {
    const { io, stderr } = makeIo();
    const calls: { cmd: string; args: string[] }[] = [];

    const dirtyRun: RunUpdateCommand = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'git' && args[0] === 'status') return { code: 0, stdout: ' M src/cli.ts\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };
    await runSelfUpdate({
      io,
      args: ['-y'],
      currentVersion: '0.6.0',
      detectLocation: () => ({ mode: 'git', packageRoot: '/repo/fy-cli' }),
      fetchImpl: async () => jsonResponse({ version: '0.7.0' }),
      runCommand: dirtyRun,
    });
    expect(calls).toEqual([{ cmd: 'git', args: ['status', '--porcelain'] }]);
    expect(stderr.text()).toContain('未提交修改');

    calls.length = 0;
    const cleanRun: RunUpdateCommand = async (cmd, args) => {
      calls.push({ cmd, args });
      return { code: 0, stdout: '', stderr: '' };
    };
    await runSelfUpdate({
      io,
      args: ['-y'],
      currentVersion: '0.6.0',
      detectLocation: () => ({ mode: 'git', packageRoot: '/repo/fy-cli' }),
      fetchImpl: async () => jsonResponse({ version: '0.7.0' }),
      runCommand: cleanRun,
    });
    expect(calls).toEqual([
      { cmd: 'git', args: ['status', '--porcelain'] },
      { cmd: 'git', args: ['pull', '--ff-only'] },
      { cmd: 'npm', args: ['run', 'build'] },
    ]);
    expect(stderr.text()).toContain('完成构建');
  });

  it('provides actionable permission hint when Unix npm install fails with EACCES', async () => {
    const { io } = makeIo();
    await expect(
      runSelfUpdate({
        io,
        args: ['-y'],
        platform: 'linux',
        currentVersion: '0.6.0',
        detectLocation: () => ({ mode: 'npm', packageRoot: null }),
        fetchImpl: async () => jsonResponse({ version: '0.7.0' }),
        runCommand: async () => ({ code: 1, stdout: '', stderr: 'npm ERR! Error: EACCES: permission denied' }),
      }),
    ).rejects.toMatchObject({
      code: 'network',
      hint: expect.stringContaining('sudo npm install -g'),
    });
  });
});
