"""
Simple test for ffprobe-based audio info extraction.
"""

import subprocess
import json
from pathlib import Path

def test_ffprobe_m4a(file_path: str):
    """Test ffprobe can extract info from M4A file."""
    cmd = [
        "ffprobe",
        "-v", "quiet",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        file_path
    ]

    result = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
    if result.returncode == 0:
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

        return (duration, sample_rate, channels)
    return None

# Test with the uploaded M4A file
test_file = "/home/developer/workspace/asr-app/data/files/a1a21331ebd7913ce0f41b5a688659fa0cd2df0c.m4a"

if Path(test_file).exists():
    print(f"Testing ffprobe with: {Path(test_file).name}")
    print()

    info = test_ffprobe_m4a(test_file)
    if info:
        duration, sample_rate, channels = info
        print("✓ SUCCESS! Extracted audio info:")
        print(f"  - Duration: {duration:.2f} seconds ({int(duration // 60)}:{int(duration % 60):02d})")
        print(f"  - Sample Rate: {sample_rate} Hz")
        print(f"  - Channels: {channels}")
        print()
        print("The fix will work for this M4A file!")
    else:
        print("✗ FAILED to extract audio info")
else:
    print(f"Test file not found: {test_file}")
