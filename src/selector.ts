import { search } from '@inquirer/prompts';
import { FyError } from './errors.js';
import {
  STATUS_LABELS,
  discoverReachableModels,
  probeModel,
  searchModels,
  type DiscoveryResult,
  type ModelCatalog,
  type ProbeRecord,
  type ProbeStore,
} from './models.js';
import type { ModelClient, ModelInfo } from './nvidia.js';
import type { Preferences } from './config.js';
import { dim, info, paint, success, warn, type IO } from './ui.js';

export interface SelectorDeps {
  io: IO;
  client: ModelClient;
  probeClient?: ModelClient;
  catalog: ModelCatalog;
  probes: ProbeStore;
  prefs: Preferences;
  savePrefs: (prefs: Preferences) => Promise<void>;
  interactive: boolean;
  probeConcurrency?: number;
  probeTimeoutMs?: number;
  promptSearch?: (models: readonly ModelInfo[], records: Record<string, ProbeRecord>) => Promise<string | null>;
}

export interface SelectOptions {
  refresh?: boolean;
  signal?: AbortSignal;
}

export interface ProbeAllOptions {
  signal?: AbortSignal;
  extraModels?: readonly string[];
  models?: readonly ModelInfo[];
  maxCandidates?: number;
  silent?: boolean;
}

function describeRecord(record: ProbeRecord | null | undefined): string {
  if (!record) return STATUS_LABELS.unverified;
  const latency = record.latencyMs !== undefined ? ` · ${record.latencyMs}ms` : '';
  return `${STATUS_LABELS[record.status]}${latency}`;
}

function sortByLatency(models: readonly ModelInfo[], records: Record<string, ProbeRecord>): ModelInfo[] {
  return [...models].sort((a, b) => {
    const latencyA = records[a.id]?.latencyMs ?? Number.MAX_SAFE_INTEGER;
    const latencyB = records[b.id]?.latencyMs ?? Number.MAX_SAFE_INTEGER;
    return latencyA - latencyB || a.id.localeCompare(b.id);
  });
}

export async function probeAndFilterModels(
  deps: SelectorDeps,
  options: ProbeAllOptions = {},
): Promise<DiscoveryResult> {
  const client = deps.probeClient ?? deps.client;
  const silent = options.silent ?? false;
  if (!silent) dim(deps.io, '正在拉取并检测模型连通性…');

  let wroteInlineProgress = false;
  const clearInlineProgress = (): void => {
    if (!wroteInlineProgress) return;
    deps.io.stderr.write('\r\x1b[K');
    wroteInlineProgress = false;
  };

  const secondaryTargetLanguage =
    deps.prefs.autoPair && deps.prefs.autoPair[1] !== deps.prefs.targetLanguage
      ? deps.prefs.autoPair[1]
      : undefined;

  let result: DiscoveryResult;
  try {
    result = await discoverReachableModels(client, deps.prefs.targetLanguage, {
      concurrency: deps.probeConcurrency,
      timeoutMs: deps.probeTimeoutMs,
      signal: options.signal,
      extraModels: options.extraModels,
      models: options.models,
      maxCandidates: options.maxCandidates,
      secondaryTargetLanguage,
      onProgress: (progress) => {
        if (silent || !deps.io.isTTY || progress.total <= 1) return;
        deps.io.stderr.write(
          `\r\x1b[K${paint(deps.io, 'dim', `检测模型连通性：${progress.completed}/${progress.total}（已连通 ${progress.reachableCount}）`)}`,
        );
        wroteInlineProgress = true;
      },
    });
  } finally {
    clearInlineProgress();
  }

  const reachableModels = result.reachable.map((entry) => entry.model);
  const reachableRecords: Record<string, ProbeRecord> = {};
  for (const entry of result.reachable) {
    reachableRecords[entry.model.id] = entry.record;
  }

  deps.catalog.setModels(reachableModels, result.fetchedAt);
  await deps.probes.replaceAll(reachableRecords);

  if (!silent) {
    const notes: string[] = [];
    if (result.skippedNonChatCount > 0) notes.push(`已跳过 ${result.skippedNonChatCount} 个非对话模型`);
    if (result.cappedCount > 0) notes.push(`其余 ${result.cappedCount} 个可用 /model refresh 全量探测`);
    const noteText = notes.length > 0 ? `（${notes.join('，')}）` : '';

    if (result.reachable.length > 0) {
      if (result.total === 1) {
        const only = result.reachable[0];
        const latency = only?.record.latencyMs !== undefined ? `（${only.record.latencyMs}ms）` : '';
        success(deps.io, `模型连通性正常：${only?.model.id ?? ''}${latency}${noteText}`);
      } else {
        success(
          deps.io,
          `连通性检测完成：共 ${result.total} 个模型，保留 ${result.reachable.length} 个可连通模型${noteText}`,
        );
      }
    } else {
      warn(deps.io, `连通性检测完成：共 ${result.total} 个模型，0 个可连通${noteText}`);
    }
  }

  return result;
}

export async function selectModel(deps: SelectorDeps, options: SelectOptions = {}): Promise<string | null> {
  if (!deps.interactive) {
    throw new FyError('config', '当前不是交互式终端，无法打开模型选择器', {
      hint: '用 -m <模型ID> 指定模型，或在终端里直接运行 fy。',
    });
  }

  if (options.refresh || deps.catalog.current().length === 0) {
    await probeAndFilterModels(deps, { signal: options.signal });
  }

  const models = deps.catalog.current();
  if (models.length === 0) {
    throw new FyError('model', '当前没有可连通的模型', {
      hint: '运行 /model refresh 重新检测模型连通性，或检查网络与密钥配置。',
    });
  }

  const records = await deps.probes.all();
  const ordered = sortByLatency(models, records);
  dim(deps.io, `当前会话保留 ${ordered.length} 个可连通模型（按延迟从低到高排序）`);

  let selected: string | null;
  if (deps.promptSearch) {
    selected = await deps.promptSearch(ordered, records);
  } else {
    try {
      selected = await search<string>({
        message: '选择本次会话可连通模型（可输入模型 ID 或提供方筛选）',
        pageSize: 15,
        source: (term) => {
          const filtered = term && term.trim() ? searchModels(ordered, term) : ordered;
          return filtered.slice(0, 200).map((model) => ({
            name: model.id,
            value: model.id,
            description: `${model.ownedBy ?? 'unknown'} · ${describeRecord(records[model.id])}`,
          }));
        },
      });
    } catch {
      return null;
    }
  }

  if (!selected) return null;

  deps.prefs.model = selected;
  await deps.savePrefs(deps.prefs);
  const record = records[selected];
  const latency = record?.latencyMs !== undefined ? `（${record.latencyMs}ms）` : '';
  success(deps.io, `已切换模型：${selected}${latency}`);
  dim(deps.io, paint(deps.io, 'dim', '列表中仅包含本次启动/刷新时验证可连通的模型。'));
  return selected;
}

export async function retestCurrentModel(deps: SelectorDeps, signal?: AbortSignal): Promise<ProbeRecord | null> {
  const model = deps.prefs.model;
  if (!model) {
    warn(deps.io, '尚未选择模型，请先运行 /model。');
    return null;
  }
  info(deps.io, `正在测试 ${model} …`);
  const record = await probeModel(deps.probeClient ?? deps.client, model, deps.prefs.targetLanguage, {
    signal,
    timeoutMs: deps.probeTimeoutMs,
  });

  if (record.status === 'verified') {
    await deps.probes.set(model, record);
    if (!deps.catalog.current().some((entry) => entry.id === model)) {
      deps.catalog.setModels([...deps.catalog.current(), { id: model, ownedBy: null }]);
    }
    success(deps.io, `${model} 连通正常（${record.latencyMs}ms）`);
    return record;
  }

  deps.catalog.removeModel(model);
  await deps.probes.delete(model);
  warn(
    deps.io,
    `${model} ${STATUS_LABELS[record.status]}${record.detail ? `：${record.detail}` : ''}，已从本次可连通列表移除。`,
  );
  const remaining = deps.catalog.current().length;
  if (remaining > 0) {
    dim(deps.io, `本次会话还剩 ${remaining} 个可连通模型，可运行 /model 切换。`);
  } else {
    dim(deps.io, '当前已无可连通模型，可运行 /model refresh 重新检测。');
  }
  return record;
}
