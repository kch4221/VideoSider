import type {
  BackgroundRequest,
  CompanionHealthResult,
  CompanionJobResult,
  PlaybackTimeResponse,
  StreamPortEvent,
  SubtitleFetchResponse,
  TestProviderResponse,
} from '../shared/messages';
import type {
  LlmMessage,
  ProviderProfile,
  SttSettings,
  SubtitleTrack,
  VideoInfo,
} from '../shared/types';

function sendBg<T>(message: BackgroundRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response: T) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

export async function getActiveVideo(): Promise<VideoInfo | null> {
  const resp = await sendBg<{ ok: boolean; video?: VideoInfo | null }>({
    type: 'GET_ACTIVE_VIDEO',
  });
  return resp?.ok ? (resp.video ?? null) : null;
}

export async function seekActiveVideo(seconds: number, tabId?: number): Promise<boolean> {
  const resp = await sendBg<{ ok: boolean }>({
    type: 'SEEK_ACTIVE_VIDEO',
    seconds,
    tabId,
  });
  return Boolean(resp?.ok);
}

export async function getPlaybackTime(tabId?: number): Promise<PlaybackTimeResponse> {
  try {
    const resp = await sendBg<PlaybackTimeResponse>({
      type: 'GET_PLAYBACK_TIME',
      tabId,
    });
    return resp ?? { ok: false, currentTime: 0, duration: 0, paused: true };
  } catch {
    return { ok: false, currentTime: 0, duration: 0, paused: true };
  }
}

export async function fetchPlatformSubtitles(video: VideoInfo): Promise<SubtitleFetchResponse> {
  return sendBg<SubtitleFetchResponse>({
    type: 'FETCH_PLATFORM_SUBTITLES',
    video,
  });
}

export async function fetchSubtitleTrack(
  video: VideoInfo,
  track: SubtitleTrack
): Promise<SubtitleFetchResponse> {
  return sendBg<SubtitleFetchResponse>({
    type: 'FETCH_SUBTITLE_TRACK',
    video,
    track,
  });
}

export async function testLlmProvider(provider: ProviderProfile): Promise<TestProviderResponse> {
  return sendBg<TestProviderResponse>({
    type: 'TEST_LLM_PROVIDER',
    provider,
  });
}

export async function checkCompanionHealth(companionUrl: string): Promise<CompanionHealthResult> {
  return sendBg<CompanionHealthResult>({
    type: 'COMPANION_HEALTH',
    companionUrl,
  });
}

export async function startCompanionTranscribe(
  video: VideoInfo,
  stt: SttSettings,
  force = false
): Promise<CompanionJobResult> {
  return sendBg<CompanionJobResult>({
    type: 'COMPANION_START_TRANSCRIBE',
    video,
    stt,
    force,
  });
}

export async function pollCompanionJob(
  companionUrl: string,
  jobId: string
): Promise<CompanionJobResult> {
  return sendBg<CompanionJobResult>({
    type: 'COMPANION_POLL_JOB',
    companionUrl,
    jobId,
  });
}

export async function clearCompanionCache(
  companionUrl: string
): Promise<{ ok: boolean; data?: { cleared: number }; error?: string }> {
  return sendBg({
    type: 'COMPANION_CLEAR_CACHE',
    companionUrl,
  });
}

export interface StreamHandle {
  abort: () => void;
}

export function startLlmStream(
  provider: ProviderProfile,
  messages: LlmMessage[],
  callbacks: {
    onDelta: (chunk: string) => void;
    onDone: () => void;
    onError: (error: string) => void;
  }
): StreamHandle {
  const port = chrome.runtime.connect({ name: 'videosider-llm-stream' });
  const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let settled = false;

  const cleanup = () => {
    if (!settled) {
      settled = true;
      try {
        port.disconnect();
      } catch {
        // already disconnected
      }
    }
  };

  port.onMessage.addListener((event: StreamPortEvent) => {
    if (event.requestId !== requestId) return;
    if (event.type === 'DELTA') {
      callbacks.onDelta(event.text);
    } else if (event.type === 'DONE') {
      cleanup();
      callbacks.onDone();
    } else if (event.type === 'ERROR') {
      cleanup();
      callbacks.onError(event.error);
    }
  });

  port.onDisconnect.addListener(() => {
    if (!settled) {
      settled = true;
      const errMsg = chrome.runtime.lastError?.message;
      if (errMsg) {
        callbacks.onError(`流式连接中断: ${errMsg}`);
      } else {
        callbacks.onDone();
      }
    }
  });

  port.postMessage({
    type: 'START_STREAM',
    requestId,
    provider,
    messages,
  });

  return {
    abort: () => {
      if (!settled) {
        try {
          port.postMessage({ type: 'ABORT_STREAM', requestId });
        } catch {
          // ignore
        }
        cleanup();
      }
    },
  };
}
