import React, { useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  AppSettings,
  CompanionHealthResponse,
  ProviderProfile,
  ProviderType,
  SummaryPreset,
  ThemeMode,
} from '../../shared/types';
import {
  checkCompanionHealth,
  clearCompanionCache,
  testLlmProvider,
} from '../api';

interface SettingsViewProps {
  settings: AppSettings;
  onSave: (next: AppSettings) => Promise<void>;
  onClearExtensionCache: () => Promise<void>;
  onBack: () => void;
}

type Section = 'llm' | 'stt' | 'general';

const PROVIDER_TYPE_LABELS: Record<ProviderType, string> = {
  magpie: 'Magpie 本地网关 (OpenAI 兼容)',
  'openai-compatible': 'OpenAI 兼容 API (OpenAI / DeepSeek / OpenRouter 等)',
  anthropic: 'Anthropic 原生 (/v1/messages)',
  gemini: 'Google Gemini 原生 (streamGenerateContent)',
};

const LOCAL_WHISPER_MODELS = [
  { id: 'mlx-community/whisper-large-v3-turbo', label: 'whisper-large-v3-turbo (推荐 · 速度与中文精度均衡)' },
  { id: 'mlx-community/whisper-small-mlx', label: 'whisper-small-mlx (轻量快速 · 首次下载更小)' },
  { id: 'mlx-community/whisper-medium-mlx', label: 'whisper-medium-mlx (中量均衡)' },
];

const CLOUD_STT_PRESETS = [
  {
    name: '火山方舟 (豆包)',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
    model: 'doubao-seed-asr-2.0',
  },
  { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'whisper-1' },
  { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'whisper-large-v3-turbo' },
  { name: 'SiliconFlow', baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall' },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onSave,
  onClearExtensionCache,
  onBack,
}) => {
  const [section, setSection] = useState<Section>('llm');
  const [draft, setDraft] = useState<AppSettings>(() => structuredClone(settings));
  const [selectedId, setSelectedId] = useState<string>(settings.activeProviderId);
  const [showKey, setShowKey] = useState(false);
  const [showCloudSttKey, setShowCloudSttKey] = useState(false);
  const [modelFilter, setModelFilter] = useState('');

  // LLM connection test state
  const [testingLlm, setTestingLlm] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  // Companion health state
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [health, setHealth] = useState<CompanionHealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);

  const selectedProvider =
    draft.providers.find((p) => p.id === selectedId) ?? draft.providers[0];

  const updateDraft = (updater: (prev: AppSettings) => AppSettings) => {
    setDraft((prev) => updater(prev));
  };

  const updateSelectedProvider = (patch: Partial<ProviderProfile>) => {
    updateDraft((prev) => ({
      ...prev,
      providers: prev.providers.map((p) => (p.id === selectedProvider.id ? { ...p, ...patch } : p)),
    }));
  };

  const handleSave = async (next: AppSettings = draft) => {
    await onSave(next);
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1600);
  };

  const handleAddCustomProvider = () => {
    const newId = `custom-${Date.now()}`;
    const newProfile: ProviderProfile = {
      id: newId,
      name: '自定义 OpenAI 兼容接口',
      type: 'openai-compatible',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: 'deepseek-chat',
      models: [],
    };
    const next: AppSettings = {
      ...draft,
      providers: [...draft.providers, newProfile],
    };
    setDraft(next);
    setSelectedId(newId);
    setTestResult(null);
  };

  const handleDeleteProvider = (id: string) => {
    if (draft.providers.length <= 1) return;
    const remaining = draft.providers.filter((p) => p.id !== id);
    const nextActive = draft.activeProviderId === id ? remaining[0].id : draft.activeProviderId;
    const next: AppSettings = {
      ...draft,
      activeProviderId: nextActive,
      providers: remaining,
    };
    setDraft(next);
    setSelectedId(remaining[0].id);
  };

  const handleTestProvider = async () => {
    setTestingLlm(true);
    setTestResult(null);
    try {
      const res = await testLlmProvider(selectedProvider);
      if (res.ok) {
        const models = res.models ?? [];
        const pickedModel = selectedProvider.model || models[0] || '';
        const next: AppSettings = {
          ...draft,
          providers: draft.providers.map((p) =>
            p.id === selectedProvider.id ? { ...p, models, model: pickedModel } : p
          ),
        };
        setDraft(next);
        await onSave(next);
        setTestResult({
          ok: true,
          msg: `连接成功 (${res.latencyMs ?? 0}ms)，获取到 ${models.length} 个模型`,
        });
      } else {
        setTestResult({ ok: false, msg: res.error || '连接失败' });
      }
    } catch (err) {
      setTestResult({ ok: false, msg: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingLlm(false);
    }
  };

  const handleCheckCompanion = async () => {
    setCheckingHealth(true);
    setHealthError(null);
    try {
      const res = await checkCompanionHealth(draft.stt.companionUrl);
      if (res.ok && res.data) {
        setHealth(res.data);
      } else {
        setHealth(null);
        setHealthError(res.error || '无法连接到本地 Companion');
      }
    } catch (err) {
      setHealth(null);
      setHealthError(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingHealth(false);
    }
  };

  const handleClearCompanionCache = async () => {
    const res = await clearCompanionCache(draft.stt.companionUrl);
    if (res.ok) {
      void handleCheckCompanion();
    }
  };

  const filteredModels = (selectedProvider.models ?? []).filter((m) =>
    m.toLowerCase().includes(modelFilter.trim().toLowerCase())
  );

  return (
    <div className="flex h-full flex-col overflow-hidden bg-slate-50 dark:bg-slate-950">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] font-medium text-slate-700 transition hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>返回工作区</span>
        </button>

        <button
          type="button"
          onClick={() => handleSave()}
          className="rounded-lg bg-brand-600 px-3 py-1.5 text-[12px] font-medium text-white shadow-sm transition hover:bg-brand-700"
        >
          {savedFlash ? '已保存 ✓' : '保存设置'}
        </button>
      </div>

      {/* Section Tabs */}
      <div className="shrink-0 border-b border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
          {(
            [
              ['llm', '大模型配置'],
              ['stt', '语音转文字'],
              ['general', '通用设置'],
            ] as Array<[Section, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className={`rounded-md py-1.5 text-[12px] font-medium transition ${
                section === id
                  ? 'bg-white text-brand-700 shadow-sm dark:bg-slate-700 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Section Content */}
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {section === 'llm' && (
          <>
            {/* Provider Selector Pills */}
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                  服务提供商配置
                </span>
                <button
                  type="button"
                  onClick={handleAddCustomProvider}
                  className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <Plus className="h-3 w-3" />
                  <span>添加配置</span>
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {draft.providers.map((p) => {
                  const isEditing = p.id === selectedProvider.id;
                  const isActive = p.id === draft.activeProviderId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setSelectedId(p.id);
                        setTestResult(null);
                        setModelFilter('');
                      }}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition ${
                        isEditing
                          ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-500/20 dark:text-brand-200'
                          : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {isActive && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />}
                      <span>{p.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active Provider Editor */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between">
                <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] font-medium text-slate-700 dark:text-slate-200">
                  <input
                    type="radio"
                    checked={draft.activeProviderId === selectedProvider.id}
                    onChange={() =>
                      updateDraft((prev) => ({ ...prev, activeProviderId: selectedProvider.id }))
                    }
                    className="accent-brand-600"
                  />
                  <span>设为当前默认提供商</span>
                </label>

                {selectedProvider.id !== 'magpie-local' && draft.providers.length > 1 && (
                  <button
                    type="button"
                    onClick={() => handleDeleteProvider(selectedProvider.id)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>删除</span>
                  </button>
                )}
              </div>

              <div>
                <label className="mb-1 block text-[11.5px] font-medium text-slate-600 dark:text-slate-400">
                  名称
                </label>
                <input
                  type="text"
                  value={selectedProvider.name}
                  onChange={(e) => updateSelectedProvider({ name: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[12.5px] outline-none focus:border-brand-500 focus:bg-white dark:border-slate-700 dark:bg-slate-800"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11.5px] font-medium text-slate-600 dark:text-slate-400">
                  协议类型
                </label>
                <select
                  value={selectedProvider.type}
                  onChange={(e) => updateSelectedProvider({ type: e.target.value as ProviderType })}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[12.5px] outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-800"
                >
                  {(Object.keys(PROVIDER_TYPE_LABELS) as ProviderType[]).map((t) => (
                    <option key={t} value={t}>
                      {PROVIDER_TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11.5px] font-medium text-slate-600 dark:text-slate-400">
                  Base URL
                </label>
                <input
                  type="text"
                  value={selectedProvider.baseUrl}
                  onChange={(e) => updateSelectedProvider({ baseUrl: e.target.value })}
                  placeholder={
                    selectedProvider.type === 'magpie'
                      ? 'http://127.0.0.1:3425'
                      : 'https://api.openai.com/v1'
                  }
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[12px] outline-none focus:border-brand-500 focus:bg-white dark:border-slate-700 dark:bg-slate-800"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11.5px] font-medium text-slate-600 dark:text-slate-400">
                  API Key {selectedProvider.type === 'magpie' ? '（本机 Magpie 可留空）' : ''}
                </label>
                <div className="relative">
                  <input
                    type={showKey ? 'text' : 'password'}
                    value={selectedProvider.apiKey}
                    onChange={(e) => updateSelectedProvider({ apiKey: e.target.value })}
                    placeholder={
                      selectedProvider.type === 'magpie'
                        ? '本机默认免密钥；共享网关填入 gateway-key'
                        : 'sk-...'
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-2.5 pr-8 font-mono text-[12px] outline-none focus:border-brand-500 focus:bg-white dark:border-slate-700 dark:bg-slate-800"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
                {selectedProvider.type === 'magpie' && (
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    本机 Magpie (127.0.0.1:3425) 默认免密钥直连；若启用了共享网关鉴权，可运行{' '}
                    <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[10.5px] dark:bg-slate-800">
                      magpie gateway-key add videosider
                    </code>{' '}
                    生成密钥填入。
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={handleTestProvider}
                disabled={testingLlm}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50 px-3 py-1.5 text-[12px] font-medium text-brand-700 transition hover:bg-brand-100 disabled:opacity-50 dark:border-brand-500/30 dark:bg-brand-500/15 dark:text-brand-200"
              >
                {testingLlm ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>测试连接并拉取模型列表</span>
              </button>

              {testResult && (
                <div
                  className={`flex items-start gap-1.5 rounded-lg p-2 text-[11.5px] ${
                    testResult.ok
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                      : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                  }`}
                >
                  {testResult.ok ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="break-words">{testResult.msg}</span>
                </div>
              )}

              {/* Model selection with search + manual fallback */}
              <div className="space-y-1.5">
                <label className="block text-[11.5px] font-medium text-slate-600 dark:text-slate-400">
                  模型 ID（支持下拉选择或手动输入）
                </label>
                <input
                  type="text"
                  value={selectedProvider.model}
                  onChange={(e) => updateSelectedProvider({ model: e.target.value })}
                  placeholder="例如：deepseek/deepseek-chat 或 gpt-4o-mini"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[12px] outline-none focus:border-brand-500 focus:bg-white dark:border-slate-700 dark:bg-slate-800"
                />

                {(selectedProvider.models?.length ?? 0) > 0 && (
                  <div className="space-y-1 pt-1">
                    <input
                      type="text"
                      value={modelFilter}
                      onChange={(e) => setModelFilter(e.target.value)}
                      placeholder={`筛选已拉取的 ${selectedProvider.models?.length} 个模型...`}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11.5px] outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950"
                    />
                    <div className="max-h-36 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-1 dark:border-slate-700 dark:bg-slate-950">
                      {filteredModels.length === 0 ? (
                        <p className="py-2 text-center text-[11px] text-slate-400">无匹配模型</p>
                      ) : (
                        filteredModels.slice(0, 80).map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => updateSelectedProvider({ model: m })}
                            className={`block w-full truncate rounded px-2 py-1 text-left font-mono text-[11.5px] transition ${
                              selectedProvider.model === m
                                ? 'bg-brand-600 text-white'
                                : 'text-slate-700 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800'
                            }`}
                          >
                            {m}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>
        )}

        {section === 'stt' && (
          <>
            {/* Companion Service Card */}
            <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                <Server className="h-4 w-4 text-brand-500" />
                <span>本地 STT Companion 服务</span>
              </div>

              <div>
                <label className="mb-1 block text-[11.5px] text-slate-500 dark:text-slate-400">
                  服务地址
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={draft.stt.companionUrl}
                    onChange={(e) =>
                      updateDraft((prev) => ({
                        ...prev,
                        stt: { ...prev.stt, companionUrl: e.target.value },
                      }))
                    }
                    className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[12px] outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-800"
                  />
                  <button
                    type="button"
                    onClick={handleCheckCompanion}
                    disabled={checkingHealth}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-slate-700 dark:bg-brand-600"
                  >
                    {checkingHealth ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    <span>检测状态</span>
                  </button>
                </div>
              </div>

              {health && (
                <div className="space-y-2 rounded-lg bg-slate-50 p-2.5 text-[11.5px] dark:bg-slate-800/70">
                  <div className="flex flex-wrap gap-1.5">
                    <StatusPill label="yt-dlp" ok={health.yt_dlp.available} />
                    <StatusPill label="ffmpeg" ok={health.ffmpeg.available} />
                    <StatusPill label="mlx-whisper" ok={health.mlx_whisper.available} />
                  </div>
                  <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                    <span>
                      设备：{health.platform} ({health.machine}) · 缓存 {health.cache.entries} 条
                    </span>
                    {health.cache.entries > 0 && (
                      <button
                        type="button"
                        onClick={handleClearCompanionCache}
                        className="text-rose-600 hover:underline"
                      >
                        清空缓存
                      </button>
                    )}
                  </div>
                </div>
              )}

              {healthError && (
                <div className="rounded-lg bg-rose-50 p-2 text-[11.5px] leading-relaxed text-rose-700 dark:bg-rose-500/15 dark:text-rose-200">
                  {healthError}
                </div>
              )}
            </div>

            {/* STT Engine Selection */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                <Cpu className="h-4 w-4 text-brand-500" />
                <span>语音识别引擎</span>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    updateDraft((prev) => ({ ...prev, stt: { ...prev.stt, engine: 'local' } }))
                  }
                  className={`rounded-lg border p-2 text-left transition ${
                    draft.stt.engine === 'local'
                      ? 'border-brand-500 bg-brand-50/70 dark:bg-brand-500/15'
                      : 'border-slate-200 dark:border-slate-700'
                  }`}
                >
                  <div className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                    本地 mlx-whisper
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                    Apple Silicon 免费离线加速
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    updateDraft((prev) => ({ ...prev, stt: { ...prev.stt, engine: 'cloud' } }))
                  }
                  className={`rounded-lg border p-2 text-left transition ${
                    draft.stt.engine === 'cloud'
                      ? 'border-brand-500 bg-brand-50/70 dark:bg-brand-500/15'
                      : 'border-slate-200 dark:border-slate-700'
                  }`}
                >
                  <div className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                    云端 STT API
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                    火山方舟 / OpenAI / Groq / SiliconFlow
                  </div>
                </button>
              </div>

              {draft.stt.engine === 'local' ? (
                <div className="space-y-2.5">
                  <div>
                    <label className="mb-1 block text-[11.5px] text-slate-500 dark:text-slate-400">
                      mlx-whisper 模型
                    </label>
                    <select
                      value={
                        LOCAL_WHISPER_MODELS.some((m) => m.id === draft.stt.localModel)
                          ? draft.stt.localModel
                          : '__custom__'
                      }
                      onChange={(e) => {
                        if (e.target.value !== '__custom__') {
                          updateDraft((prev) => ({
                            ...prev,
                            stt: { ...prev.stt, localModel: e.target.value },
                          }));
                        }
                      }}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[12px] outline-none dark:border-slate-700 dark:bg-slate-800"
                    >
                      {LOCAL_WHISPER_MODELS.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                      <option value="__custom__">自定义 HuggingFace Repo</option>
                    </select>
                    <input
                      type="text"
                      value={draft.stt.localModel}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          stt: { ...prev.stt, localModel: e.target.value },
                        }))
                      }
                      className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11.5px] outline-none dark:border-slate-700 dark:bg-slate-800"
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {CLOUD_STT_PRESETS.map((preset) => (
                      <button
                        key={preset.name}
                        type="button"
                        onClick={() =>
                          updateDraft((prev) => ({
                            ...prev,
                            stt: {
                              ...prev.stt,
                              cloudBaseUrl: preset.baseUrl,
                              cloudModel: preset.model,
                            },
                          }))
                        }
                        className="rounded-md bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                      >
                        填入 {preset.name}
                      </button>
                    ))}
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-slate-500 dark:text-slate-400">
                      Cloud Base URL
                    </label>
                    <input
                      type="text"
                      value={draft.stt.cloudBaseUrl}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          stt: { ...prev.stt, cloudBaseUrl: e.target.value },
                        }))
                      }
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[12px] outline-none dark:border-slate-700 dark:bg-slate-800"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-slate-500 dark:text-slate-400">
                      Cloud API Key
                    </label>
                    <div className="relative">
                      <input
                        type={showCloudSttKey ? 'text' : 'password'}
                        value={draft.stt.cloudApiKey}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            stt: { ...prev.stt, cloudApiKey: e.target.value },
                          }))
                        }
                        placeholder="sk-..."
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-2.5 pr-8 font-mono text-[12px] outline-none dark:border-slate-700 dark:bg-slate-800"
                      />
                      <button
                        type="button"
                        onClick={() => setShowCloudSttKey((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400"
                      >
                        {showCloudSttKey ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-slate-500 dark:text-slate-400">
                      模型名
                    </label>
                    <input
                      type="text"
                      value={draft.stt.cloudModel}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          stt: { ...prev.stt, cloudModel: e.target.value },
                        }))
                      }
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[12px] outline-none dark:border-slate-700 dark:bg-slate-800"
                    />
                  </div>
                </div>
              )}

              {/* Common STT Options */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div>
                  <label className="mb-1 block text-[11.5px] text-slate-500 dark:text-slate-400">
                    识别语言
                  </label>
                  <select
                    value={draft.stt.language}
                    onChange={(e) =>
                      updateDraft((prev) => ({
                        ...prev,
                        stt: { ...prev.stt, language: e.target.value },
                      }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[12px] outline-none dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="">自动检测</option>
                    <option value="zh">中文 (zh)</option>
                    <option value="en">英文 (en)</option>
                    <option value="ja">日文 (ja)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11.5px] text-slate-500 dark:text-slate-400">
                    yt-dlp 浏览器 Cookies
                  </label>
                  <select
                    value={draft.stt.cookiesBrowser}
                    onChange={(e) =>
                      updateDraft((prev) => ({
                        ...prev,
                        stt: { ...prev.stt, cookiesBrowser: e.target.value },
                      }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[12px] outline-none dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value="">不使用</option>
                    <option value="chrome">Chrome</option>
                    <option value="safari">Safari</option>
                  </select>
                </div>
              </div>
            </div>
          </>
        )}

        {section === 'general' && (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
            <div>
              <label className="mb-1 block text-[12px] font-medium text-slate-700 dark:text-slate-200">
                外观主题
              </label>
              <select
                value={draft.theme}
                onChange={(e) =>
                  updateDraft((prev) => ({ ...prev, theme: e.target.value as ThemeMode }))
                }
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[12.5px] outline-none dark:border-slate-700 dark:bg-slate-800"
              >
                <option value="system">跟随系统</option>
                <option value="light">浅色模式</option>
                <option value="dark">深色模式</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[12px] font-medium text-slate-700 dark:text-slate-200">
                默认总结模板
              </label>
              <select
                value={draft.defaultSummaryPreset}
                onChange={(e) =>
                  updateDraft((prev) => ({
                    ...prev,
                    defaultSummaryPreset: e.target.value as SummaryPreset,
                  }))
                }
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[12.5px] outline-none dark:border-slate-700 dark:bg-slate-800"
              >
                <option value="concise">精简总结</option>
                <option value="detailed">详细章节大纲</option>
                <option value="takeaways">核心观点与金句</option>
              </select>
            </div>

            <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
              <button
                type="button"
                onClick={() => void onClearExtensionCache()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12px] font-medium text-rose-700 transition hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>清空本地已缓存的视频总结与对话记录</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const StatusPill: React.FC<{ label: string; ok: boolean }> = ({ label, ok }) => (
  <span
    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
      ok
        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
        : 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
    }`}
  >
    {ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
    <span>{label}</span>
  </span>
);
