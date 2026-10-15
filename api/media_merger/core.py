"""
核心合并模块
使用 FFmpeg 实现音频和视频文件的合并
"""

import os
import re
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import List, Optional, Callable, Dict, Any
from dataclasses import dataclass

from .exceptions import FFmpegError, CancelledError, MergeError
from .file_manager import FileManager, MediaFile


@dataclass
class MergeOptions:
    """合并选项"""
    output_format: Optional[str] = None  # 输出格式，None 表示与输入相同
    output_resolution: Optional[str] = None  # 视频输出分辨率，如 "1920x1080"
    audio_bitrate: Optional[str] = None  # 音频比特率，如 "192k"
    video_bitrate: Optional[str] = None  # 视频比特率，如 "5000k"
    preserve_quality: bool = True  # 保持原始质量
    reencode: bool = False  # 是否重新编码（默认直接流复制以加快速度）


class MediaMerger:
    """媒体文件合并器"""
    
    def __init__(self):
        self.file_manager = FileManager()
        self._cancelled = False
        self._current_process: Optional[subprocess.Popen] = None
        self._lock = threading.Lock()
    
    def cancel(self):
        """取消当前合并操作"""
        with self._lock:
            self._cancelled = True
            if self._current_process:
                try:
                    self._current_process.terminate()
                except:
                    pass
    
    def reset_cancel(self):
        """重置取消状态"""
        with self._lock:
            self._cancelled = False
            self._current_process = None
    
    def _check_cancelled(self):
        """检查是否已取消"""
        with self._lock:
            if self._cancelled:
                raise CancelledError("操作已取消")
    
    def merge(self, 
              output_path: str,
              options: Optional[MergeOptions] = None,
              progress_callback: Optional[Callable[[float, str], None]] = None) -> str:
        """
        合并文件
        
        Args:
            output_path: 输出文件路径
            options: 合并选项
            progress_callback: 进度回调函数，接收 (进度百分比, 状态信息)
            
        Returns:
            输出文件路径
        """
        self.reset_cancel()
        
        files = self.file_manager.get_files()
        if not files:
            raise MergeError("没有要合并的文件")
        
        if len(files) == 1:
            raise MergeError("至少需要两个文件才能合并")
        
        if options is None:
            options = MergeOptions()
        
        file_type = files[0].file_type
        
        if progress_callback:
            progress_callback(0, "准备合并...")
        
        try:
            if file_type == 'audio':
                return self._merge_audio(files, output_path, options, progress_callback)
            else:
                return self._merge_video(files, output_path, options, progress_callback)
        except CancelledError:
            # 清理临时文件
            if os.path.exists(output_path):
                try:
                    os.remove(output_path)
                except:
                    pass
            raise
    
    def _merge_audio(self,
                     files: List[MediaFile],
                     output_path: str,
                     options: MergeOptions,
                     progress_callback: Optional[Callable[[float, str], None]]) -> str:
        """合并音频文件"""
        
        self._check_cancelled()
        
        # 创建临时文件列表
        with tempfile.NamedTemporaryFile(mode='w', suffix='.txt', delete=False) as f:
            concat_file = f.name
            for media_file in files:
                # 使用绝对路径并处理特殊字符
                path = media_file.path.replace("'", "'\\''")
                f.write(f"file '{path}'\n")
        
        try:
            if progress_callback:
                progress_callback(10, "正在合并音频文件...")
            
            self._check_cancelled()
            
            # 构建 FFmpeg 命令
            cmd = ['ffmpeg', '-y', '-f', 'concat', '-safe', '0', '-i', concat_file]
            
            # 编码选项
            if options.reencode:
                # 重新编码
                if options.audio_bitrate:
                    cmd.extend(['-b:a', options.audio_bitrate])
                if options.preserve_quality:
                    cmd.extend(['-q:a', '0'])
            else:
                # 直接流复制（更快，无损）
                cmd.extend(['-c', 'copy'])
            
            # 输出格式
            if options.output_format:
                cmd.extend(['-f', options.output_format])
            
            cmd.append(output_path)
            
            self._run_ffmpeg(cmd, progress_callback, start_percent=10, end_percent=90)
            
            if progress_callback:
                progress_callback(100, "合并完成!")
            
            return output_path
            
        finally:
            # 清理临时文件
            try:
                os.remove(concat_file)
            except:
                pass
    
    def _merge_video(self,
                     files: List[MediaFile],
                     output_path: str,
                     options: MergeOptions,
                     progress_callback: Optional[Callable[[float, str], None]]) -> str:
        """合并视频文件"""
        
        self._check_cancelled()
        
        # 检查是否需要重新编码（不同分辨率）
        resolutions = [f.resolution for f in files if f.resolution]
        needs_reencode = options.reencode or len(set(resolutions)) > 1
        
        if needs_reencode and options.output_resolution is None and resolutions:
            # 默认使用第一个文件的分辨率
            options.output_resolution = f"{resolutions[0][0]}x{resolutions[0][1]}"
        
        # 创建临时文件列表
        with tempfile.NamedTemporaryFile(mode='w', suffix='.txt', delete=False) as f:
            concat_file = f.name
            for media_file in files:
                path = media_file.path.replace("'", "'\\''")
                f.write(f"file '{path}'\n")
        
        try:
            if progress_callback:
                progress_callback(5, "准备合并视频文件...")
            
            self._check_cancelled()
            
            # 构建 FFmpeg 命令
            cmd = ['ffmpeg', '-y', '-f', 'concat', '-safe', '0', '-i', concat_file]
            
            if needs_reencode or options.reencode:
                # 重新编码模式
                if progress_callback:
                    progress_callback(10, "正在重新编码视频（保持质量）...")
                
                # 视频编码器
                cmd.extend(['-c:v', 'libx264', '-preset', 'medium'])
                
                # 分辨率
                if options.output_resolution:
                    cmd.extend(['-vf', f'scale={options.output_resolution}'])
                
                # 视频比特率
                if options.video_bitrate:
                    cmd.extend(['-b:v', options.video_bitrate])
                
                # 音频编码
                cmd.extend(['-c:a', 'aac', '-b:a', options.audio_bitrate or '192k'])
                
                # 保持质量
                if options.preserve_quality and not options.video_bitrate:
                    cmd.extend(['-crf', '18'])  # 高质量
            else:
                # 直接流复制（更快）
                if progress_callback:
                    progress_callback(10, "正在合并视频（快速模式）...")
                cmd.extend(['-c', 'copy'])
            
            # 输出格式
            if options.output_format:
                cmd.extend(['-f', options.output_format])
            
            # 确保音频同步
            cmd.extend(['-async', '1', '-vsync', 'cfr'])
            
            cmd.append(output_path)
            
            self._run_ffmpeg(cmd, progress_callback, start_percent=10, end_percent=95)
            
            if progress_callback:
                progress_callback(100, "合并完成!")
            
            return output_path
            
        finally:
            try:
                os.remove(concat_file)
            except:
                pass
    
    def _run_ffmpeg(self,
                    cmd: List[str],
                    progress_callback: Optional[Callable[[float, str], None]],
                    start_percent: float = 0,
                    end_percent: float = 100):
        """运行 FFmpeg 命令并处理进度"""
        
        self._check_cancelled()
        
        try:
            with self._lock:
                self._current_process = subprocess.Popen(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    universal_newlines=True
                )
            
            stdout, stderr = self._current_process.communicate()
            
            self._check_cancelled()
            
            if self._current_process.returncode != 0:
                error_msg = stderr if stderr else "未知错误"
                raise FFmpegError(f"FFmpeg 执行失败: {error_msg}")
            
            if progress_callback:
                progress_callback(end_percent, "处理中...")
                
        except CancelledError:
            raise
        except Exception as e:
            if isinstance(e, FFmpegError):
                raise
            raise FFmpegError(f"执行错误: {str(e)}")
        finally:
            with self._lock:
                self._current_process = None
    
    def check_ffmpeg(self) -> bool:
        """检查 FFmpeg 是否可用"""
        try:
            result = subprocess.run(
                ['ffmpeg', '-version'],
                capture_output=True,
                timeout=5
            )
            return result.returncode == 0
        except:
            return False
