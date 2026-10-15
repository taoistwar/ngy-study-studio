"""
文件管理模块
负责文件识别、验证和排序
"""

import os
import mimetypes
from pathlib import Path
from typing import List, Dict, Tuple, Optional
from dataclasses import dataclass

from .exceptions import FileValidationError, UnsupportedFormatError


@dataclass
class MediaFile:
    """媒体文件信息类"""
    path: str
    name: str
    extension: str
    file_type: str  # 'audio' 或 'video'
    size: int
    duration: Optional[float] = None
    bitrate: Optional[int] = None
    sample_rate: Optional[int] = None  # 音频采样率
    resolution: Optional[Tuple[int, int]] = None  # 视频分辨率
    
    @property
    def size_mb(self) -> float:
        return self.size / (1024 * 1024)


class FileManager:
    """文件管理器"""
    
    # 支持的音频格式
    AUDIO_EXTENSIONS = {'.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma', '.opus'}
    
    # 支持的视频格式
    VIDEO_EXTENSIONS = {'.mp4', '.avi', '.mkv', '.mov', '.wmv', '.flv', '.webm', '.m4v', '.mpg', '.mpeg'}
    
    def __init__(self):
        self.files: List[MediaFile] = []
        self._type_cache: Dict[str, str] = {}
    
    def add_files(self, paths: List[str]) -> Tuple[List[MediaFile], List[str]]:
        """
        添加文件到列表
        
        Args:
            paths: 文件路径列表
            
        Returns:
            (成功添加的文件列表, 错误信息列表)
        """
        added = []
        errors = []
        
        for path in paths:
            try:
                media_file = self._validate_and_create(path)
                if media_file:
                    # 检查类型一致性
                    if self.files and self.files[0].file_type != media_file.file_type:
                        errors.append(f"{path}: 文件类型与已添加文件不一致")
                        continue
                    self.files.append(media_file)
                    added.append(media_file)
            except Exception as e:
                errors.append(f"{path}: {str(e)}")
        
        return added, errors
    
    def remove_file(self, index: int) -> Optional[MediaFile]:
        """移除指定索引的文件"""
        if 0 <= index < len(self.files):
            return self.files.pop(index)
        return None
    
    def move_file(self, from_index: int, to_index: int) -> bool:
        """移动文件位置"""
        if 0 <= from_index < len(self.files) and 0 <= to_index < len(self.files):
            file = self.files.pop(from_index)
            self.files.insert(to_index, file)
            return True
        return False
    
    def clear(self):
        """清空文件列表"""
        self.files.clear()
    
    def get_files(self) -> List[MediaFile]:
        """获取所有文件"""
        return self.files.copy()
    
    def get_file_type(self) -> Optional[str]:
        """获取当前文件类型"""
        if self.files:
            return self.files[0].file_type
        return None
    
    def _validate_and_create(self, path: str) -> Optional[MediaFile]:
        """验证文件并创建 MediaFile 对象"""
        if not os.path.exists(path):
            raise FileValidationError(f"文件不存在: {path}")
        
        if not os.path.isfile(path):
            raise FileValidationError(f"不是有效文件: {path}")
        
        ext = Path(path).suffix.lower()
        
        if ext in self.AUDIO_EXTENSIONS:
            file_type = 'audio'
        elif ext in self.VIDEO_EXTENSIONS:
            file_type = 'video'
        else:
            raise UnsupportedFormatError(f"不支持的文件格式: {ext}")
        
        stat = os.stat(path)
        
        return MediaFile(
            path=path,
            name=Path(path).name,
            extension=ext,
            file_type=file_type,
            size=stat.st_size
        )
    
    def get_common_extension(self) -> str:
        """获取通用扩展名（用于默认输出格式）"""
        if not self.files:
            return '.mp4'
        
        # 获取最常见的扩展名
        extensions = [f.extension for f in self.files]
        return max(set(extensions), key=extensions.count)
    
    def generate_output_filename(self, suffix: str = "merged") -> str:
        """生成默认输出文件名"""
        if not self.files:
            return f"{suffix}.mp4"
        
        ext = self.get_common_extension()
        return f"{suffix}{ext}"
