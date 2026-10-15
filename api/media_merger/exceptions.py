"""
自定义异常类
"""


class MergeError(Exception):
    """合并操作基础异常"""
    pass


class UnsupportedFormatError(MergeError):
    """不支持的文件格式异常"""
    pass


class FileValidationError(MergeError):
    """文件验证失败异常"""
    pass


class FFmpegError(MergeError):
    """FFmpeg 执行错误"""
    pass


class CancelledError(MergeError):
    """用户取消操作"""
    pass
