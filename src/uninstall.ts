import { clearPersistedState } from './config.js';
import { dim, heading, info, success, type IO } from './ui.js';

export const PACKAGE_NAME = '@haji-mi/fy-ai-cli';

export function uninstallLines(platform: NodeJS.Platform = process.platform): string[] {
  const isWin = platform === 'win32';
  return [
    '1. 卸载全局命令行工具（在终端执行）：',
    `   npm uninstall -g ${PACKAGE_NAME}`,
    '',
    '2. 清理本地残留目录（如曾使用旧版本缓存）：',
    isWin
      ? '   Remove-Item -Recurse -Force "$HOME\\.fy-cli" -ErrorAction SilentlyContinue'
      : '   rm -rf ~/.fy-cli',
    '',
    '3. 如曾配置永久环境变量，按需移除：',
    isWin
      ? '   在「系统属性 → 环境变量」或 PowerShell 删除 FY_API_KEY / FY_BASE_URL / FY_PROVIDER / NVIDIA_API_KEY 等变量，然后重开终端。'
      : '   从 ~/.zshrc 或 ~/.bashrc 中删除对应的 export FY_API_KEY / NVIDIA_API_KEY 行，然后重新加载终端。',
    '',
    '4. 验证卸载完成：',
    '   fy --version   （提示找不到命令即已彻底卸载）',
  ];
}

export async function printUninstallGuide(
  io: IO,
  options: { cleanCache?: boolean; platform?: NodeJS.Platform } = {},
): Promise<void> {
  heading(io, 'fy-cli 卸载指南');
  if (options.cleanCache) {
    await clearPersistedState();
    success(io, '已清理本地遗留缓存文件（~/.fy-cli）。');
    info(io, '');
  }
  for (const line of uninstallLines(options.platform)) {
    info(io, line);
  }
  info(io, '');
  dim(io, '说明：本工具不会在系统注册表或开机启动项写入任何残留。');
}
