import os from 'node:os';
import path from 'node:path';

export function homeDir(): string {
  const override = process.env.FY_CLI_HOME;
  if (override && override.trim()) return path.resolve(override);
  return path.join(os.homedir(), '.fy-cli');
}

export function configPath(): string {
  return path.join(homeDir(), 'config.json');
}

export function catalogCachePath(): string {
  return path.join(homeDir(), 'cache', 'models.json');
}

export function probeCachePath(): string {
  return path.join(homeDir(), 'cache', 'probes.json');
}