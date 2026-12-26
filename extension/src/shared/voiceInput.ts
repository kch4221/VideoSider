export type VoiceInputPhase = 'idle' | 'recording' | 'transcribing' | 'error';

export interface VoiceInputState {
  phase: VoiceInputPhase;
  elapsedSec: number;
  error: string | null;
}

export type VoiceInputAction =
  | { type: 'START_RECORDING' }
  | { type: 'TICK'; elapsedSec: number }
  | { type: 'START_TRANSCRIBING' }
  | { type: 'TRANSCRIBE_SUCCESS' }
  | { type: 'FAIL'; error: string }
  | { type: 'CANCEL' }
  | { type: 'CLEAR_ERROR' };

export const INITIAL_VOICE_INPUT_STATE: VoiceInputState = {
  phase: 'idle',
  elapsedSec: 0,
  error: null,
};

export function voiceInputReducer(
  state: VoiceInputState,
  action: VoiceInputAction
): VoiceInputState {
  switch (action.type) {
    case 'START_RECORDING':
      return { phase: 'recording', elapsedSec: 0, error: null };
    case 'TICK':
      if (state.phase !== 'recording') return state;
      return { ...state, elapsedSec: Math.max(0, Math.floor(action.elapsedSec)) };
    case 'START_TRANSCRIBING':
      return { phase: 'transcribing', elapsedSec: state.elapsedSec, error: null };
    case 'TRANSCRIBE_SUCCESS':
      return { phase: 'idle', elapsedSec: 0, error: null };
    case 'FAIL':
      return { phase: 'error', elapsedSec: 0, error: action.error };
    case 'CANCEL':
      return { phase: 'idle', elapsedSec: 0, error: null };
    case 'CLEAR_ERROR':
      return state.phase === 'error'
        ? { phase: 'idle', elapsedSec: 0, error: null }
        : { ...state, error: null };
  }
}

export const PREFERRED_AUDIO_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
];

export function pickSupportedAudioMimeType(
  isTypeSupported?: (mime: string) => boolean
): string | undefined {
  const checker =
    isTypeSupported ??
    (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
      ? (mime: string) => MediaRecorder.isTypeSupported(mime)
      : undefined);

  if (!checker) return undefined;
  for (const mime of PREFERRED_AUDIO_MIME_TYPES) {
    try {
      if (checker(mime)) return mime;
    } catch {
      // ignore unsupported query error
    }
  }
  return undefined;
}

export function extensionFromAudioMimeType(mimeType?: string): string {
  const clean = (mimeType || '').toLowerCase();
  if (clean.includes('ogg')) return 'ogg';
  if (clean.includes('mp4') || clean.includes('m4a')) return 'm4a';
  if (clean.includes('wav')) return 'wav';
  if (clean.includes('mpeg') || clean.includes('mp3')) return 'mp3';
  return 'webm';
}

export function formatRecordingDuration(elapsedSec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(elapsedSec) ? elapsedSec : 0));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function mapMicrophoneErrorToMessage(err: unknown): string {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name ?? '')
      : '';
  const message =
    err instanceof Error ? err.message : typeof err === 'string' ? err : '';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /denied|permission/i.test(message)) {
    return '未获得麦克风权限：请在浏览器地址栏右侧允许当前网站使用麦克风后重试。';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '未检测到可用的麦克风设备，请检查系统音频输入设置。';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '麦克风正被其他应用占用或无法启动，请释放后重试。';
  }
  if (name === 'NotSupportedError' || name === 'SecurityError') {
    return '当前页面环境不支持录音（需要 HTTPS 页面与浏览器 MediaRecorder 支持）。';
  }
  return message ? `启动录音失败：${message}` : '无法启动麦克风录音，请重试。';
}

/**
 * Insert or append recognized speech text into the chat textarea cleanly,
 * adding a single space only when joining two ASCII/Latin word characters.
 */
export function insertTranscriptIntoInput(
  currentInput: string,
  recognizedText: string,
  selectionStart?: number | null,
  selectionEnd?: number | null
): { nextValue: string; nextCaretPos: number } {
  const clean = recognizedText.trim();
  if (!clean) {
    const caret =
      typeof selectionEnd === 'number' && selectionEnd >= 0
        ? Math.min(currentInput.length, selectionEnd)
        : currentInput.length;
    return { nextValue: currentInput, nextCaretPos: caret };
  }

  const start =
    typeof selectionStart === 'number' && selectionStart >= 0
      ? Math.min(currentInput.length, selectionStart)
      : currentInput.length;
  const end =
    typeof selectionEnd === 'number' && selectionEnd >= start
      ? Math.min(currentInput.length, selectionEnd)
      : start;

  const before = currentInput.slice(0, start);
  const after = currentInput.slice(end);

  const needsLeadingSpace =
    before.length > 0 && /[A-Za-z0-9]$/.test(before) && /^[A-Za-z0-9]/.test(clean);
  const needsTrailingSpace =
    after.length > 0 && /[A-Za-z0-9]$/.test(clean) && /^[A-Za-z0-9]/.test(after);

  const inserted = `${needsLeadingSpace ? ' ' : ''}${clean}${needsTrailingSpace ? ' ' : ''}`;
  const nextValue = `${before}${inserted}${after}`;
  const nextCaretPos = before.length + inserted.length;

  return { nextValue, nextCaretPos };
}

/**
 * Chunked ArrayBuffer -> base64 encoding safe for multi-megabyte recordings.
 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
