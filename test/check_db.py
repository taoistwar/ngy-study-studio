"""Check database directly with sqlite3 module"""
import sqlite3
from pathlib import Path

db_path = "/home/developer/workspace/asr-app/data/asr_app.db"
conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
cursor = conn.cursor()

# Query file_contents table
cursor.execute("""
    SELECT content_hash, file_path, duration, sample_rate, channels, is_lossless, bitrate
    FROM file_contents
    WHERE file_path LIKE '%a1a21331ebd7913ce0f41b5a688659fa0cd2df0c%'
""")

rows = cursor.fetchall()

print("=" * 60)
print("Database Check for M4A file")
print("=" * 60)

if rows:
    for row in rows:
        print(f"\n✓ Found record:")
        print(f"  - Content Hash: {row['content_hash']}")
        print(f"  - File Path: {row['file_path']}")
        print(f"  - Duration: {row['duration']}")
        print(f"  - Sample Rate: {row['sample_rate']}")
        print(f"  - Channels: {row['channels']}")
        print(f"  - Is Lossless: {row['is_lossless']}")
        print(f"  - Bitrate: {row['bitrate']}")

        if row['duration'] is None:
            print("\n⚠️  PROBLEM: Duration is NULL!")
            print("   The file was uploaded BEFORE the fix was applied.")
            print("   Solution: Re-upload the file to get duration extracted.")
else:
    print("\n✗ No matching file found in database")
    print("   You need to upload the file through the UI first")

conn.close()
