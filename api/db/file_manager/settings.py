"""
全局配置（app_settings 单行表）的读写。
"""

from __future__ import annotations

import logging
import json


logger = logging.getLogger(__name__)


class SettingsMixin:
    """全局配置（app_settings 单行表）的读写。（DatabaseManager 继承本 mixin）。"""

    def get_app_settings(self) -> dict:
        """全局配置（单行 JSON）；缺失或损坏时返回空字典，由调用方套默认值。"""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT settings FROM app_settings WHERE id = 1")
        row = cursor.fetchone()
        conn.close()
        if not row or not row[0]:
            return {}
        try:
            data = json.loads(row[0])
            return data if isinstance(data, dict) else {}
        except (TypeError, json.JSONDecodeError):
            return {}

    def save_app_settings(self, settings: dict) -> dict:
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "UPDATE app_settings SET settings = ? WHERE id = 1",
            (json.dumps(settings, ensure_ascii=False),),
        )
        conn.commit()
        conn.close()
        return settings
