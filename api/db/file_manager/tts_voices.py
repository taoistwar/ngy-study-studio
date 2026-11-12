"""
音色与试听文案：内置/克隆/设计音色、试听音频状态。
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime
from typing import List, Optional, Tuple

from .records import (
    TtsPreviewTextRecord,
    TtsVoiceRecord,
)


logger = logging.getLogger(__name__)


class TtsVoicesMixin:
    """音色与试听文案：内置/克隆/设计音色、试听音频状态。（DatabaseManager 继承本 mixin）。"""

    def list_tts_voices(self) -> List[TtsVoiceRecord]:
        """List all TTS voices (builtin, cloned, designed), builtin first then by created_at."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT id, name, type, ref_audio_file_id, ref_text, instruct, created_at
            FROM tts_voices
            ORDER BY CASE WHEN type = 'builtin' THEN 0 WHEN type = 'designed' THEN 1 ELSE 2 END, created_at ASC
            """
        )
        rows = cursor.fetchall()
        conn.close()
        return [
            TtsVoiceRecord(
                id=row["id"],
                name=row["name"],
                type=row["type"],
                ref_audio_file_id=row["ref_audio_file_id"],
                ref_text=row["ref_text"],
                instruct=row["instruct"] if "instruct" in row.keys() else None,
                created_at=row["created_at"],
            )
            for row in rows
        ]

    def get_tts_voice(self, voice_id: str) -> Optional[TtsVoiceRecord]:
        """Get a TTS voice by id."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, name, type, ref_audio_file_id, ref_text, instruct, created_at FROM tts_voices WHERE id = ?",
            (voice_id,),
        )
        row = cursor.fetchone()
        conn.close()
        if row:
            return TtsVoiceRecord(
                id=row["id"],
                name=row["name"],
                type=row["type"],
                ref_audio_file_id=row["ref_audio_file_id"],
                ref_text=row["ref_text"],
                instruct=row["instruct"] if "instruct" in row.keys() else None,
                created_at=row["created_at"],
            )
        return None

    def add_tts_voice(
        self,
        voice_id: str,
        name: str,
        ref_audio_file_id: str,
        ref_text: Optional[str] = None,
    ) -> TtsVoiceRecord:
        """Add a cloned TTS voice. voice_id must be unique (e.g. uuid)."""
        now = datetime.now().isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO tts_voices (id, name, type, ref_audio_file_id, ref_text, instruct, created_at)
            VALUES (?, ?, 'cloned', ?, ?, NULL, ?)
            """,
            (voice_id, name, ref_audio_file_id, ref_text or "", now),
        )
        conn.commit()
        conn.close()
        return TtsVoiceRecord(
            id=voice_id,
            name=name,
            type="cloned",
            ref_audio_file_id=ref_audio_file_id,
            ref_text=ref_text or "",
            instruct=None,
            created_at=now,
        )

    def add_tts_voice_design(
        self,
        voice_id: str,
        name: str,
        instruct: str,
    ) -> TtsVoiceRecord:
        """Add a designed TTS voice (VoiceDesign model). voice_id must be unique."""
        now = datetime.now().isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO tts_voices (id, name, type, ref_audio_file_id, ref_text, instruct, created_at)
            VALUES (?, ?, 'designed', NULL, NULL, ?, ?)
            """,
            (voice_id, name, instruct or "", now),
        )
        conn.commit()
        conn.close()
        return TtsVoiceRecord(
            id=voice_id,
            name=name,
            type="designed",
            ref_audio_file_id=None,
            ref_text=None,
            instruct=instruct or "",
            created_at=now,
        )

    def update_tts_voice(
        self,
        voice_id: str,
        name: Optional[str] = None,
        ref_audio_file_id: Optional[str] = None,
        ref_text: Optional[str] = None,
        instruct: Optional[str] = None,
    ) -> bool:
        """Update a cloned/designed voice. Only provided (not None) fields are updated."""
        updates = []
        params: List[Optional[str]] = []
        if name is not None:
            updates.append("name = ?")
            params.append(name.strip())
        if ref_audio_file_id is not None:
            updates.append("ref_audio_file_id = ?")
            params.append(ref_audio_file_id)
        if ref_text is not None:
            updates.append("ref_text = ?")
            params.append(ref_text.strip())
        if instruct is not None:
            updates.append("instruct = ?")
            params.append(instruct.strip())
        if not updates:
            return True

        conn = self._get_conn()
        cursor = conn.cursor()
        params.append(voice_id)
        cursor.execute(
            f"UPDATE tts_voices SET {', '.join(updates)} WHERE id = ?",
            params,
        )
        updated = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return updated

    def delete_tts_voice(self, voice_id: str) -> bool:
        """Delete a TTS voice. Only cloned or designed voices can be deleted. Returns True if deleted."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT type FROM tts_voices WHERE id = ?", (voice_id,))
        row = cursor.fetchone()
        if not row or row["type"] not in ("cloned", "designed"):
            conn.close()
            return False
        cursor.execute("DELETE FROM tts_voices WHERE id = ?", (voice_id,))
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return deleted

    def count_files_by_tts_voice_id(self, voice_id: str) -> int:
        """Count files that were generated with this TTS voice (metadata.tts_voice_id)."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT COUNT(*) FROM files WHERE json_extract(metadata, '$.tts_voice_id') = ?",
            (voice_id,),
        )
        count = cursor.fetchone()[0]
        conn.close()
        return count

    def count_synthesis_records_by_voice_id(self, voice_id: str) -> int:
        """Count synthesis records referencing this voice (voice_id column has no FK)."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT COUNT(*) FROM tts_synthesis_records WHERE voice_id = ?",
            (voice_id,),
        )
        count = cursor.fetchone()[0]
        conn.close()
        return count

    def list_preview_texts(self) -> List[TtsPreviewTextRecord]:
        """List all TTS preview texts, ordered by sort_order then created_at."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, text, sort_order, created_at FROM tts_preview_texts ORDER BY sort_order ASC, created_at ASC"
        )
        rows = cursor.fetchall()
        conn.close()
        return [
            TtsPreviewTextRecord(
                id=row["id"],
                text=row["text"],
                sort_order=row["sort_order"] or 0,
                created_at=row["created_at"] or "",
            )
            for row in rows
        ]

    def get_preview_text(self, preview_text_id: str) -> Optional[TtsPreviewTextRecord]:
        """Get one preview text by id."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, text, sort_order, created_at FROM tts_preview_texts WHERE id = ?",
            (preview_text_id,),
        )
        row = cursor.fetchone()
        conn.close()
        if not row:
            return None
        return TtsPreviewTextRecord(
            id=row["id"],
            text=row["text"],
            sort_order=row["sort_order"] or 0,
            created_at=row["created_at"] or "",
        )

    def add_preview_text(self, text: str, sort_order: int = 0) -> TtsPreviewTextRecord:
        """Add a preview text. id is generated."""
        preview_text_id = str(uuid.uuid4())[:12]
        now = datetime.now().isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO tts_preview_texts (id, text, sort_order, created_at) VALUES (?, ?, ?, ?)",
            (preview_text_id, text.strip(), sort_order, now),
        )
        conn.commit()
        conn.close()
        return TtsPreviewTextRecord(id=preview_text_id, text=text.strip(), sort_order=sort_order, created_at=now)

    def update_preview_text(
        self, preview_text_id: str, text: Optional[str] = None, sort_order: Optional[int] = None
    ) -> bool:
        """Update a preview text. Only provided fields are updated."""
        conn = self._get_conn()
        cursor = conn.cursor()
        updates = []
        params = []
        if text is not None:
            updates.append("text = ?")
            params.append(text.strip())
        if sort_order is not None:
            updates.append("sort_order = ?")
            params.append(sort_order)
        if not updates:
            conn.close()
            return True
        params.append(preview_text_id)
        cursor.execute(
            f"UPDATE tts_preview_texts SET {', '.join(updates)} WHERE id = ?",
            params,
        )
        updated = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return updated

    def delete_preview_text(self, preview_text_id: str) -> bool:
        """Delete a preview text. Cascades to tts_voice_preview_files; preview audio files are left in files table."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("DELETE FROM tts_preview_texts WHERE id = ?", (preview_text_id,))
        deleted = cursor.rowcount > 0
        conn.commit()
        conn.close()
        return deleted

    def get_preview_file_id(self, voice_id: str, preview_text_id: str) -> Optional[str]:
        """Return file_id for (voice_id, preview_text_id) if exists."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT file_id FROM tts_voice_preview_files WHERE voice_id = ? AND preview_text_id = ?",
            (voice_id, preview_text_id),
        )
        row = cursor.fetchone()
        conn.close()
        return row["file_id"] if row else None

    def set_preview_file(self, voice_id: str, preview_text_id: str, file_id: str) -> None:
        """Set or replace the preview file for (voice_id, preview_text_id)."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO tts_voice_preview_files (voice_id, preview_text_id, file_id)
            VALUES (?, ?, ?)
            ON CONFLICT(voice_id, preview_text_id) DO UPDATE SET file_id = excluded.file_id
            """,
            (voice_id, preview_text_id, file_id),
        )
        conn.commit()
        conn.close()

    def list_preview_files_by_voice(self, voice_id: str) -> List[Tuple[str, str]]:
        """List (preview_text_id, file_id) for the given voice."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT preview_text_id, file_id FROM tts_voice_preview_files WHERE voice_id = ?",
            (voice_id,),
        )
        rows = cursor.fetchall()
        conn.close()
        return [(row["preview_text_id"], row["file_id"]) for row in rows]

    def list_all_preview_status(self) -> List[Tuple[str, str, str]]:
        """List all (voice_id, preview_text_id, file_id) for preview status API."""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT voice_id, preview_text_id, file_id FROM tts_voice_preview_files")
        rows = cursor.fetchall()
        conn.close()
        return [(row["voice_id"], row["preview_text_id"], row["file_id"]) for row in rows]

    def set_audition(
        self,
        voice_id: str,
        preview_text_id: str,
        take_index: int,
        file_id: str,
        seed: int,
    ) -> None:
        """记录一次设计音色候选试听：同一 (voice_id, preview_text_id, take_index) 覆盖写。"""
        now = datetime.now().isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO tts_voice_auditions (voice_id, preview_text_id, take_index, file_id, seed, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(voice_id, preview_text_id, take_index) DO UPDATE SET
                file_id=excluded.file_id, seed=excluded.seed, created_at=excluded.created_at
            """,
            (voice_id, preview_text_id, take_index, file_id, seed, now),
        )
        conn.commit()
        conn.close()

    def list_auditions(
        self, voice_id: str, preview_text_id: str
    ) -> List[Tuple[int, str, int]]:
        """返回 (take_index, file_id, seed) 列表，按 take_index 升序。"""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT take_index, file_id, seed FROM tts_voice_auditions "
            "WHERE voice_id=? AND preview_text_id=? ORDER BY take_index ASC",
            (voice_id, preview_text_id),
        )
        rows = cursor.fetchall()
        conn.close()
        return [(row["take_index"], row["file_id"], row["seed"]) for row in rows]

    def delete_auditions_by_voice(self, voice_id: str, keep_file_id: Optional[str] = None) -> int:
        """删除该音色的所有候选试听记录；对应的音频文件一并删除（keep_file_id 指向的被锁定参考音频则保留）。"""
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT file_id FROM tts_voice_auditions WHERE voice_id=?", (voice_id,))
        file_ids = [row["file_id"] for row in cursor.fetchall()]
        cursor.execute("DELETE FROM tts_voice_auditions WHERE voice_id=?", (voice_id,))
        conn.commit()
        conn.close()
        removed = 0
        for fid in file_ids:
            if fid == keep_file_id:
                continue
            try:
                self.delete_file(fid, delete_children=False)
                removed += 1
            except Exception as exc:
                logger.warning("清理 audition 文件失败 %s: %s", fid, exc)
        return removed

    def lock_design_voice_to_clone(self, voice_id: str, preview_file_id: str, ref_text: str):
        """把设计音色锁定为克隆音色：用挑中的候选试听音频作为参考音频，后续合成走克隆路径，音色稳定锁定。"""
        now = datetime.now().isoformat()
        conn = self._get_conn()
        cursor = conn.cursor()
        cursor.execute("SELECT type FROM tts_voices WHERE id=?", (voice_id,))
        row = cursor.fetchone()
        if not row or row["type"] != "designed":
            conn.close()
            raise ValueError("只有设计音色可以锁定为克隆")
        cursor.execute(
            "UPDATE tts_voices SET type='cloned', ref_audio_file_id=?, ref_text=?, instruct=NULL, created_at=? WHERE id=?",
            (preview_file_id, ref_text or "", now, voice_id),
        )
        conn.commit()
        conn.close()
        return self.get_tts_voice(voice_id)
