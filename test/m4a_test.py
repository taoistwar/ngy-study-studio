"""
Test script to verify M4A file info extraction.
"""

from pathlib import Path
from api.db.file_manager import get_audio_info, is_lossless_audio, get_audio_bitrate

# Test with the uploaded M4A file
test_file = Path(__file__).parent / "data" / "files" / "a1a21331ebd7913ce0f41b5a688659fa0cd2df0c.m4a"

if test_file.exists():
    print(f"Testing with file: {test_file.name}")
    print(f"File exists: {test_file.exists()}")
    print()

    # Test audio info extraction
    print("=== Testing get_audio_info ===")
    info = get_audio_info(str(test_file))
    if info:
        duration, sample_rate, channels = info
        print(f"✓ Duration: {duration:.2f} seconds ({int(duration // 60)}:{int(duration % 60):02d})")
        print(f"✓ Sample Rate: {sample_rate} Hz")
        print(f"✓ Channels: {channels}")
    else:
        print("✗ Failed to extract audio info")
    print()

    # Test lossless detection
    print("=== Testing is_lossless_audio ===")
    is_lossless = is_lossless_audio(str(test_file))
    if is_lossless is not None:
        print(f"✓ Lossless: {is_lossless}")
    else:
        print("✗ Cannot determine if lossless")
    print()

    # Test bitrate detection
    print("=== Testing get_audio_bitrate ===")
    bitrate = get_audio_bitrate(str(test_file))
    if bitrate:
        print(f"✓ Bitrate: {bitrate}")
    else:
        print("✗ Cannot determine bitrate")
    print()
else:
    print(f"Test file not found: {test_file}")
    print("Please upload '奥特曼之歌.m4a' first")
