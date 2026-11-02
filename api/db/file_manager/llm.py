"""
大模型提供方（OpenAI 兼容）配置的读写。
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import List, Optional

from .records import LlmProviderRecord


logger = logging.getLogger(__name__)


class LlmMixin:
    """大模型提供方（OpenAI 兼容）配置的读写。（DatabaseManager 继承本 mixin）。"""

    def list_llm_providers(self) -> List[LlmProviderRecord]:
        """List all LLM providers."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """SELECT id, name, base_url, api_key, api_type, models_json, created_at, rpm
               FROM llm_providers ORDER BY created_at"""
        )
        rows = cursor.fetchall()
        conn.close()
        return [
            LlmProviderRecord(
                id=r["id"],
                name=r["name"],
                base_url=r["base_url"],
                api_key=r["api_key"],
                api_type=r["api_type"],
                models_json=r["models_json"],
                created_at=r["created_at"] or "",
                rpm=r["rpm"] or 0,
            )
            for r in rows
        ]

    def get_llm_provider(self, provider_id: str) -> Optional[LlmProviderRecord]:
        """Get one LLM provider by id."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """SELECT id, name, base_url, api_key, api_type, models_json, created_at, rpm
               FROM llm_providers WHERE id = ?""",
            (provider_id,),
        )
        row = cursor.fetchone()
        conn.close()
        if not row:
            return None
        return LlmProviderRecord(
            id=row["id"],
            name=row["name"],
            base_url=row["base_url"],
            api_key=row["api_key"],
            api_type=row["api_type"],
            models_json=row["models_json"],
            created_at=row["created_at"] or "",
            rpm=row["rpm"] or 0,
        )

    def add_llm_provider(
        self,
        name: str,
        base_url: str,
        api_key: str,
        api_type: str,
        models_json: str,
        rpm: int = 0,
    ) -> LlmProviderRecord:
        """Add an LLM provider. id is generated."""
        uid = str(uuid.uuid4())
        created = datetime.now(timezone.utc).isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """INSERT INTO llm_providers (id, name, base_url, api_key, api_type, models_json, created_at, rpm)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (uid, name, base_url, api_key, api_type, models_json, created, rpm),
        )
        conn.commit()
        conn.close()
        return LlmProviderRecord(
            id=uid,
            name=name,
            base_url=base_url,
            api_key=api_key,
            api_type=api_type,
            models_json=models_json,
            created_at=created,
            rpm=rpm,
        )

    def update_llm_provider(
        self,
        provider_id: str,
        name: Optional[str] = None,
        base_url: Optional[str] = None,
        api_key: Optional[str] = None,
        api_type: Optional[str] = None,
        models_json: Optional[str] = None,
        rpm: Optional[int] = None,
    ) -> bool:
        """Update an LLM provider. Returns True if updated."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, name, base_url, api_key, api_type, models_json, rpm FROM llm_providers WHERE id = ?",
            (provider_id,),
        )
        row = cursor.fetchone()
        if not row:
            conn.close()
            return False
        name = name if name is not None else row["name"]
        base_url = base_url if base_url is not None else row["base_url"]
        api_key = api_key if api_key is not None else row["api_key"]
        api_type = api_type if api_type is not None else row["api_type"]
        models_json = models_json if models_json is not None else row["models_json"]
        rpm = rpm if rpm is not None else (row["rpm"] or 0)
        cursor.execute(
            """UPDATE llm_providers SET name = ?, base_url = ?, api_key = ?, api_type = ?,
               models_json = ?, rpm = ? WHERE id = ?""",
            (name, base_url, api_key, api_type, models_json, rpm, provider_id),
        )
        conn.commit()
        conn.close()
        return True

    def delete_llm_provider(self, provider_id: str) -> bool:
        """Delete an LLM provider. Returns True if deleted."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("DELETE FROM llm_providers WHERE id = ?", (provider_id,))
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return deleted
