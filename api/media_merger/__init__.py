"""
媒体文件合并工具
支持音频和视频文件的合并功能
"""

__version__ = "1.0.0"
__author__ = "Media Merger"

from .core import MediaMerger
from .file_manager import FileManager
from .exceptions import MergeError, UnsupportedFormatError

__all__ = [
    "MediaMerger",
    "FileManager",
    "MergeError",
    "UnsupportedFormatError",
]
