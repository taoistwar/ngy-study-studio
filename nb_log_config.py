"""
nb_log configuration file for ASR App.
This file configures the logging behavior for the nb_log library.
"""

import logging
from pathlib import Path

# Project root directory
PROJECT_ROOT = Path(__file__).parent

# Log file path
LOG_PATH = PROJECT_ROOT / "logs"
LOG_PATH.mkdir(exist_ok=True)

# Log format
LOG_FORMAT = "%(asctime)s - %(name)s - %(levelname)s - %(message)s"

# Default log level (DEBUG=10, INFO=20, WARNING=30, ERROR=40)
DEFAULT_LOG_LEVEL = logging.DEBUG

# Whether to write logs to file
WRITE_LOG_TO_FILE = True

# Whether to print logs to console
PRINT_LOG_TO_CONSOLE = True

# Log file name
LOG_FILE_NAME = "asr_app.log"

# Log file rotation settings
LOG_FILE_SIZE = 10 * 1024 * 1024  # 10MB
LOG_FILE_BACKUP_COUNT = 5

# Whether to use color in console output
USE_COLOR = True
