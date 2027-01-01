from types import SimpleNamespace as S
import numpy as np
from app.role_attribution import align, cluster, orient, anchor
from app.adapters.diarization import SpectralDiarizer


def test_customer_first_and_cluster_permutation():
    texts = ["Tôi muốn hỏi", "Cho em xin mã đơn", "Dạ", "vâng"]
    for labels in ([0, 1, 0, -1], [1, 0, 1, -1]):
        assert orient(labels, texts) == ["customer", "agent", "customer", "unknown"]
    assert anchor("Bên em kiểm tra giúp tôi") == "customer"
    assert orient([1, 0], ["Dạ", "Quý khách"]) == ["unknown"] * 2
    assert orient([0, 1, 1], texts[:2] + ["Tôi muốn hỏi"]) == ["unknown"] * 3


def test_overlap_and_silence():
    segs = [S(start=i, end=i + 1, text="") for i in range(4)]
    assert align([(0, 2, "a"), (1, 3, "b")], segs) == [0, -1, 1, -1]
    assert align([(0, 2, "a")], segs) == [-1] * 4
    x = np.zeros(64000)
    assert cluster(x, 16000, segs) == [-1] * 4
    assert SpectralDiarizer().diarize(x, 16000, segs) is None


def test_spectral_keeps_uncertain_roles_anonymous():
    t = np.arange(16000) / 16000

    def voice(f):
        return np.sin(2 * np.pi * f * t).astype(np.float32)

    x = np.concatenate([voice(250), voice(1500)] * 3)
    segs = [S(start=i, end=i + 1, text="") for i in range(6)]
    dz = SpectralDiarizer()
    assert dz.diarize(x, 16000, segs) is None
    segs[0].text = "Tôi muốn hỏi"
    segs[1].text = "Cho em xin mã"
    assert dz.diarize(x, 16000, segs) == ["customer", "agent"] * 3


def test_conflicting_clusters_do_not_propagate_local_evidence():
    from app.role_attribution import attribute

    text = ["Đơn hàng của tôi", "Em xin xác nhận", "Dạ", "Em sẽ kiểm tra", "Tôi muốn hỏi"]
    assert attribute([0, 0, 1, 1, -1], text) == ["customer", "agent", "unknown", "agent", "unknown"]
    assert attribute([0, 1], ["Tôi muốn hỏi", "Dạ"]) == ["unknown"] * 2
    assert anchor("Em xin chào tôi muốn đổi") == "unknown"
    assert anchor("Bên em còn hàng không") == "unknown"


def test_register_requires_independent_evidence_and_cluster_consistency():
    from app.role_attribution import attribute

    texts = ["Tôi đã đặt", "Dạ chị", "Cho tôi xem", "Anh chờ em ạ", "được", "dạ"]
    ids = [1, 0, 1, 0, 1, -1]
    assert attribute(ids, texts) == ["customer", "agent", "customer", "agent", "customer", "unknown"]
    assert attribute([0, 0, 1, 0, 1, -1], texts) == ["unknown"] * 6
    assert attribute(ids, [texts[0], *texts[1:2], texts[0], *texts[3:]]) == ["unknown"] * 6
    assert attribute([0, 1, 0, 1], ["Tôi", "Dạ", "tôi", "ạ"]) == ["unknown"] * 4


def test_one_sided_evidence_never_assigns_the_opposite_voice():
    from app.role_attribution import attribute, register_evidence

    assert register_evidence("Tổng đài") == "unknown"
    assert attribute([1, 0, 1, 0], ["Em xin phép", "alo", "Em sẽ hỗ trợ", "ok"]) == [
        "agent",
        "unknown",
        "agent",
        "unknown",
    ]
