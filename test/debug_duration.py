"""
Direct test: Check the actual file info in database and test get_audio_info
"""

import sys
sys.path.insert(0, '/home/developer/workspace/asr-app')

from pathlib import Path
from api.db.file_manager import get_db, get_audio_info

# Test file path
test_file = "/home/developer/workspace/asr-app/data/files/a1a21331ebd7913ce0f41b5a688659fa0cd2df0c.m4a"

print("=" * 60)
print("STEP 1: Check if file exists")
print("=" * 60)
file_path = Path(test_file)
print(f"File path: {test_file}")
print(f"File exists: {file_path.exists()}")
print()

print("=" * 60)
print("STEP 2: Test get_audio_info directly")
print("=" * 60)
info = get_audio_info(test_file)
if info:
    duration, sample_rate, channels = info
    print(f"✓ Duration: {duration:.2f} seconds ({int(duration // 60)}:{int(duration % 60):02d})")
    print(f"✓ Sample Rate: {sample_rate} Hz")
    print(f"✓ Channels: {channels}")
else:
    print("✗ FAILED: get_audio_info returned None")
print()

print("=" * 60)
print("STEP 3: Check database for this file")
print("=" * 60)
db = get_db()

# Get all audio files
all_files = db.list_audio_files(limit=100, offset=0)
print(f"Total audio files in DB: {len(all_files)}")
print()

# Find our test file
target_file = None
for f in all_files:
    if test_file in f.file_path:
        target_file = f
        break

if target_file:
    print(f"✓ Found file in database:")
    print(f"  - ID: {target_file.id}")
    print(f"  - Original filename: {target_file.original_filename}")
    print(f"  - File path: {target_file.file_path}")
    print(f"  - Duration: {target_file.duration}")
    print(f"  - Sample Rate: {target_file.sample_rate}")
    print(f"  - Channels: {target_file.channels}")
    print(f"  - Is Lossless: {target_file.is_lossless}")
    print(f"  - Bitrate: {target_file.bitrate}")
    print()

    # Check if duration is None
    if target_file.duration is None:
        print("⚠️  ISSUE FOUND: Duration is NULL in database!")
        print("   This means when the file was uploaded, get_audio_info() failed.")
        print()

        # Now test if we can get info with the new code
        print("   Testing if NEW get_audio_info() can extract info now...")
        new_info = get_audio_info(target_file.file_path)
        if new_info:
            print(f"   ✓ YES! New code CAN extract info:")
            print(f"      Duration: {new_info[0]:.2f}s, Sample Rate: {new_info[1]}Hz, Channels: {new_info[2]}")
            print()
            print("   SOLUTION: Need to re-upload the file OR update the database manually.")
        else:
            print(f"   ✗ Still failing. Need to debug further.")
else:
    print("✗ File not found in database")
    print("   You need to upload the file first through the UI")
print()
