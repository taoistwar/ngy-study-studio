"""Test get_audio_info with the actual M4A file - NO dependencies"""

import subprocess
import json
from pathlib import Path

def test_ffprobe_on_m4a():
    """Test ffprobe can extract info from the M4A file"""
    test_file = "/home/developer/workspace/asr-app/data/files/a1a21331ebd7913ce0f41b5a688659fa0cd2df0c.m4a"

    print("=" * 60)
    print("Testing ffprobe on M4A file")
    print("=" * 60)
    print(f"\nFile: {test_file}")
    print(f"Exists: {Path(test_file).exists()}\n")

    cmd = [
        "ffprobe",
        "-v", "quiet",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        test_file
    ]

    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=10)

        if result.returncode != 0:
            print(f"✗ ffprobe failed with return code {result.returncode}")
            return False

        data = json.loads(result.stdout)

        # Get duration from format
        duration = None
        if "format" in data and "duration" in data["format"]:
            duration = float(data["format"]["duration"])

        # Get sample rate and channels from audio stream
        sample_rate = 0
        channels = 0

        if "streams" in data:
            for stream in data["streams"]:
                if stream.get("codec_type") == "audio":
                    sample_rate = int(stream.get("sample_rate", 0))
                    channels = int(stream.get("channels", 0))
                    break

        print("✓ SUCCESS! Extracted audio info:")
        print(f"  - Duration: {duration:.2f} seconds ({int(duration // 60)}:{int(duration % 60):02d})")
        print(f"  - Sample Rate: {sample_rate} Hz")
        print(f"  - Channels: {channels}")
        print()

        # Show raw ffprobe output for debugging
        print("=" * 60)
        print("Raw ffprobe output (first 50 lines):")
        print("=" * 60)
        lines = result.stdout.split('\n')
        for i, line in enumerate(lines[:50]):
            print(f"{i+1:3d}: {line}")

        return True

    except Exception as e:
        print(f"✗ Error: {e}")
        return False

if __name__ == "__main__":
    success = test_ffprobe_on_m4a()
    if success:
        print("\n✓ The fix SHOULD work for this file!")
        print("  However, the file was uploaded BEFORE the fix.")
        print("  You need to RE-UPLOAD the file to get the duration.")
    else:
        print("\n✗ The fix will NOT work - ffprobe is failing")
