import { spawn } from 'node:child_process';
import { FyError } from './errors.js';

export interface ClipboardAdapter {
  read: () => Promise<string>;
  write: (text: string) => Promise<void>;
}

function runClipboardCommand(
  command: string,
  args: string[],
  input?: string,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];

    child.stdout?.on('data', (chunk) => outChunks.push(Buffer.from(chunk)));
    child.stderr?.on('data', (chunk) => errChunks.push(Buffer.from(chunk)));
    child.on('error', (error) => reject(error));
    child.on('close', (code) => {
      const stdout = Buffer.concat(outChunks).toString('utf8');
      const stderr = Buffer.concat(errChunks).toString('utf8');
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr.trim() || `${command} exited with code ${code ?? 'unknown'}`));
    });

    if (input !== undefined) {
      child.stdin?.end(input, 'utf8');
    } else {
      child.stdin?.end();
    }
  });
}

async function tryCommands(
  candidates: readonly { cmd: string; args: string[] }[],
  input?: string,
): Promise<string> {
  let lastError: unknown;
  for (const { cmd, args } of candidates) {
    try {
      const result = await runClipboardCommand(cmd, args, input);
      return result.stdout;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('No clipboard command available');
}

export async function writeClipboard(text: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  try {
    if (platform === 'win32') {
      await tryCommands(
        [
          {
            cmd: 'powershell',
            args: [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; $text = [Console]::In.ReadToEnd(); Set-Clipboard -Value $text',
            ],
          },
          { cmd: 'clip', args: [] },
        ],
        text,
      );
      return;
    }
    if (platform === 'darwin') {
      await tryCommands([{ cmd: 'pbcopy', args: [] }], text);
      return;
    }
    await tryCommands(
      [
        { cmd: 'wl-copy', args: [] },
        { cmd: 'xclip', args: ['-selection', 'clipboard'] },
        { cmd: 'xsel', args: ['--clipboard', '--input'] },
      ],
      text,
    );
  } catch (error) {
    throw new FyError('config', '写入系统剪贴板失败', {
      hint:
        platform === 'linux'
          ? '请确认已安装 wl-copy（Wayland）或 xclip / xsel（X11）。'
          : '请确认当前终端环境允许访问系统剪贴板。',
      cause: error,
    });
  }
}

export async function readClipboard(platform: NodeJS.Platform = process.platform): Promise<string> {
  try {
    if (platform === 'win32') {
      return await tryCommands([
        {
          cmd: 'powershell',
          args: [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Clipboard -Raw',
          ],
        },
      ]);
    }
    if (platform === 'darwin') {
      return await tryCommands([{ cmd: 'pbpaste', args: [] }]);
    }
    return await tryCommands([
      { cmd: 'wl-paste', args: ['--no-newline'] },
      { cmd: 'xclip', args: ['-selection', 'clipboard', '-o'] },
      { cmd: 'xsel', args: ['--clipboard', '--output'] },
    ]);
  } catch (error) {
    throw new FyError('config', '读取系统剪贴板失败', {
      hint:
        platform === 'linux'
          ? '请确认已安装 wl-paste（Wayland）或 xclip / xsel（X11）。'
          : '请确认剪贴板中有文本内容，且当前环境允许访问系统剪贴板。',
      cause: error,
    });
  }
}
