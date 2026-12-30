import React, { useState } from 'react';
import {
  ArrowLeft,
  BookOpenText,
  Cat,
  Check,
  CheckCircle2,
  Cpu,
  Download,
  Eye,
  EyeOff,
  Loader2,
  Palette,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  getAvailableThemePresets,
  GLASS_STRENGTH_OPTIONS,
  normalizeBilibiliThemeSettings,
  resolveEffectiveThemePreset,
  type BilibiliThemeSettings,
} from '../../shared/bilibiliTheme';
import type { CardDisplayMode } from '../../shared/bilibiliAnchor';
import {
  COMPANION_DENSITY_CONFIGS,
  COMPANION_DENSITY_ORDER,
  COMPANION_PERSONA_CONFIGS,
  DEFAULT_DOUBAO_TTS_MODEL,
  DEFAULT_DOUBAO_TTS_VOICE,
  DEFAULT_OPENAI_TTS_BASE_URL,
  DEFAULT_OPENAI_TTS_MODEL,
  DEFAULT_OPENAI_TTS_VOICE,
  DOUBAO_VERIFIED_VOICES,
  OPENAI_TTS_VOICES,
  resolveEffectiveTtsConfig,
  type CompanionAudioBehavior,
  type CompanionDensity,
  type CompanionPersona,
  type Live2DCompanionSettings,
  type TtsProvider,
} from '../../shared/live2dSettings';
import {
  DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL,
  DEFAULT_VOLCENGINE_ARK_LLM_MODEL,
  VOLCENGINE_ARK_LLM_PRESET_MODELS,
  VOLCENGINE_ARK_PROVIDER_ID,
} from '../../shared/llm';
import {
  clearCompanionMemory,
  COMPANION_MEMORY_STORAGE_KEY,
  formatCompanionMemoryForExport,
  loadCompanionMemory,
  MAX_COMPANION_MEMORY_CHARS,
  MEMORY_WATCH_THRESHOLD_OPTIONS,
  saveCompanionMemory,
} from '../../shared/companionMemory';
import {
  applyVolcengineArkToAll,
  DEFAULT_VOLCENGINE_ARK_CONFIG,
  updateUnifiedVolcengineArkKey,
} from '../../shared/storage';
import {
  loadWatchHistory,
  WATCH_HISTORY_STORAGE_KEY,
} from '../../shared/watchHistory';
import type {
  AppSettings,
  CompanionHealthResponse,
  ProviderProfile,
  ProviderType,
  ThemeMode,
} from '../../shared/types';
import {
  checkCompanionHealth,
  clearCompanionCache,
  syncBilibiliHistory,
  synthesizeCompanionTts,
  testLlmProvider,
} from '../api';

interface SettingsViewProps {
  settings: AppSettings;
  isBilibiliPage?: boolean;
  displayModePreference?: CardDisplayMode;
  onChangeDisplayMode?: (mode: CardDisplayMode) => void;
  onSave: (next: AppSettings) => Promise<void>;
  onUpdateBilibiliTheme: (patch: Partial<BilibiliThemeSettings>) => Promise<void>;
  onClearExtensionCache: () => Promise<void>;
  onResetCardGeometry: () => Promise<void>;
  onBack: () => void;
}

type Section = 'llm' | 'stt' | 'companion' | 'general';

const PROVIDER_TYPE_LABELS: Record<ProviderType, string> = {
  magpie: 'Magpie 本地网关 (OpenAI 兼容)',
  'openai-compatible': 'OpenAI 兼容 API (OpenAI / DeepSeek / OpenRouter 等)',
  anthropic: 'Anthropic 原生 (/v1/messages)',
  gemini: 'Google Gemini 原生 (streamGenerateContent)',
};

const LOCAL_WHISPER_MODELS = [
  {
    id: 'mlx-community/whisper-large-v3-turbo',
    label: 'whisper-large-v3-turbo (推荐 · 速度与中文精度均衡)',
  },
  {
    id: 'mlx-community/whisper-small-mlx',
    label: 'whisper-small-mlx (轻量快速 · 首次下载更小)',
  },
  { id: 'mlx-community/whisper-medium-mlx', label: 'whisper-medium-mlx (中量均衡)' },
];

const CLOUD_STT_PRESETS = [
  {
    name: '火山方舟 (豆包)',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
    model: 'doubao-seed-asr-2.0',
  },
  { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'whisper-1' },
  {
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'whisper-large-v3-turbo',
  },
  {
    name: 'SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'FunAudioLLM/SenseVoiceSmall',
  },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  isBilibiliPage = false,
  displayModePreference = 'inline',
  onChangeDisplayMode,
  onSave,
  onUpdateBilibiliTheme,
  onClearExtensionCache,
  onResetCardGeometry,
  onBack,
}) => {
  const [section, setSection] = useState<Section>('llm');
  const [draft, setDraft] = useState<AppSettings>(() => structuredClone(settings));
  const [selectedId, setSelectedId] = useState<string>(settings.activeProviderId);
  const [showKey, setShowKey] = useState(false);
  const [showArkKey, setShowArkKey] = useState(false);
  const [testingArk, setTestingArk] = useState(false);
  const [arkResult, setArkResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [showCloudSttKey, setShowCloudSttKey] = useState(false);
  const [showTtsKey, setShowTtsKey] = useState(false);
  const [modelFilter, setModelFilter] = useState('');

  const [testingTts, setTestingTts] = useState(false);
  const [ttsPreviewPlaying, setTtsPreviewPlaying] = useState(false);
  const [ttsTestResult, setTtsTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const previewAudioRef = React.useRef<HTMLAudioElement | null>(null);

  const [testingLlm, setTestingLlm] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const [checkingHealth, setCheckingHealth] = useState(false);
  const [health, setHealth] = useState<CompanionHealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);

  const [memoryDraft, setMemoryDraft] = useState('');
  const [memoryDirty, setMemoryDirty] = useState(false);
  const [memoryStatus, setMemoryStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [historyCount, setHistoryCount] = useState(0);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(settings.lastHistorySyncAt ?? null);
  const [syncingHistory, setSyncingHistory] = useState(false);
  const [historySyncResult, setHistorySyncResult] = useState<{ ok: boolean; msg: string } | null>(
    null
  );
  const memoryDirtyRef = React.useRef(false);
  memoryDirtyRef.current = memoryDirty;

  const selectedProvider =
    draft.providers.find((p) => p.id === selectedId) ?? draft.providers[0];

  const updateDraft = (updater: (prev: AppSettings) => AppSettings) => {
    setDraft((prev) => updater(prev));
  };

  const updateSelectedProvider = (patch: Partial<ProviderProfile>) => {
    updateDraft((prev) => ({
      ...prev,
      providers: prev.providers.map((p) =>
        p.id === selectedProvider.id ? { ...p, ...patch } : p
      ),
    }));
  };

  const handleApplyArkToAll = async () => {
    const curArk = draft.volcengineArk ?? DEFAULT_VOLCENGINE_ARK_CONFIG;
    const key = curArk.apiKey.trim();
    const baseUrl = curArk.llmBaseUrl.trim() || DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL;
    const model = curArk.llmModel.trim() || DEFAULT_VOLCENGINE_ARK_LLM_MODEL;
    const next = applyVolcengineArkToAll(draft, { apiKey: key, llmBaseUrl: baseUrl, llmModel: model });
    setDraft(next);
    setSelectedId(VOLCENGINE_ARK_PROVIDER_ID);
    await handleSave(next);
    setArkResult({
      ok: true,
      msg: key
        ? '已一键配置火山方舟 LLM + 云端 STT (doubao-seed-asr-2.0) + 云端 TTS (小何 2.0)'
        : '已切换为火山方舟预设（请补填 API Key 后点击保存）',
    });
  };

  const handleTestArkModels = async () => {
    const curArk = draft.volcengineArk ?? DEFAULT_VOLCENGINE_ARK_CONFIG;
    const key = curArk.apiKey.trim();
    if (!key) {
      setArkResult({ ok: false, msg: '请先输入火山方舟 API Key' });
      return;
    }
    setTestingArk(true);
    setArkResult(null);
    try {
      const probe: ProviderProfile = {
        id: VOLCENGINE_ARK_PROVIDER_ID,
        name: '火山方舟 (Volcengine Ark)',
        type: 'openai-compatible',
        baseUrl: curArk.llmBaseUrl.trim() || DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL,
        apiKey: key,
        model: curArk.llmModel.trim() || DEFAULT_VOLCENGINE_ARK_LLM_MODEL,
      };
      const res = await testLlmProvider(probe);
      if (res.ok) {
        const models = res.models ?? [];
        const picked = curArk.llmModel.trim() || models[0] || DEFAULT_VOLCENGINE_ARK_LLM_MODEL;
        updateDraft((prev) => ({
          ...prev,
          volcengineArk: {
            ...(prev.volcengineArk ?? DEFAULT_VOLCENGINE_ARK_CONFIG),
            llmModel: picked,
          },
          providers: prev.providers.map((p) =>
            p.id === VOLCENGINE_ARK_PROVIDER_ID
              ? { ...p, models: Array.from(new Set([...VOLCENGINE_ARK_LLM_PRESET_MODELS, ...models])) }
              : p
          ),
        }));
        setArkResult({
          ok: true,
          msg: `火山方舟连接成功 (${res.latencyMs ?? 0}ms)，获取到 ${models.length} 个模型`,
        });
      } else {
        setArkResult({ ok: false, msg: res.error || '连接火山方舟失败' });
      }
    } catch (err) {
      setArkResult({ ok: false, msg: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingArk(false);
    }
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

  const availableBiliPresets = getAvailableThemePresets();
  const hasCartoonPresets = availableBiliPresets.some((p) => p.isCartoon);
  const effectiveBiliPreset = resolveEffectiveThemePreset(draft.bilibiliTheme.preset);

  const handleBiliThemePatch = (patch: Partial<BilibiliThemeSettings>) => {
    const nextBili: BilibiliThemeSettings = normalizeBilibiliThemeSettings({
      ...draft.bilibiliTheme,
      ...patch,
    });
    setDraft((prev) => ({
      ...prev,
      bilibiliTheme: nextBili,
    }));
    // Apply immediately to live Bilibili page & VideoSider card without requiring page refresh
    void onUpdateBilibiliTheme(patch);
  };

  const updateCompanion = (patch: Partial<Live2DCompanionSettings>) => {
    updateDraft((prev) => ({
      ...prev,
      live2dCompanion: {
        ...prev.live2dCompanion,
        ...patch,
      },
    }));
  };

  const stopTtsPreview = () => {
    if (previewAudioRef.current) {
      try {
        previewAudioRef.current.pause();
        previewAudioRef.current.currentTime = 0;
      } catch {
        // ignore
      }
      previewAudioRef.current = null;
    }
    setTtsPreviewPlaying(false);
  };

  React.useEffect(() => () => stopTtsPreview(), []);

  React.useEffect(() => {
    let active = true;
    void (async () => {
      const [mem, hist] = await Promise.all([
        loadCompanionMemory().catch(() => ''),
        loadWatchHistory().catch(() => []),
      ]);
      if (!active) return;
      setMemoryDraft(mem);
      setHistoryCount(hist.length);
    })();

    const onStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area !== 'local' || !active) return;
      if (changes[WATCH_HISTORY_STORAGE_KEY]) {
        const list = changes[WATCH_HISTORY_STORAGE_KEY].newValue;
        setHistoryCount(Array.isArray(list) ? list.length : 0);
      }
      if (changes[COMPANION_MEMORY_STORAGE_KEY] && !memoryDirtyRef.current) {
        const nextMem = changes[COMPANION_MEMORY_STORAGE_KEY].newValue;
        setMemoryDraft(typeof nextMem === 'string' ? nextMem : '');
      }
    };
    chrome.storage?.onChanged?.addListener?.(onStorageChange);
    return () => {
      active = false;
      chrome.storage?.onChanged?.removeListener?.(onStorageChange);
    };
  }, []);

  const handleSaveMemory = async () => {
    try {
      const saved = await saveCompanionMemory(memoryDraft);
      setMemoryDraft(saved);
      setMemoryDirty(false);
      setMemoryStatus({ ok: true, msg: '已保存 companion_memory.md' });
    } catch (err) {
      setMemoryStatus({ ok: false, msg: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleExportMemory = () => {
    const content = formatCompanionMemoryForExport(memoryDraft);
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'companion_memory.md';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMemoryStatus({ ok: true, msg: '已导出 companion_memory.md' });
  };

  const handleClearMemory = async () => {
    try {
      await clearCompanionMemory();
      setMemoryDraft('');
      setMemoryDirty(false);
      setMemoryStatus({ ok: true, msg: '已清空伴侣记忆档案' });
    } catch (err) {
      setMemoryStatus({ ok: false, msg: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleSyncBilibiliHistory = async () => {
    setSyncingHistory(true);
    setHistorySyncResult(null);
    try {
      const res = await syncBilibiliHistory(true);
      setHistoryCount(res.totalCount);
      if (res.lastSyncAt) {
        setLastSyncAt(res.lastSyncAt);
        updateDraft((prev) => ({ ...prev, lastHistorySyncAt: res.lastSyncAt }));
      }
      if (!res.ok) {
        setHistorySyncResult({ ok: false, msg: res.error || '同步 B 站云端历史失败' });
      } else if (res.skipped === 'not_logged_in') {
        setHistorySyncResult({ ok: false, msg: '未检测到 B 站登录态，请先登录 B 站后重试' });
      } else {
        setHistorySyncResult({
          ok: true,
          msg: `同步完成：拉取 ${res.syncedCount} 条，本地共 ${res.totalCount} 条`,
        });
      }
    } catch (err) {
      setHistorySyncResult({ ok: false, msg: err instanceof Error ? err.message : String(err) });
    } finally {
      setSyncingHistory(false);
    }
  };

  const formattedLastSync = lastSyncAt
    ? new Date(lastSyncAt).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '尚未同步';

  const handlePreviewTts = async () => {
    if (ttsPreviewPlaying) {
      stopTtsPreview();
      return;
    }
    const eff = resolveEffectiveTtsConfig(draft.live2dCompanion, draft.stt);
    if (!eff.apiKey) {
      setTtsTestResult({
        ok: false,
        msg: '请先填写 TTS API Key，或在「语音转文字」中配置火山方舟云端 STT API Key 后开启复用。',
      });
      return;
    }
    setTestingTts(true);
    setTtsTestResult(null);
    try {
      const voiceLabel =
        eff.provider === 'volcengine'
          ? DOUBAO_VERIFIED_VOICES.find((v) => v.id === eff.voice)?.label || eff.voice
          : eff.voice;
      const sampleText = `哈喽呀，我是${voiceLabel}，以后我就蹲在屏幕旁边陪你一起看视频吐槽啦喵！`;
      const res = await synthesizeCompanionTts({
        text: sampleText,
        provider: eff.provider,
        baseUrl: eff.baseUrl,
        apiKey: eff.apiKey,
        model: eff.model,
        voice: eff.voice,
        speed: eff.speed,
      });
      if (!res.ok || !res.audioBase64) {
        setTtsTestResult({ ok: false, msg: res.error || '试听合成失败' });
        return;
      }
      stopTtsPreview();
      const audio = new Audio(`data:${res.contentType || 'audio/mpeg'};base64,${res.audioBase64}`);
      audio.volume = Math.max(0.1, Math.min(1, draft.live2dCompanion.volume));
      previewAudioRef.current = audio;
      setTtsPreviewPlaying(true);
      audio.onended = () => {
        if (previewAudioRef.current === audio) {
          previewAudioRef.current = null;
          setTtsPreviewPlaying(false);
        }
      };
      audio.onerror = () => {
        if (previewAudioRef.current === audio) {
          previewAudioRef.current = null;
          setTtsPreviewPlaying(false);
        }
        setTtsTestResult({ ok: false, msg: '音频播放失败，请检查返回格式' });
      };
      await audio.play();
      setTtsTestResult({
        ok: true,
        msg: `正在试听「${voiceLabel}」（${res.cacheStatus === 'hit' ? '本地缓存命中' : '插件后台直连合成'}）`,
      });
    } catch (err) {
      setTtsTestResult({ ok: false, msg: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingTts(false);
    }
  };

  const effTts = resolveEffectiveTtsConfig(draft.live2dCompanion, draft.stt);
  const isKnownDoubaoVoice = DOUBAO_VERIFIED_VOICES.some(
    (v) => v.id === draft.live2dCompanion.ttsVoice
  );
  const isKnownOpenAiVoice = OPENAI_TTS_VOICES.includes(draft.live2dCompanion.ttsVoice);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-transparent">
      {/* Settings Header (Liquid Glass) */}
      <div className="vs-liquid-strip flex shrink-0 items-center justify-between px-3 py-2">
        <button
          type="button"
          onClick={onBack}
          className="vs-liquid-pill inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium text-slate-700 dark:text-slate-200"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>返回对话</span>
        </button>

        <button
          type="button"
          onClick={() => void handleSave()}
          className="vs-user-bubble rounded-full px-3.5 py-1.5 text-[12px] font-semibold text-white transition hover:brightness-105"
        >
          {savedFlash ? '已保存 ✓' : '保存设置'}
        </button>
      </div>

      {/* Section Tabs (Apple Segmented Glass) */}
      <div className="vs-liquid-strip shrink-0 px-3 py-2">
        <div className="vs-liquid-segmented grid grid-cols-4 gap-1 rounded-full p-0.5">
          {(
            [
              ['llm', '大模型'],
              ['stt', '语音转文字'],
              ['companion', '陪看伴侣'],
              ['general', '主题通用'],
            ] as Array<[Section, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className={`rounded-full py-1.5 text-[11.5px] font-medium transition ${
                section === id
                  ? 'vs-liquid-segmented-active text-slate-900 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Section Content */}
      <div className="vs-scroll flex-1 space-y-3 overflow-y-auto p-3">
        {section === 'llm' && (
          <>
            {/* Unified Volcengine Ark One-Key Config Card */}
            <div className="vs-liquid-card space-y-2.5 rounded-2xl border border-amber-300/60 p-3 dark:border-amber-500/30">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-500 to-orange-500 text-white shadow-sm">
                    <Zap className="h-3.5 w-3.5" />
                  </div>
                  <div>
                    <div className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                      火山方舟一键统一配置（LLM + 云端 STT + 云端 TTS）
                    </div>
                    <div className="text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
                      填入一个 API Key 同时配置大模型、豆包 ASR 2.0 与豆包 TTS 2.0（小何 2.0）；下方仍可单独覆盖任意服务
                    </div>
                  </div>
                </div>
                {draft.volcengineArk?.enabled && (
                  <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                    已联动
                  </span>
                )}
              </div>

              <div className="relative">
                <input
                  type={showArkKey ? 'text' : 'password'}
                  value={draft.volcengineArk?.apiKey ?? ''}
                  onChange={(e) =>
                    updateDraft((prev) => updateUnifiedVolcengineArkKey(prev, e.target.value))
                  }
                  placeholder="输入火山方舟 API Key（一次配置 LLM / STT / TTS）"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-2.5 pr-8 font-mono text-[12px] outline-none focus:border-amber-500 focus:bg-white dark:border-slate-700 dark:bg-slate-800"
                />
                <button
                  type="button"
                  onClick={() => setShowArkKey((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  aria-label={showArkKey ? '隐藏火山方舟 Key' : '显示火山方舟 Key'}
                >
                  {showArkKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  value={draft.volcengineArk?.llmBaseUrl ?? DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL}
                  onChange={(e) =>
                    updateDraft((prev) => ({
                      ...prev,
                      volcengineArk: {
                        ...(prev.volcengineArk ?? DEFAULT_VOLCENGINE_ARK_CONFIG),
                        llmBaseUrl: e.target.value,
                      },
                    }))
                  }
                  placeholder={DEFAULT_VOLCENGINE_ARK_LLM_BASE_URL}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-800"
                />
                <input
                  type="text"
                  value={draft.volcengineArk?.llmModel ?? DEFAULT_VOLCENGINE_ARK_LLM_MODEL}
                  onChange={(e) =>
                    updateDraft((prev) => ({
                      ...prev,
                      volcengineArk: {
                        ...(prev.volcengineArk ?? DEFAULT_VOLCENGINE_ARK_CONFIG),
                        llmModel: e.target.value,
                      },
                    }))
                  }
                  placeholder={DEFAULT_VOLCENGINE_ARK_LLM_MODEL}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] outline-none focus:border-amber-500 dark:border-slate-700 dark:bg-slate-800"
                />
              </div>

              <div className="flex flex-wrap gap-1">
                {VOLCENGINE_ARK_LLM_PRESET_MODELS.map((m) => {
                  const selected =
                    (draft.volcengineArk?.llmModel ?? DEFAULT_VOLCENGINE_ARK_LLM_MODEL) === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() =>
                        updateDraft((prev) => ({
                          ...prev,
                          volcengineArk: {
                            ...(prev.volcengineArk ?? DEFAULT_VOLCENGINE_ARK_CONFIG),
                            llmModel: m,
                          },
                        }))
                      }
                      className={`rounded-md px-2 py-0.5 font-mono text-[10.5px] transition ${
                        selected
                          ? 'bg-amber-500 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {m}
                    </button>
                  );
                })}
              </div>

              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleApplyArkToAll()}
                  className="flex-1 rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 px-3 py-1.5 text-[11.5px] font-semibold text-white shadow-sm transition hover:brightness-105"
                >
                  一键应用到 LLM + STT + TTS
                </button>
                <button
                  type="button"
                  onClick={() => void handleTestArkModels()}
                  disabled={testingArk}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-amber-300/70 bg-amber-50 px-2.5 py-1.5 text-[11.5px] font-medium text-amber-800 transition hover:bg-amber-100 disabled:opacity-50 dark:border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-200"
                >
                  {testingArk ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>拉取模型</span>
                </button>
              </div>

              {arkResult && (
                <div
                  className={`flex items-start gap-1.5 rounded-lg p-2 text-[11px] ${
                    arkResult.ok
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                      : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                  }`}
                >
                  {arkResult.ok ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="break-words">{arkResult.msg}</span>
                </div>
              )}
            </div>

            <div className="vs-liquid-card rounded-2xl p-3">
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

            <div className="vs-liquid-card space-y-3 rounded-2xl p-3">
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
                  onChange={(e) =>
                    updateSelectedProvider({ type: e.target.value as ProviderType })
                  }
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
                    <div className="vs-scroll max-h-36 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-1 dark:border-slate-700 dark:bg-slate-950">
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
            <div className="vs-liquid-card space-y-2.5 rounded-2xl p-3">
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

            <div className="vs-liquid-card space-y-3 rounded-2xl p-3">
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

        {section === 'companion' && (
          <div className="space-y-3">
            {/* Master toggle & Persona */}
            <div className="vs-liquid-card space-y-3 rounded-2xl p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-pink-500 to-violet-500 text-white shadow-sm">
                    <Cat className="h-3.5 w-3.5" />
                  </div>
                  <div>
                    <div className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                      Live2D 陪看伴侣 &amp; 豆包 TTS
                    </div>
                    <div className="text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                      B站抓取高能弹幕与热评，YouTube 基于字幕亮点生成实时吐槽与口型同步
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.live2dCompanion.enabled}
                  onClick={() =>
                    updateCompanion({ enabled: !draft.live2dCompanion.enabled })
                  }
                  className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
                    draft.live2dCompanion.enabled
                      ? 'bg-pink-500'
                      : 'bg-slate-300 dark:bg-slate-600'
                  }`}
                  title={draft.live2dCompanion.enabled ? '关闭 Live2D 陪看伴侣' : '开启 Live2D 陪看伴侣'}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                      draft.live2dCompanion.enabled ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
                  陪看人设与吐槽频率
                </div>
                <div className="space-y-1.5">
                  {(Object.keys(COMPANION_PERSONA_CONFIGS) as CompanionPersona[]).map((pid) => {
                    const cfg = COMPANION_PERSONA_CONFIGS[pid];
                    const selected = draft.live2dCompanion.persona === pid;
                    return (
                      <button
                        key={pid}
                        type="button"
                        onClick={() => updateCompanion({ persona: pid })}
                        className={`flex w-full items-start justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition ${
                          selected
                            ? 'border-pink-400/80 bg-pink-500/10 dark:border-pink-400/60 dark:bg-pink-500/15'
                            : 'border-slate-200/70 bg-white/55 hover:bg-white/85 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                            {cfg.label}
                          </div>
                          <div className="mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                            {cfg.description}
                          </div>
                        </div>
                        {selected && (
                          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pink-600 dark:text-pink-300" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
                  吐槽节奏密度
                </div>
                <div className="vs-liquid-segmented grid grid-cols-3 gap-1 rounded-xl p-0.5">
                  {COMPANION_DENSITY_ORDER.map((densityId: CompanionDensity) => {
                    const dCfg = COMPANION_DENSITY_CONFIGS[densityId];
                    const active = draft.live2dCompanion.density === densityId;
                    return (
                      <button
                        key={densityId}
                        type="button"
                        onClick={() => updateCompanion({ density: densityId })}
                        title={dCfg.description}
                        className={`rounded-lg py-1.5 text-[11px] font-medium transition ${
                          active
                            ? 'vs-liquid-segmented-active text-slate-900 dark:text-white'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        {dCfg.label}
                      </button>
                    );
                  })}
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                  {
                    (
                      COMPANION_DENSITY_CONFIGS[draft.live2dCompanion.density] ??
                      COMPANION_DENSITY_CONFIGS.dense
                    ).description
                  }
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
                  说话时视频音频处理
                </div>
                <div className="vs-liquid-segmented grid grid-cols-3 gap-1 rounded-xl p-0.5">
                  {(
                    [
                      ['ducking', '智能闪避 25%'],
                      ['mix', '同时播放'],
                      ['pause', '说话时暂停'],
                    ] as Array<[CompanionAudioBehavior, string]>
                  ).map(([mode, label]) => {
                    const active = draft.live2dCompanion.audioBehavior === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => updateCompanion({ audioBehavior: mode })}
                        className={`rounded-lg py-1.5 text-[11px] font-medium transition ${
                          active
                            ? 'vs-liquid-segmented-active text-slate-900 dark:text-white'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-0.5">
                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
                    <span>伴侣音量</span>
                    <span className="font-mono font-medium">
                      {Math.round(draft.live2dCompanion.volume * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={draft.live2dCompanion.volume}
                    onChange={(e) =>
                      updateCompanion({ volume: parseFloat(e.target.value) })
                    }
                    className="w-full accent-pink-500"
                  />
                </div>
                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
                    <span>语速倍率</span>
                    <span className="font-mono font-medium">
                      {draft.live2dCompanion.ttsSpeed.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.8}
                    max={1.3}
                    step={0.05}
                    value={draft.live2dCompanion.ttsSpeed}
                    onChange={(e) =>
                      updateCompanion({ ttsSpeed: parseFloat(e.target.value) })
                    }
                    className="w-full accent-pink-500"
                  />
                </div>
              </div>
            </div>

            {/* Doubao / OpenAI TTS Configuration */}
            <div className="vs-liquid-card space-y-3 rounded-2xl p-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                    <Volume2 className="h-4 w-4 text-pink-500" />
                    <span>豆包 TTS 语音合成</span>
                  </div>
                  <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                    插件后台直连 · 免 Companion
                  </span>
                </div>
                <p className="text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                  云端 TTS（火山豆包 2.0 / OpenAI 兼容）直接通过插件后台合成并自动缓存至浏览器本地，无需启动本地 Companion 服务。
                </p>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    ['volcengine', '火山方舟豆包 TTS', 'doubao-seed-tts-2.0'],
                    ['openai', 'OpenAI 兼容 TTS', '/v1/audio/speech'],
                  ] as Array<[TtsProvider, string, string]>
                ).map(([prov, title, sub]) => {
                  const active = draft.live2dCompanion.ttsProvider === prov;
                  return (
                    <button
                      key={prov}
                      type="button"
                      onClick={() =>
                        updateCompanion({
                          ttsProvider: prov,
                          ttsModel:
                            prov === 'openai'
                              ? DEFAULT_OPENAI_TTS_MODEL
                              : DEFAULT_DOUBAO_TTS_MODEL,
                          ttsVoice:
                            prov === 'openai'
                              ? DEFAULT_OPENAI_TTS_VOICE
                              : DEFAULT_DOUBAO_TTS_VOICE,
                          ttsBaseUrl:
                            prov === 'openai' ? DEFAULT_OPENAI_TTS_BASE_URL : '',
                        })
                      }
                      className={`rounded-lg border p-2 text-left transition ${
                        active
                          ? 'border-pink-400 bg-pink-50/80 dark:border-pink-400/60 dark:bg-pink-500/15'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div className="text-[11.5px] font-semibold text-slate-800 dark:text-slate-100">
                        {title}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">
                        {sub}
                      </div>
                    </button>
                  );
                })}
              </div>

              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl bg-slate-50 px-2.5 py-2 text-[11.5px] text-slate-700 dark:bg-slate-800/70 dark:text-slate-200">
                <span className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={draft.live2dCompanion.ttsReuseSttArkKey}
                    onChange={(e) =>
                      updateCompanion({ ttsReuseSttArkKey: e.target.checked })
                    }
                    className="accent-pink-500"
                  />
                  <span>自动复用云端 STT 的火山方舟 API Key</span>
                </span>
                <span
                  className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                    draft.stt.cloudApiKey.trim()
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                      : 'bg-slate-200 text-slate-500 dark:bg-slate-700 dark:text-slate-400'
                  }`}
                >
                  {draft.stt.cloudApiKey.trim() ? '已检测到 Key' : '未填 STT Key'}
                </span>
              </label>

              <div>
                <label className="mb-1 block text-[11.5px] text-slate-500 dark:text-slate-400">
                  独立 TTS API Key（留空且开启复用时自动使用云端 STT Key）
                </label>
                <div className="relative">
                  <input
                    type={showTtsKey ? 'text' : 'password'}
                    value={draft.live2dCompanion.ttsApiKey}
                    onChange={(e) => updateCompanion({ ttsApiKey: e.target.value })}
                    placeholder={
                      effTts.reusedSttKey
                        ? '当前已自动复用云端 STT API Key'
                        : '填入火山方舟 Agent Plan Key 或 sk-...'
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-2.5 pr-8 font-mono text-[12px] outline-none dark:border-slate-700 dark:bg-slate-800"
                  />
                  <button
                    type="button"
                    onClick={() => setShowTtsKey((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400"
                  >
                    {showTtsKey ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11.5px] text-slate-500 dark:text-slate-400">
                  自定义 Base URL（可选，豆包默认走 OpenSpeech v3 Plan 接口）
                </label>
                <input
                  type="text"
                  value={draft.live2dCompanion.ttsBaseUrl}
                  onChange={(e) => updateCompanion({ ttsBaseUrl: e.target.value })}
                  placeholder={
                    draft.live2dCompanion.ttsProvider === 'openai'
                      ? DEFAULT_OPENAI_TTS_BASE_URL
                      : 'https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional'
                  }
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11.5px] outline-none dark:border-slate-700 dark:bg-slate-800"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11.5px] font-medium text-slate-600 dark:text-slate-400">
                  音色选择（全部预设已实测可用 · 支持自定义 Speaker ID）
                </label>
                <div className="flex gap-1.5">
                  <select
                    value={
                      draft.live2dCompanion.ttsProvider === 'volcengine'
                        ? isKnownDoubaoVoice
                          ? draft.live2dCompanion.ttsVoice
                          : '__custom__'
                        : isKnownOpenAiVoice
                          ? draft.live2dCompanion.ttsVoice
                          : '__custom__'
                    }
                    onChange={(e) => {
                      if (e.target.value !== '__custom__') {
                        updateCompanion({ ttsVoice: e.target.value });
                      }
                    }}
                    className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[12px] outline-none dark:border-slate-700 dark:bg-slate-800"
                  >
                    {draft.live2dCompanion.ttsProvider === 'volcengine'
                      ? DOUBAO_VERIFIED_VOICES.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.label}（{v.tag}）
                          </option>
                        ))
                      : OPENAI_TTS_VOICES.map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))}
                    <option value="__custom__">自定义 Speaker ID</option>
                  </select>

                  <button
                    type="button"
                    onClick={() => void handlePreviewTts()}
                    disabled={testingTts}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-pink-300/70 bg-pink-50 px-2.5 py-1.5 text-[11.5px] font-semibold text-pink-700 transition hover:bg-pink-100 disabled:opacity-50 dark:border-pink-400/40 dark:bg-pink-500/20 dark:text-pink-200"
                  >
                    {testingTts ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : ttsPreviewPlaying ? (
                      <Square className="h-3 w-3 fill-current" />
                    ) : (
                      <Play className="h-3 w-3 fill-current" />
                    )}
                    <span>{ttsPreviewPlaying ? '停止' : '试听一句'}</span>
                  </button>
                </div>

                <input
                  type="text"
                  value={draft.live2dCompanion.ttsVoice}
                  onChange={(e) => updateCompanion({ ttsVoice: e.target.value })}
                  placeholder={
                    draft.live2dCompanion.ttsProvider === 'openai'
                      ? DEFAULT_OPENAI_TTS_VOICE
                      : DEFAULT_DOUBAO_TTS_VOICE
                  }
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11.5px] outline-none dark:border-slate-700 dark:bg-slate-800"
                />

                {ttsTestResult && (
                  <div
                    className={`flex items-start gap-1.5 rounded-lg p-2 text-[11.5px] ${
                      ttsTestResult.ok
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                        : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                    }`}
                  >
                    {ttsTestResult.ok ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="break-words">{ttsTestResult.msg}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Companion Memory & Watch History */}
            <div className="vs-liquid-card space-y-3 rounded-2xl p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-teal-500 text-white shadow-sm">
                    <BookOpenText className="h-3.5 w-3.5" />
                  </div>
                  <div>
                    <div className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                      陪看记忆与观看历史
                    </div>
                    <div className="text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
                      达到真实观看时长后静默浓缩进 companion_memory.md，并周期性同步 B 站云端历史（保留本地精确计时）
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.companionMemoryEnabled}
                  aria-label="自动更新陪看记忆"
                  onClick={() =>
                    updateDraft((prev) => ({
                      ...prev,
                      companionMemoryEnabled: !prev.companionMemoryEnabled,
                    }))
                  }
                  className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
                    draft.companionMemoryEnabled
                      ? 'bg-emerald-600'
                      : 'bg-slate-300 dark:bg-slate-600'
                  }`}
                  title={draft.companionMemoryEnabled ? '关闭自动记忆更新' : '开启自动记忆更新'}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                      draft.companionMemoryEnabled ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
                  <span>深度观看触发阈值</span>
                  <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                    当前：{draft.memoryWatchThresholdMinutes} 分钟
                  </span>
                </div>
                <div className="vs-liquid-segmented grid grid-cols-4 gap-1 rounded-xl p-0.5">
                  {MEMORY_WATCH_THRESHOLD_OPTIONS.map((mins) => {
                    const active = draft.memoryWatchThresholdMinutes === mins;
                    return (
                      <button
                        key={mins}
                        type="button"
                        onClick={() =>
                          updateDraft((prev) => ({
                            ...prev,
                            memoryWatchThresholdMinutes: mins,
                          }))
                        }
                        className={`rounded-lg py-1.5 text-[11px] font-medium transition ${
                          active
                            ? 'vs-liquid-segmented-active text-slate-900 dark:text-white'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        {mins} 分钟
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2 rounded-xl bg-slate-50/90 p-2.5 dark:bg-slate-800/60">
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[11.5px] font-medium text-slate-700 dark:text-slate-200">
                    <input
                      type="checkbox"
                      checked={draft.syncBilibiliHistory}
                      onChange={(e) =>
                        updateDraft((prev) => ({
                          ...prev,
                          syncBilibiliHistory: e.target.checked,
                        }))
                      }
                      className="accent-emerald-600"
                    />
                    <span>自动同步 B 站云端历史（每 6 小时）</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleSyncBilibiliHistory()}
                    disabled={syncingHistory}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-300/70 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-500/35 dark:bg-emerald-500/20 dark:text-emerald-200"
                  >
                    {syncingHistory ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3 w-3" />
                    )}
                    <span>立即同步</span>
                  </button>
                </div>
                <div className="flex items-center justify-between text-[10.5px] text-slate-500 dark:text-slate-400">
                  <span>已记录 {historyCount} 条观看历史</span>
                  <span>上次同步：{formattedLastSync}</span>
                </div>
                {historySyncResult && (
                  <div
                    className={`flex items-start gap-1.5 rounded-lg p-1.5 text-[11px] ${
                      historySyncResult.ok
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                        : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                    }`}
                  >
                    {historySyncResult.ok ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="break-words">{historySyncResult.msg}</span>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300">
                  <span className="font-mono font-semibold">companion_memory.md</span>
                  <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                    {memoryDraft.length} / {MAX_COMPANION_MEMORY_CHARS} 字
                  </span>
                </div>
                <textarea
                  value={memoryDraft}
                  onChange={(e) => {
                    setMemoryDraft(e.target.value);
                    setMemoryDirty(true);
                    setMemoryStatus(null);
                  }}
                  rows={6}
                  placeholder={`## 兴趣偏好\n- \n\n## 常看 UP 主与风格\n- \n\n## 近期深度观看\n- \n\n## 陪看互动风格\n- `}
                  className="vs-scroll w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-slate-800 outline-none focus:border-emerald-500 focus:bg-white dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleSaveMemory()}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11.5px] font-semibold text-white transition hover:bg-emerald-700"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>保存记忆</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportMemory}
                    className="vs-liquid-pill inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium text-slate-700 dark:text-slate-200"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>导出 .md</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleClearMemory()}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-300/60 bg-rose-500/10 px-2.5 py-1.5 text-[11.5px] font-medium text-rose-700 transition hover:bg-rose-500/20 dark:border-rose-500/30 dark:text-rose-200"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>清空记忆</span>
                  </button>
                </div>
                {memoryStatus && (
                  <div
                    className={`flex items-start gap-1.5 rounded-lg p-1.5 text-[11px] ${
                      memoryStatus.ok
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                        : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                    }`}
                  >
                    {memoryStatus.ok ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="break-words">{memoryStatus.msg}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Mandatory Attribution (CC BY-NC-SA 4.0) */}
            <div className="vs-liquid-card-soft rounded-2xl px-3 py-2.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
              版权说明：Live2D 模型基于 <strong className="font-semibold text-slate-700 dark:text-slate-200">ZipZipPipe</strong> 原画与{' '}
              <code className="rounded bg-black/5 px-1 py-0.5 font-mono text-[10.5px] dark:bg-white/10">
                iswhater/gemini-neko-live2d
              </code>
              （CC BY-NC-SA 4.0，仅限个人非商业使用）。
            </div>
          </div>
        )}

        {section === 'general' && (
          <div className="space-y-3">
            {/* Bilibili Eye-Care & Apple Liquid Glass Theme Controls */}
            <div className="vs-liquid-card space-y-3 rounded-2xl p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <div className="vs-emblem-badge mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl text-white">
                    <Palette className="h-3.5 w-3.5" />
                  </div>
                  <div>
                    <div className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                      B站护眼与液态玻璃主题
                    </div>
                    <div className="text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                      {hasCartoonPresets
                        ? '水彩卡通护眼壁纸 + Apple 液态玻璃卡片，播放器画面保持 100% 原始清晰'
                        : '柔和护眼纯色背景 + Apple 液态玻璃卡片，播放器画面保持 100% 原始清晰'}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.bilibiliTheme.enabled}
                  onClick={() =>
                    handleBiliThemePatch({ enabled: !draft.bilibiliTheme.enabled })
                  }
                  className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${
                    draft.bilibiliTheme.enabled
                      ? 'bg-emerald-600'
                      : 'bg-slate-300 dark:bg-slate-600'
                  }`}
                  title={draft.bilibiliTheme.enabled ? '关闭B站护眼主题' : '开启B站护眼主题'}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                      draft.bilibiliTheme.enabled ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              {/* Preset Cards */}
              <div className="space-y-1.5">
                <div className="text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
                  {hasCartoonPresets
                    ? '壁纸与护眼配色预设（点击即刻生效）'
                    : '护眼配色预设（点击即刻生效）'}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {availableBiliPresets.map((preset) => {
                    const selected =
                      draft.bilibiliTheme.enabled &&
                      effectiveBiliPreset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          handleBiliThemePatch({ enabled: true, preset: preset.id })
                        }
                        className={`flex flex-col gap-1.5 rounded-xl border p-2 text-left transition ${
                          selected
                            ? 'border-emerald-500/80 bg-emerald-500/10 shadow-sm dark:border-emerald-400/70'
                            : 'border-slate-200/70 bg-white/55 hover:bg-white/85 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span
                            className="h-5 w-10 rounded-lg border border-white/80 shadow-inner"
                            style={{
                              background: `linear-gradient(135deg, ${preset.swatchColors[0]} 0%, ${preset.swatchColors[1]} 55%, ${preset.swatchColors[2]} 100%)`,
                            }}
                          />
                          {selected ? (
                            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-emerald-600 text-white">
                              <Check className="h-2.5 w-2.5" />
                            </span>
                          ) : preset.isCartoon ? (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-black/5 px-1.5 py-0.5 text-[9.5px] font-medium text-slate-500 dark:bg-white/10 dark:text-slate-300">
                              <Sparkles className="h-2.5 w-2.5" />
                              插画
                            </span>
                          ) : null}
                        </div>
                        <div>
                          <div className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                            {preset.label}
                          </div>
                          <div className="mt-0.5 text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
                            {preset.description}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Glass Intensity & Performance Selector */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
                    液态玻璃强度与性能
                  </span>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400">
                    {GLASS_STRENGTH_OPTIONS.find(
                      (o) => o.id === draft.bilibiliTheme.glassStrength
                    )?.description ?? ''}
                  </span>
                </div>
                <div className="vs-liquid-segmented grid grid-cols-4 gap-1 rounded-xl p-0.5">
                  {GLASS_STRENGTH_OPTIONS.map((opt) => {
                    const active = draft.bilibiliTheme.glassStrength === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          handleBiliThemePatch({ enabled: true, glassStrength: opt.id })
                        }
                        className={`rounded-lg py-1.5 text-[11.5px] font-medium transition ${
                          active
                            ? 'vs-liquid-segmented-active text-slate-900 dark:text-white'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                        }`}
                        title={opt.description}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Bilibili Display Mode Selector (Inline above Danmaku vs Floating Window) */}
            {isBilibiliPage && onChangeDisplayMode && (
              <div className="vs-liquid-card space-y-2 rounded-2xl p-3">
                <div>
                  <div className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                    B站页面显示方式
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    默认以折叠卡片嵌入在弹幕列表上方，也可随时一键切换悬浮窗
                  </div>
                </div>
                <div className="vs-liquid-segmented grid grid-cols-2 gap-1 rounded-xl p-0.5">
                  {(
                    [
                      ['inline', '嵌入弹幕列表上方'],
                      ['floating', '右侧悬浮窗'],
                    ] as const
                  ).map(([modeId, label]) => {
                    const active = displayModePreference === modeId;
                    return (
                      <button
                        key={modeId}
                        type="button"
                        onClick={() => onChangeDisplayMode(modeId)}
                        className={`rounded-lg py-1.5 text-[11.5px] font-medium transition ${
                          active
                            ? 'vs-liquid-segmented-active text-slate-900 dark:text-white'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* General Card Appearance, Geometry & Cache */}
            <div className="vs-liquid-card space-y-3 rounded-2xl p-3">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-slate-700 dark:text-slate-200">
                  VideoSider 卡片浅色 / 深色模式
                </label>
                <select
                  value={draft.theme}
                  onChange={(e) =>
                    updateDraft((prev) => ({ ...prev, theme: e.target.value as ThemeMode }))
                  }
                  className="vs-liquid-input w-full rounded-xl px-2.5 py-1.5 text-[12.5px] outline-none"
                >
                  <option value="system">跟随系统</option>
                  <option value="light">浅色液态玻璃</option>
                  <option value="dark">深色烟熏玻璃</option>
                </select>
              </div>

              <div className="border-t border-slate-200/60 pt-3 dark:border-white/10">
                <button
                  type="button"
                  onClick={() => void onResetCardGeometry()}
                  className="vs-liquid-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium text-slate-700 dark:text-slate-200"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>归位右侧默认位置与大小</span>
                </button>
              </div>

              <div className="border-t border-slate-200/60 pt-3 dark:border-white/10">
                <button
                  type="button"
                  onClick={() => void onClearExtensionCache()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-rose-300/60 bg-rose-500/10 px-3 py-1.5 text-[12px] font-medium text-rose-700 transition hover:bg-rose-500/20 dark:border-rose-500/30 dark:text-rose-200"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>清空本地已缓存的视频字幕与对话记录</span>
                </button>
              </div>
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
