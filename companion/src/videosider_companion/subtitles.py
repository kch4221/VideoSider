from __future__ import annotations

import html
import json
import re
from typing import Any

from .audio import build_ytdlp_common_opts, is_youtube_url
from .models import SubtitlesResponse, TranscriptSegment

DEFAULT_SUBTITLE_LANG_PRIORITY = [
    "zh-Hans",
    "zh-CN",
    "zh-Hant",
    "zh-TW",
    "zh",
    "en",
    "en-US",
    "en-GB",
    "en-orig",
]

PREFERRED_SUBTITLE_EXTS = ("json3", "vtt", "srv3", "ttml", "srv2", "srv1", "xml")

_TAG_RE = re.compile(r"<[^>]+>")
_WHITESPACE_RE = re.compile(r"\s+")
_VTT_TIMESTAMP_RE = re.compile(
    r"(?P<start>(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*(?P<end>(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})"
)
_XML_TEXT_RE = re.compile(r"<text\b([^>]*)>([\s\S]*?)</text>", re.IGNORECASE)
_XML_P_RE = re.compile(r"<p\b([^>]*)>([\s\S]*?)</p>", re.IGNORECASE)
_ATTR_START_RE = re.compile(r'start="([\d.]+)"', re.IGNORECASE)
_ATTR_DUR_RE = re.compile(r'dur="([\d.]+)"', re.IGNORECASE)
_ATTR_T_RE = re.compile(r'\bt="(\d+)"', re.IGNORECASE)
_ATTR_D_RE = re.compile(r'\bd="(\d+)"', re.IGNORECASE)


def _clean_caption_text(raw: str) -> str:
    text = html.unescape(raw or "")
    text = _TAG_RE.sub("", text)
    text = text.replace("\u200b", "").replace("\ufeff", "")
    text = _WHITESPACE_RE.sub(" ", text).strip()
    return text


def _normalize_segments(segments: list[TranscriptSegment]) -> list[TranscriptSegment]:
    cleaned: list[TranscriptSegment] = []
    for seg in sorted(segments, key=lambda s: s.start):
        text = seg.text.strip()
        if not text:
            continue
        start = max(0.0, round(float(seg.start), 2))
        end = max(start, round(float(seg.end), 2))
        if cleaned:
            prev = cleaned[-1]
            # Deduplicate identical rolling ASR cues appearing within ~1.2s
            if prev.text == text and abs(prev.start - start) <= 1.2:
                prev.end = max(prev.end, end)
                continue
        cleaned.append(TranscriptSegment(start=start, end=end, text=text))
    return cleaned


def _parse_vtt_seconds(ts: str) -> float:
    parts = ts.replace(",", ".").split(":")
    if len(parts) == 3:
        h, m, s = parts
        return int(h) * 3600 + int(m) * 60 + float(s)
    if len(parts) == 2:
        m, s = parts
        return int(m) * 60 + float(s)
    return float(parts[0])


def parse_json3_subtitles(raw_text: str) -> list[TranscriptSegment]:
    """Parse YouTube json3 timedtext payload into normalized TranscriptSegments."""
    if not raw_text or not raw_text.strip():
        return []
    try:
        data = json.loads(raw_text)
    except Exception:
        return []
    if not isinstance(data, dict):
        return []
    events = data.get("events")
    if not isinstance(events, list):
        return []

    segments: list[TranscriptSegment] = []
    for ev in events:
        if not isinstance(ev, dict):
            continue
        t_start = ev.get("tStartMs")
        segs = ev.get("segs")
        if not isinstance(t_start, (int, float)) or not isinstance(segs, list):
            continue
        raw_line = "".join(
            str(s.get("utf8", "")) for s in segs if isinstance(s, dict)
        )
        text = _clean_caption_text(raw_line)
        if not text:
            continue
        start = max(0.0, float(t_start) / 1000.0)
        d_ms = ev.get("dDurationMs")
        dur = float(d_ms) / 1000.0 if isinstance(d_ms, (int, float)) and d_ms > 0 else 2.5
        segments.append(TranscriptSegment(start=start, end=start + dur, text=text))

    return _normalize_segments(segments)


def parse_vtt_subtitles(raw_text: str) -> list[TranscriptSegment]:
    """Parse WebVTT (including YouTube rolling auto-caption VTT) into normalized segments."""
    if not raw_text or not raw_text.strip():
        return []

    lines = raw_text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    segments: list[TranscriptSegment] = []
    i = 0
    n = len(lines)

    while i < n:
        line = lines[i].strip()
        match = _VTT_TIMESTAMP_RE.search(line)
        if not match:
            i += 1
            continue

        start = _parse_vtt_seconds(match.group("start"))
        end = _parse_vtt_seconds(match.group("end"))
        i += 1

        cue_lines: list[str] = []
        while i < n and lines[i].strip() != "":
            cue_lines.append(lines[i])
            i += 1

        cleaned_lines = [_clean_caption_text(cl) for cl in cue_lines]
        cleaned_lines = [cl for cl in cleaned_lines if cl]
        if not cleaned_lines:
            continue

        # YouTube auto-generated VTT often repeats the previous cue's text on line 1
        # and puts the newly spoken line on line 2. Strip repeated prefix line!
        if segments and len(cleaned_lines) >= 2 and cleaned_lines[0] == segments[-1].text:
            text = " ".join(cleaned_lines[1:]).strip()
        else:
            text = " ".join(cleaned_lines).strip()

        if not text:
            continue
        if segments and text == segments[-1].text and start <= segments[-1].end + 0.5:
            segments[-1].end = max(segments[-1].end, end)
            continue

        segments.append(TranscriptSegment(start=start, end=max(start, end), text=text))

    return _normalize_segments(segments)


def parse_srv3_xml_subtitles(raw_text: str) -> list[TranscriptSegment]:
    """Parse YouTube XML (<text start=... dur=...>) or srv3 (<p t=... d=...>) subtitles."""
    if not raw_text or not raw_text.strip():
        return []

    segments: list[TranscriptSegment] = []
    for m in _XML_TEXT_RE.finditer(raw_text):
        attrs, body = m.group(1), m.group(2)
        sm = _ATTR_START_RE.search(attrs)
        if not sm:
            continue
        dm = _ATTR_DUR_RE.search(attrs)
        start = float(sm.group(1))
        dur = float(dm.group(1)) if dm else 2.5
        text = _clean_caption_text(body)
        if text:
            segments.append(TranscriptSegment(start=start, end=start + dur, text=text))

    if segments:
        return _normalize_segments(segments)

    for m in _XML_P_RE.finditer(raw_text):
        attrs, body = m.group(1), m.group(2)
        tm = _ATTR_T_RE.search(attrs)
        if not tm:
            continue
        dm = _ATTR_D_RE.search(attrs)
        start = int(tm.group(1)) / 1000.0
        dur = int(dm.group(1)) / 1000.0 if dm else 2.5
        text = _clean_caption_text(body)
        if text:
            segments.append(TranscriptSegment(start=start, end=start + dur, text=text))

    return _normalize_segments(segments)


def parse_subtitle_content(raw_text: str, ext: str | None = None) -> list[TranscriptSegment]:
    """Dispatch subtitle content parsing by format extension or content sniffing."""
    if not raw_text or not raw_text.strip():
        return []

    ext_lower = (ext or "").lower().lstrip(".")
    stripped = raw_text.lstrip()

    if ext_lower == "json3" or stripped.startswith("{"):
        segs = parse_json3_subtitles(raw_text)
        if segs:
            return segs

    if ext_lower == "vtt" or stripped.upper().startswith("WEBVTT") or "-->" in raw_text[:400]:
        segs = parse_vtt_subtitles(raw_text)
        if segs:
            return segs

    if ext_lower in ("srv3", "srv2", "srv1", "xml", "ttml") or "<text" in raw_text or "<p " in raw_text:
        segs = parse_srv3_xml_subtitles(raw_text)
        if segs:
            return segs

    return []


def _is_translated_track(formats: list[dict[str, Any]]) -> bool:
    for fmt in formats:
        url = str(fmt.get("url") or "")
        if "tlang=" in url:
            return True
    return False


def _match_lang_key(
    available_keys: list[str], target: str, *, exact_only: bool = False
) -> str | None:
    target_lower = target.strip().lower()
    if not target_lower:
        return None
    for k in available_keys:
        if k.lower() == target_lower:
            return k
    if exact_only:
        return None
    for k in available_keys:
        kl = k.lower()
        if kl.startswith(f"{target_lower}-") or kl.startswith(f"{target_lower}_"):
            return k
    if "-" in target_lower:
        prefix = target_lower.split("-", 1)[0]
        for k in available_keys:
            if k.lower() == prefix or k.lower().startswith(f"{prefix}-"):
                return k
    return None


def _pick_from_keys(available_keys: list[str], lang_order: list[str]) -> str | None:
    for lang in lang_order:
        matched = _match_lang_key(available_keys, lang, exact_only=True)
        if matched:
            return matched
    for lang in lang_order:
        matched = _match_lang_key(available_keys, lang, exact_only=False)
        if matched:
            return matched
    return None


def _build_lang_order(preferred_language: str | None, video_language: str | None) -> list[str]:
    order: list[str] = []
    if preferred_language and preferred_language.strip():
        order.append(preferred_language.strip())
    for lang in DEFAULT_SUBTITLE_LANG_PRIORITY:
        if lang not in order:
            order.append(lang)
    if video_language and video_language.strip() and video_language.strip() not in order:
        order.append(video_language.strip())
    return order


def _sort_subtitle_formats(formats: list[dict[str, Any]]) -> list[dict[str, Any]]:
    def _rank(fmt: dict[str, Any]) -> int:
        ext = str(fmt.get("ext") or "").lower()
        try:
            return PREFERRED_SUBTITLE_EXTS.index(ext)
        except ValueError:
            return len(PREFERRED_SUBTITLE_EXTS)

    return sorted(
        [f for f in formats if isinstance(f, dict) and f.get("url")],
        key=_rank,
    )


def select_best_subtitle_track(
    info: dict[str, Any],
    preferred_language: str | None = None,
) -> tuple[str, bool, list[dict[str, Any]]] | None:
    """Choose the best subtitle track from yt-dlp info dict.

    Preference order:
    1. Official subtitles matching preferred_language / zh-Hans / zh-CN / zh-Hant / zh / en / video lang / first available
    2. Non-translated auto-generated captions (original ASR) matching language priority
    3. Any remaining auto-generated captions matching language priority
    """
    video_lang = info.get("language") if isinstance(info.get("language"), str) else None
    lang_order = _build_lang_order(preferred_language, video_lang)

    # 1. Official human-authored subtitles
    official = info.get("subtitles")
    if isinstance(official, dict) and official:
        valid_official = {
            k: _sort_subtitle_formats(v)
            for k, v in official.items()
            if isinstance(v, list) and _sort_subtitle_formats(v)
        }
        keys = list(valid_official.keys())
        matched = _pick_from_keys(keys, lang_order)
        if matched:
            return matched, False, valid_official[matched]
        if keys:
            first_key = keys[0]
            return first_key, False, valid_official[first_key]

    # 2. Auto-generated captions (prefer non-translated original ASR over machine-translated tlang=)
    auto = info.get("automatic_captions")
    if isinstance(auto, dict) and auto:
        valid_auto = {
            k: _sort_subtitle_formats(v)
            for k, v in auto.items()
            if isinstance(v, list) and _sort_subtitle_formats(v)
        }
        native_keys = [k for k, fmts in valid_auto.items() if not _is_translated_track(fmts)]
        all_keys = list(valid_auto.keys())

        # Prefer original ASR tracks first
        if native_keys:
            # Prefer exact/requested language or video original language (e.g. en-orig / zh-Hans)
            native_order: list[str] = []
            if preferred_language and preferred_language.strip():
                native_order.append(preferred_language.strip())
            if video_lang and video_lang.strip():
                native_order.append(f"{video_lang.strip()}-orig")
                native_order.append(video_lang.strip())
            for lang in lang_order:
                if lang not in native_order:
                    native_order.append(lang)
            matched = _pick_from_keys(native_keys, native_order)
            if matched:
                return matched, True, valid_auto[matched]
            return native_keys[0], True, valid_auto[native_keys[0]]

        # Fall back to translated auto-captions if no native track exists
        matched = _pick_from_keys(all_keys, lang_order)
        if matched:
            return matched, True, valid_auto[matched]
        if all_keys:
            first_key = all_keys[0]
            return first_key, True, valid_auto[first_key]

    return None


def _build_source_label(platform: str, is_auto: bool) -> str:
    if platform == "youtube":
        return "YouTube 自动字幕 (Companion)" if is_auto else "YouTube 字幕 (Companion)"
    return "B站自动字幕 (Companion)" if is_auto else "B站字幕 (Companion)"


def extract_subtitles(
    url: str,
    platform: str = "youtube",
    language: str | None = None,
    cookies_browser: str | None = None,
) -> SubtitlesResponse:
    """Fast Tier 1.5 subtitle extraction using yt-dlp (skip_download=True).

    Never raises for missing subtitles or transient failures — returns
    `SubtitlesResponse(found=False, segments=[])` so callers cleanly fall back to STT.
    """
    try:
        import yt_dlp  # type: ignore
    except ImportError:
        return SubtitlesResponse(found=False, segments=[])

    # Subtitle metadata does NOT need EJS JS challenge solving or HLS/DASH manifests.
    ydl_opts = build_ytdlp_common_opts(url, cookies_browser=cookies_browser, enable_js=False)
    ydl_opts.update(
        {
            "skip_download": True,
            "ignore_no_formats_error": True,
            "writesubtitles": True,
            "writeautomaticsub": True,
            "socket_timeout": 12,
            "retries": 1,
        }
    )
    if is_youtube_url(url):
        ydl_opts["extractor_args"] = {"youtube": {"skip": ["hls", "dash"]}}

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=False)
            if not isinstance(info, dict):
                return SubtitlesResponse(found=False, segments=[])

            picked = select_best_subtitle_track(info, preferred_language=language)
            if picked is None:
                return SubtitlesResponse(found=False, segments=[])

            lang_code, is_auto, formats = picked
            # Try preferred subtitle formats (json3 -> vtt -> srv3) until one yields segments
            for fmt in formats[:4]:
                sub_url = fmt.get("url")
                ext = fmt.get("ext")
                if not isinstance(sub_url, str) or not sub_url.strip():
                    continue
                try:
                    resp = ydl.urlopen(sub_url)
                    raw_bytes = resp.read()
                    raw_text = raw_bytes.decode("utf-8", errors="replace")
                except Exception:
                    continue

                segments = parse_subtitle_content(raw_text, ext=str(ext) if ext else None)
                if segments:
                    return SubtitlesResponse(
                        found=True,
                        segments=segments,
                        language=lang_code,
                        is_auto=is_auto,
                        source_label=_build_source_label(platform, is_auto),
                    )
    except Exception:
        return SubtitlesResponse(found=False, segments=[])

    return SubtitlesResponse(found=False, segments=[])
