"""Conservative two-speaker baseline. No reference transcripts, identity lookup, or model downloads."""

from __future__ import annotations

import re
import unicodedata
import numpy as np

UNKNOWN = "unknown"


def anchor(text):
    t = " " + " ".join(re.findall(r"\w+", unicodedata.normalize("NFC", text.lower()))) + " "
    # Role-specific service language only. Do not look at complaint, sentiment or priority labels.
    agent = re.search(
        r" (?:tổng đài .{0,35}xin (?:chào|nghe)|em (?:có thể |xin phép )?(?:hỗ trợ|kiểm tra cho)|bên em (?:sẽ|đã|đang|có thể)|(?:anh|chị|anh chị) vui lòng|cho em xin (?:mã|số|thông tin)|quý khách|em xin (?:chào|phép|xác nhận|ghi nhận)|em (?:sẽ|đang) (?:kiểm tra|hỗ trợ|chuyển)|(?:anh|chị) (?:cho em|cung cấp giúp em)|em có thể giúp gì) ",
        t,
    )
    customer = re.search(
        r" (?:(?:anh|chị|tôi|mình) (?:muốn (?:hỏi|biết|đổi|đặt|mua|đăng ký|hủy)|cần (?:hỏi|đổi|đặt|mua|đăng ký)|gọi (?:để|đến)|đặt (?:hàng|đơn)|có (?:đặt|mua))|bên (?:bạn|em) (?:kiểm tra|xem) giúp (?:tôi|anh|chị)|(?:kiểm tra|xem|tra cứu|hỗ trợ|giải thích|tư vấn) (?:giúp|giùm|cho) (?:tôi|mình)|(?:đơn hàng|tài khoản|hợp đồng|thuê bao|chuyến bay) của (?:tôi|mình)|(?:em|bạn) (?:kiểm tra|xem|tra cứu|tư vấn) (?:giúp|giùm) (?:anh|chị)) ",
        t,
    )
    if bool(agent) == bool(customer):
        return UNKNOWN
    return "agent" if agent else "customer"


def orient(clusters, texts):
    """Only infer roles from textual anchors with a unique consistent orientation."""
    votes = set()
    evidence = set()
    for c, text in zip(clusters, texts, strict=True):
        role = anchor(text)
        if c in (0, 1) and role != UNKNOWN:
            evidence.add(c)
            votes.add(c if role == "agent" else 1 - c)
    if len(votes) != 1 or evidence != {0, 1}:
        return [UNKNOWN] * len(clusters)
    agent = votes.pop()
    return [UNKNOWN if c not in (0, 1) else "agent" if c == agent else "customer" for c in clusters]


def attribute(clusters, texts):
    """Keep local evidence when there is no unique call-level mapping.

    Never propagate contradictory votes. Short or acoustically rejected segments
    remain unknown. A single one-sided service phrase does not orient a call.
    """
    result = orient(clusters, texts)
    if any(role != UNKNOWN for role in result):
        return result
    local = [anchor(t) if c in (0, 1) else UNKNOWN for c, t in zip(clusters, texts, strict=True)]
    if {"agent", "customer"}.issubset(local):
        return local
    return result


def vector(x, sr):
    # Average short-time log-spectral shape on energetic frames only.
    frame, step = round(0.03 * sr), round(0.015 * sr)
    if x.size < 0.45 * sr:
        return None
    frames = np.lib.stride_tricks.sliding_window_view(x, frame)[::step]
    frames = frames[:: max(1, len(frames) // 300)]
    power = np.mean(frames**2, axis=1)
    frames = frames[power > max(1e-7, 0.05 * power.max())]
    if len(frames) < 12:
        return None
    freq = np.fft.rfftfreq(frame, 1 / sr)
    spec = abs(np.fft.rfft(frames * np.hanning(frame), axis=1)) ** 2
    bins = np.geomspace(80, min(sr * 0.47, 3900), 19)
    bank = np.stack(
        [np.log(1e-8 + spec[:, (freq >= lo) & (freq < hi)].sum(axis=1)) for lo, hi in zip(bins, bins[1:])],
        axis=1,
    )
    return np.median(bank - bank.mean(axis=1, keepdims=True), axis=0)


def cluster(wave, sr, segments):
    """Experimental clustering of whole ASR segments, not frame-level overlap detection."""
    out = [-1] * len(segments)
    if sr < 8000 or len(segments) < 4 or len(segments) > 1800:
        return out
    data = []
    for i, t in enumerate(segments):
        start, end = max(0, round(t.start * sr)), min(wave.size, round(t.end * sr))
        v = vector(wave[start:end], sr)
        if v is not None and np.isfinite(v).all():
            data.append((i, v))
    if len(data) < 4:
        return out
    x = np.stack([a for _, a in data])
    x -= x.mean(axis=0)
    u, s, _ = np.linalg.svd(x, full_matrices=False)
    if s[0] < 1e-6 or s[0] ** 2 < 0.35 * (s @ s):
        return out
    centers = x[[u[:, 0].argmin(), u[:, 0].argmax()]]
    for _ in range(20):
        dist = np.linalg.norm(x[:, None, :] - centers, axis=2)
        label = dist.argmin(axis=1)
        if min(np.bincount(label, minlength=2)) < 2:
            return out
        nxt = np.stack([x[label == k].mean(axis=0) for k in (0, 1)])
        if np.allclose(nxt, centers):
            break
        centers = nxt
    margin = np.abs(dist[:, 0] - dist[:, 1]) / (dist.sum(axis=1) + 1e-8)
    if np.median(margin) < 0.18:
        return out
    for idx, (i, _) in enumerate(data):
        if margin[idx] >= 0.15:
            out[i] = int(label[idx])
    return out


def align(turns, segments):
    """Exclude mixed/short overlap. Anonymous cluster numbers carry no semantic role."""
    keys = sorted({spk for _, _, spk in turns})
    if len(keys) != 2:
        return [-1] * len(segments)
    result = []
    for seg in segments:
        dur = seg.end - seg.start
        overlap = [
            sum(max(0.0, min(seg.end, e) - max(seg.start, s)) for s, e, k in turns if k == spk)
            for spk in keys
        ]
        if dur < 0.45 or max(overlap) < 0.65 * dur or min(overlap) > 0.15 * dur:
            result.append(-1)
        else:
            result.append(int(overlap[1] > overlap[0]))
    return result
