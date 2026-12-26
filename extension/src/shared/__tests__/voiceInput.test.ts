import { describe, expect, it } from 'vitest';
import {
  arrayBufferToBase64,
  base64ToUint8Array,
  extensionFromAudioMimeType,
  formatRecordingDuration,
  INITIAL_VOICE_INPUT_STATE,
  insertTranscriptIntoInput,
  mapMicrophoneErrorToMessage,
  pickSupportedAudioMimeType,
  voiceInputReducer,
} from '../voiceInput';

describe('Voice Input State Machine', () => {
  it('transitions cleanly through idle -> recording -> transcribing -> idle', () => {
    let state = INITIAL_VOICE_INPUT_STATE;
    expect(state.phase).toBe('idle');

    state = voiceInputReducer(state, { type: 'START_RECORDING' });
    expect(state).toEqual({ phase: 'recording', elapsedSec: 0, error: null });

    state = voiceInputReducer(state, { type: 'TICK', elapsedSec: 4 });
    expect(state).toEqual({ phase: 'recording', elapsedSec: 4, error: null });

    state = voiceInputReducer(state, { type: 'START_TRANSCRIBING' });
    expect(state).toEqual({ phase: 'transcribing', elapsedSec: 4, error: null });

    state = voiceInputReducer(state, { type: 'TRANSCRIBE_SUCCESS' });
    expect(state).toEqual({ phase: 'idle', elapsedSec: 0, error: null });
  });

  it('handles cancel and actionable error recovery', () => {
    let state = voiceInputReducer(INITIAL_VOICE_INPUT_STATE, { type: 'START_RECORDING' });
    state = voiceInputReducer(state, { type: 'CANCEL' });
    expect(state.phase).toBe('idle');

    state = voiceInputReducer(state, { type: 'FAIL', error: '无法连接 Companion' });
    expect(state).toEqual({ phase: 'error', elapsedSec: 0, error: '无法连接 Companion' });

    state = voiceInputReducer(state, { type: 'CLEAR_ERROR' });
    expect(state).toEqual({ phase: 'idle', elapsedSec: 0, error: null });
  });
});

describe('Voice Input Helpers & Textarea Insertion', () => {
  it('selects preferred audio mime type with graceful fallback', () => {
    expect(pickSupportedAudioMimeType((m) => m === 'audio/webm;codecs=opus')).toBe(
      'audio/webm;codecs=opus'
    );
    expect(pickSupportedAudioMimeType((m) => m === 'audio/mp4')).toBe('audio/mp4');
    expect(pickSupportedAudioMimeType(() => false)).toBeUndefined();
    expect(extensionFromAudioMimeType('audio/webm;codecs=opus')).toBe('webm');
    expect(extensionFromAudioMimeType('audio/ogg;codecs=opus')).toBe('ogg');
    expect(extensionFromAudioMimeType('audio/mp4')).toBe('m4a');
  });

  it('formats recording duration and maps microphone errors to Chinese guidance', () => {
    expect(formatRecordingDuration(3)).toBe('00:03');
    expect(formatRecordingDuration(75)).toBe('01:15');

    const denied = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    expect(mapMicrophoneErrorToMessage(denied)).toContain('麦克风权限');

    const missing = Object.assign(new Error('No mic'), { name: 'NotFoundError' });
    expect(mapMicrophoneErrorToMessage(missing)).toContain('未检测到可用的麦克风');
  });

  it('inserts or appends recognized speech cleanly into chat textarea and computes caret position', () => {
    // Empty input
    expect(insertTranscriptIntoInput('', '  解释一下刚才那段代码  ')).toEqual({
      nextValue: '解释一下刚才那段代码',
      nextCaretPos: 10,
    });

    // Append Chinese after existing Chinese (no awkward space)
    expect(insertTranscriptIntoInput('请问', '这个公式什么意思？')).toEqual({
      nextValue: '请问这个公式什么意思？',
      nextCaretPos: 11,
    });

    // Insert English between English words (adds clean spaces)
    expect(insertTranscriptIntoInput('Explain React', 'hooks', 13, 13)).toEqual({
      nextValue: 'Explain React hooks',
      nextCaretPos: 19,
    });

    // Replace selected span in the middle
    expect(insertTranscriptIntoInput('帮我总结一下这段内容', '解释', 2, 4)).toEqual({
      nextValue: '帮我解释一下这段内容',
      nextCaretPos: 4,
    });
  });

  it('round-trips multi-chunk binary audio buffers via base64 safely', () => {
    const raw = new Uint8Array(70_000);
    for (let i = 0; i < raw.length; i++) {
      raw[i] = i % 251;
    }
    const encoded = arrayBufferToBase64(raw.buffer);
    const decoded = base64ToUint8Array(encoded);
    expect(decoded.length).toBe(raw.length);
    expect(decoded[0]).toBe(raw[0]);
    expect(decoded[35_000]).toBe(raw[35_000]);
    expect(decoded[69_999]).toBe(raw[69_999]);
  });
});
