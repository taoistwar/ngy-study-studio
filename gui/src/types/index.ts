// 识别产物元信息：后端把派生出来的字幕/歌词/文本文件名与 id 写在 metadata 里
export interface ASRMetadata {
  lyrics_file?: string
  subtitle_file?: string
  text_file?: string
  lyrics_file_id?: string
  subtitle_file_id?: string
  text_file_id?: string
  /** 其它后端附加字段，前端不直接渲染 */
  [key: string]: unknown
}

// 文件记录
export interface FileRecord {
  id: string
  filename: string
  original_filename: string
  file_path: string
  file_type: string
  mime_type: string
  file_size: number
  duration: number | null
  sample_rate: number | null
  channels: number | null
  is_lossless: boolean | null
  bitrate: string | null
  folder_id?: string | null
  created_at: string
  metadata?: ASRMetadata
  file_category?: string
  ref_id?: string | null
  content_hash?: string | null
  children_count?: number
  parent_id?: string | null
  parent_filename?: string | null
  already_exists?: boolean
  message?: string
  video_width?: number | null
  video_height?: number | null
  video_codec?: string | null
  frame_rate?: number | null
  video_bitrate?: string | null
  audio_codec?: string | null
  audio_bitrate?: string | null
  /** 用户对该文件的描述 */
  description?: string | null
}

// ASR识别记录
export interface ASRHistory {
  id: string
  file_id: string
  file_name: string | null  // 原始文件名
  record_id: string
  record_name: string | null  // 记录名称
  text: string
  model_name: string
  language: string | null
  source_type: string
  created_at: string
  metadata?: ASRMetadata
  // 详情时可能包含的文件信息
  file?: FileRecord
}

// 子文件识别结果
export interface SegmentResult {
  file_id: string
  original_filename: string
  duration: number | null
  text: string
  history_id?: string
  created_at?: string
  skipped?: boolean
  error?: string
}

// 长音频识别结果（包含拆分信息）
export interface LongAudioASRResult extends ASRHistory {
  is_split: boolean
  child_count?: number
  skipped_count?: number
  unit_count?: number
  /** 后端给的一句话小结（如「识别完成，已生成 xxx.lrc、xxx.srt」） */
  summary?: string
  /** 识别过程中的非致命问题（如某段失败、时间戳退化为估算） */
  warnings?: string[]
  /** 带时间戳识别失败后按文本长度估算时间轴的段数 */
  timestamps_fallback?: number
  segments?: SegmentResult[]
  // 歌词、字幕与纯文本文件
  lyrics_file?: string
  subtitle_file?: string
  text_file?: string
  lyrics_file_id?: string
  subtitle_file_id?: string
  text_file_id?: string
  // 视频文件相关
  is_video?: boolean
  video_filename?: string
  extracted_audio_file_id?: string
  original_video_file_id?: string
  video_history_id?: string
}

// 分页响应
export interface PaginatedResponse<T> {
  items: T[]
  total: number
  page: number
  page_size: number
  total_pages: number
}

// API响应
export interface ApiResponse<T = unknown> {
  success: boolean
  data?: T
  error?: string
  message?: string
}
