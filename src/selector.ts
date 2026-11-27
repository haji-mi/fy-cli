import { confirm, search } from '@inquirer/prompts';
import { FyError } from './errors.js';
import { STATUS_LABELS, searchModels, type ModelCatalog, type ProbeRecord, type ProbeStore } from './models.js';
import type { NvidiaClient } from './nvidia.js';
import { probeModel } from './models.js';
import type { Preferences } from './config.js';
import { dim, info, paint, success, warn, type IO } from './ui.js';

export interface SelectorDeps {
  io: IO;
  client: NvidiaClient;
  catalog: ModelCatalog;
  probes: ProbeStore;
  prefs: Preferences;
  savePrefs: (prefs: Preferences) => Promise<void>;
  interactive: boolean;
}

export interface SelectOptions {
  refresh?: boolean;
  signal?: AbortSignal;
}

function describeRecord(record: ProbeRecord | null | undefined): string {
  if (!record) return STATUS_LABELS.unverified;
  const latency = record.latencyMs !== undefined ? ` · ${record.latencyMs}ms` : '';
  return `${STATUS_LABELS[record.status]}${latency}`;
}

export async function selectModel(deps: SelectorDeps, options: SelectOptions = {}): Promise<string | null> {
  if (!deps.interactive) {
    throw new FyError('config', '当前不是交互式终端，无法打开模型选择器', {
      hint: '用 -m <模型ID> 指定模型，或在终端里直接运行 fy。',
    });
  }

  dim(deps.io, options.refresh ? '正在刷新模型目录…' : '正在获取模型目录…');
  const snapshot = await deps.catalog.load({ refresh: options.refresh, signal: options.signal });
  if (snapshot.stale) warn(deps.io, '模型目录刷新失败，正在使用本地缓存（可能已过期）。');
  if (snapshot.models.length === 0) {
    throw new FyError('model', '模型目录为空', { hint: '确认账号可访问 NVIDIA Build，或稍后重试。' });
  }
  dim(deps.io, `共 ${snapshot.models.length} 个模型 · 缓存 ${Math.round((Date.now() - snapshot.fetchedAt) / 60000)} 分钟前`);

  const records = await deps.probes.all();
  let selected: string;
  try {
    selected = await search<string>({
      message: '搜索模型（可输入模型 ID 或提供方）',
      pageSize: 15,
      source: (term) =>
        searchModels(snapshot.models, term ?? '')
          .slice(0, 200)
          .map((model) => ({
            name: model.id,
            value: model.id,
            description: `${model.ownedBy ?? 'unknown'} · ${describeRecord(records[model.id])}`,
          })),
    });
  } catch {
    return null;
  }

  info(deps.io, `正在测试 ${selected} …`);
  const record = await probeModel(deps.client, selected, deps.prefs.targetLanguage, { signal: options.signal });
  await deps.probes.set(selected, record);

  if (record.status === 'verified') {
    success(deps.io, `${selected} 已验证可用（${record.latencyMs}ms）`);
  } else {
    warn(deps.io, `${selected} ${STATUS_LABELS[record.status]}${record.detail ? `：${record.detail}` : ''}`);
    let keep = false;
    try {
      keep = await confirm({ message: '仍要使用该模型吗？', default: false });
    } catch {
      return null;
    }
    if (!keep) return null;
  }

  deps.prefs.model = selected;
  await deps.savePrefs(deps.prefs);
  dim(deps.io, paint(deps.io, 'dim', '探测通过只代表基本可用，不代表翻译质量排名。'));
  return selected;
}

export async function retestCurrentModel(deps: SelectorDeps, signal?: AbortSignal): Promise<ProbeRecord | null> {
  const model = deps.prefs.model;
  if (!model) {
    warn(deps.io, '尚未选择模型，请先运行 /model。');
    return null;
  }
  info(deps.io, `正在测试 ${model} …`);
  const record = await probeModel(deps.client, model, deps.prefs.targetLanguage, { signal });
  await deps.probes.set(model, record);
  if (record.status === 'verified') success(deps.io, `${model} 已验证可用（${record.latencyMs}ms）`);
  else warn(deps.io, `${model} ${STATUS_LABELS[record.status]}${record.detail ? `：${record.detail}` : ''}`);
  return record;
}