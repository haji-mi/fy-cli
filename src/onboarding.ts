import { select } from '@inquirer/prompts';
import type { Preferences } from './config.js';
import { FyError } from './errors.js';
import { LANGUAGES, languagePromptName } from './languages.js';
import { dim, heading, info, success, type IO } from './ui.js';

export interface OnboardingDeps {
  io: IO;
  prefs: Preferences;
  interactive: boolean;
  selectModel: (options?: { refresh?: boolean }) => Promise<string | null>;
  savePrefs: (prefs: Preferences) => Promise<void>;
  chooseTargetLanguage?: (current: string) => Promise<string>;
}

async function defaultChooseTargetLanguage(current: string): Promise<string> {
  return select<string>({
    message: '默认翻译成哪种语言？',
    default: current,
    pageSize: 12,
    choices: LANGUAGES.map((lang) => ({ name: languagePromptName(lang.code), value: lang.code })),
  });
}

export async function ensureConfigured(deps: OnboardingDeps): Promise<Preferences> {
  const prefs = deps.prefs;
  if (prefs.onboarded && prefs.model) return prefs;

  if (!deps.interactive) {
    if (prefs.model) return prefs;
    throw new FyError('config', '非交互环境下尚未配置模型', {
      hint: '用 -m <模型ID> 指定模型，或先在终端运行 fy 完成首次配置。',
    });
  }

  heading(deps.io, 'fy · 首次配置');
  dim(deps.io, '原文会发送到 NVIDIA 接口用于翻译；API Key 只从环境变量读取，不会写入配置文件。');

  if (!prefs.model) {
    const selected = await deps.selectModel();
    if (!selected) {
      throw new FyError('config', '未完成模型选择', {
        hint: '重新运行 fy 完成配置，或用 -m <模型ID> 指定模型。',
      });
    }
    prefs.model = selected;
  }

  const choose = deps.chooseTargetLanguage ?? defaultChooseTargetLanguage;
  let target = prefs.targetLanguage;
  try {
    target = await choose(prefs.targetLanguage);
  } catch {
    dim(deps.io, '已保留当前默认目标语言。');
  }
  prefs.targetLanguage = target;
  prefs.onboarded = true;
  await deps.savePrefs(prefs);
  success(deps.io, `配置完成：${prefs.model} · 默认翻译成${languagePromptName(prefs.targetLanguage)}`);
  info(deps.io, '');
  return prefs;
}