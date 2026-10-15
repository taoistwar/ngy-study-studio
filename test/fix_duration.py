"""
Fix duration for existing M4A files in database.
This script updates the duration field for files that have NULL or 0 duration.
"""

import sqlite3
import subprocess
import json
from pathlib import Path

def get_audio_info_ffprobe(file_path: str):
    """Get audio info using ffprobe (fallback method from file_manager.py)"""
    cmd = [
        "ffprobe",
        "-v", "quiet",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        file_path
    ]

    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
        if result.returncode == 0:
            data = json.loads(result.stdout)

            duration = None
            if "format" in data and "duration" in data["format"]:
                duration = float(data["format"]["duration"])

            sample_rate = 0
            channels = 0

            if "streams" in data:
                for stream in data["streams"]:
                    if stream.get("codec_type") == "audio":
                        sample_rate = int(stream.get("sample_rate", 0))
                        channels = int(stream.get("channels", 0))
                        break

            if duration is not None and duration > 0:
                return (duration, sample_rate, channels)
    except Exception as e:
        print(f"Error getting audio info for {file_path}: {e}")

    return None

def fix_duration_in_db():
    """Fix duration for all audio files with NULL or 0 duration"""
    db_path = "/home/developer/workspace/asr-app/data/asr_app.db"
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    cursor = conn.cursor()

    # Find files with NULL or 0 duration
    cursor.execute("""
        SELECT content_hash, file_path, duration
        FROM file_contents
        WHERE file_type = 'audio'
        AND (duration IS NULL OR duration = 0)
    """)

    files = cursor.fetchall()

    if not files:
        print("✓ No files need fixing!")
        conn.close()
        return

    print(f"Found {len(files)} file(s) that need duration fix:\n")

    fixed_count = 0
    failed_count = 0

    for file in files:
        file_path = file['file_path']
        print(f"Processing: {Path(file_path).name}")
        print(f"  Current duration: {file['duration']}")

        # Check if file exists
        if not Path(file_path).exists():
            print(f"  ✗ File not found: {file_path}")
            failed_count += 1
            continue

        # Get audio info
        info = get_audio_info_ffprobe(file_path)

        if info:
            duration, sample_rate, channels = info
            print(f"  ✓ Extracted: {duration:.2f}s, {sample_rate}Hz, {channels}ch")

            # Update database
            cursor.execute("""
                UPDATE file_contents
                SET duration = ?, sample_rate = ?, channels = ?
                WHERE content_hash = ?
            """, (duration, sample_rate, channels, file['content_hash']))

            conn.commit()
            print(f"  ✓ Database updated\n")
            fixed_count += 1
        else:
            print(f"  ✗ Failed to extract audio info\n")
            failed_count += 1

    conn.close()

    print("=" * 60)
    print(f"Summary:")
    print(f"  - Fixed: {fixed_count} file(s)")
    print(f"  - Failed: {failed_count} file(s)")
    print("=" * 60)

if __name__ == "__main__":
    fix_duration_in_db()
