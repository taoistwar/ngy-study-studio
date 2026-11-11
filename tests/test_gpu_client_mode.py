"""客户端模式（--client）开关的回归测试：纯函数，不碰模型与数据库。"""

import importlib

import api.gpu_idle as gpu_idle


def test_client_mode_toggle():
    original = gpu_idle.is_client_mode()
    try:
        gpu_idle.set_client_mode(True)
        assert gpu_idle.is_client_mode() is True
        gpu_idle.set_client_mode(False)
        assert gpu_idle.is_client_mode() is False
    finally:
        gpu_idle.set_client_mode(original)


def test_client_mode_reads_env(monkeypatch):
    monkeypatch.delenv("STUDY_CLIENT_MODE", raising=False)
    mod = importlib.reload(gpu_idle)
    assert mod.is_client_mode() is False

    monkeypatch.setenv("STUDY_CLIENT_MODE", "1")
    mod = importlib.reload(gpu_idle)
    assert mod.is_client_mode() is True
