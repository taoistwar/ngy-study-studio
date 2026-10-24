import { useState, useEffect, useRef, useCallback } from 'react'
import {
  Card,
  Table,
  Button,
  Typography,
  message,
  Modal,
  Input,
  Space,
  Tag,
  Popconfirm,
  DatePicker,
  Row,
  Col,
  Descriptions,
  Spin,
  Alert,
  Progress,
  Tooltip,
  Slider,
  Tabs,
} from 'antd'
import {
  DeleteOutlined,
  EyeOutlined,
  CopyOutlined,
  SearchOutlined,
  ReloadOutlined,
  PlayCircleOutlined,
  PauseCircleOutlined,
  SoundOutlined,
  DownloadOutlined,
  FileOutlined,
  VideoCameraOutlined,
  AudioOutlined,
  LoadingOutlined,
  WarningOutlined,
  StepForwardOutlined,
  StepBackwardOutlined,
  EditOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'
import { historyApi, fileApi, LANGUAGE_OPTIONS } from '@/services/api'
import type { ASRHistory, FileRecord } from '@/types'

const { Title, Text } = Typography
const { TextArea } = Input
const { RangePicker } = DatePicker

// 识别历史存的是语言代码，展示时转中文名；旧数据可能仍是语言名，原样兜底
const languageLabel = (value?: string | null) =>
  LANGUAGE_OPTIONS.find((o) => o.value === value)?.label ?? value ?? ''

const API_BASE_URL = 'http://localhost:7860'

interface AudioState {
  isPlaying: boolean
  currentTime: number
  duration: number
  volume: number
  isLoading: boolean
  error: string | null
}

function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

function formatDuration(seconds: number | null): string {
  if (!seconds) return '-'
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

function getFileTypeIcon(mimeType: string | undefined): React.ReactNode {
  if (!mimeType) return <FileOutlined />
  if (mimeType.startsWith('audio/')) return <AudioOutlined />
  if (mimeType.startsWith('video/')) return <VideoCameraOutlined />
  return <FileOutlined />
}

function getFileCategory(mimeType: string | undefined): 'audio' | 'video' | 'other' {
  if (!mimeType) return 'other'
  if (mimeType.startsWith('audio/')) return 'audio'
  if (mimeType.startsWith('video/')) return 'video'
  return 'other'
}

interface LyricLine {
  time: number
  text: string
}

function parseLRC(lrcContent: string): LyricLine[] {
  const lines: LyricLine[] = []
  const lrcLines = lrcContent.split('\n')
  const timeRegex = /\[(\d{2}):(\d{2})\.(\d{2,3})\]/

  for (const line of lrcLines) {
    const match = line.match(timeRegex)
    if (match) {
      const minutes = parseInt(match[1], 10)
      const seconds = parseInt(match[2], 10)
      const milliseconds = parseInt(match[3].padEnd(3, '0'), 10)
      const time = minutes * 60 + seconds + milliseconds / 1000
      const text = line.replace(timeRegex, '').trim()
      if (text) {
        lines.push({ time, text })
      }
    }
  }

  return lines.sort((a, b) => a.time - b.time)
}

function parseSRT(srtContent: string): LyricLine[] {
  const lines: LyricLine[] = []
  const blocks = srtContent.trim().split(/\n\s*\n/)

  for (const block of blocks) {
    const lines_in_block = block.trim().split('\n')
    if (lines_in_block.length < 2) continue

    // 查找时间行 (格式: 00:00:00,000 --> 00:00:00,000)
    const timeLine = lines_in_block.find(line => line.includes('-->'))
    if (!timeLine) continue

    const timeMatch = timeLine.match(/(\d{2}):(\d{2}):(\d{2}),(\d{3})/)
    if (!timeMatch) continue

    const hours = parseInt(timeMatch[1], 10)
    const minutes = parseInt(timeMatch[2], 10)
    const seconds = parseInt(timeMatch[3], 10)
    const milliseconds = parseInt(timeMatch[4], 10)
    const time = hours * 3600 + minutes * 60 + seconds + milliseconds / 1000

    // 获取字幕文本（时间行之后的所有行）
    const timeLineIndex = lines_in_block.indexOf(timeLine)
    const text = lines_in_block.slice(timeLineIndex + 1).join(' ').trim()

    if (text) {
      lines.push({ time, text })
    }
  }

  return lines.sort((a, b) => a.time - b.time)
}

function formatLrcTime(seconds: number): string {
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  const ms = Math.floor((seconds % 1) * 100)
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(2, '0')}`
}

function formatSrtTime(seconds: number): string {
  const hours = Math.floor(seconds / 3600)
  const mins = Math.floor((seconds % 3600) / 60)
  const secs = Math.floor(seconds % 60)
  const ms = Math.floor((seconds % 1) * 1000)
  return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')},${ms.toString().padStart(3, '0')}`
}

export default function History() {
  const [data, setData] = useState<ASRHistory[]>([])
  const [loading, setLoading] = useState(false)
  const [pagination, setPagination] = useState({ current: 1, pageSize: 20, total: 0 })
  const [selectedHistory, setSelectedHistory] = useState<ASRHistory | null>(null)
  const [modalVisible, setModalVisible] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)

  const [dateRange, setDateRange] = useState<[dayjs.Dayjs | null, dayjs.Dayjs | null] | null>(null)
  const [searchText, setSearchText] = useState('')

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)

  const [audioState, setAudioState] = useState<AudioState>({
    isPlaying: false,
    currentTime: 0,
    duration: 0,
    volume: 1,
    isLoading: false,
    error: null,
  })

  // 视频URL状态，用于触发video元素重新加载
  const [videoSrc, setVideoSrc] = useState<string | null>(null)



  const [fileLoadError, setFileLoadError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState('result')
  const [editingText, setEditingText] = useState('')
  const [editingLyrics, setEditingLyrics] = useState('')
  const [editingSubtitle, setEditingSubtitle] = useState('')
  const [saving, setSaving] = useState(false)
  const [parsedLyrics, setParsedLyrics] = useState<LyricLine[]>([])
  const [currentLyricIndex, setCurrentLyricIndex] = useState(-1)
  const [editingLyricIndex, setEditingLyricIndex] = useState(-1)
  const [editingLyricText, setEditingLyricText] = useState('')
  const [parsedSubtitles, setParsedSubtitles] = useState<LyricLine[]>([])
  const [currentSubtitleIndex, setCurrentSubtitleIndex] = useState(-1)
  const [lyricEditModalVisible, setLyricEditModalVisible] = useState(false)
  const [editingLyricLine, setEditingLyricLine] = useState<LyricLine | null>(null)
  const [editingLyricLineIndex, setEditingLyricLineIndex] = useState(-1)
  const [subtitleEditModalVisible, setSubtitleEditModalVisible] = useState(false)
  const [editingSubtitleLine, setEditingSubtitleLine] = useState<LyricLine | null>(null)
  const [editingSubtitleLineIndex, setEditingSubtitleLineIndex] = useState(-1)
  const [editingSubtitleText, setEditingSubtitleText] = useState('')

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause()
        audioRef.current = null
      }
      if (videoRef.current) {
        videoRef.current.pause()
        videoRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (parsedLyrics.length === 0) {
      setCurrentLyricIndex(-1)
      return
    }

    const currentIndex = parsedLyrics.findIndex((line, index) => {
      const nextLine = parsedLyrics[index + 1]
      return audioState.currentTime >= line.time && (!nextLine || audioState.currentTime < nextLine.time)
    })

    setCurrentLyricIndex(currentIndex)
  }, [audioState.currentTime, parsedLyrics])

  // 字幕同步
  useEffect(() => {
    if (parsedSubtitles.length === 0) {
      setCurrentSubtitleIndex(-1)
      return
    }

    const currentIndex = parsedSubtitles.findIndex((line, index) => {
      const nextLine = parsedSubtitles[index + 1]
      return audioState.currentTime >= line.time && (!nextLine || audioState.currentTime < nextLine.time)
    })

    setCurrentSubtitleIndex(currentIndex)
  }, [audioState.currentTime, parsedSubtitles])

  // 视频事件处理函数
  const handleVideoLoadedMetadata = () => {
    if (videoRef.current) {
      videoRef.current.volume = audioState.volume
      setAudioState(prev => ({
        ...prev,
        duration: videoRef.current!.duration,
        isLoading: false,
      }))
    }
  }

  const handleVideoTimeUpdate = () => {
    if (videoRef.current) {
      setAudioState(prev => ({
        ...prev,
        currentTime: videoRef.current!.currentTime,
      }))
    }
  }

  const handleVideoEnded = () => {
    setAudioState(prev => ({
      ...prev,
      isPlaying: false,
      currentTime: 0,
    }))
  }

  const handleVideoError = () => {
    setAudioState(prev => ({
      ...prev,
      isLoading: false,
      error: '视频加载失败',
    }))
    setFileLoadError('视频加载失败，请检查文件格式是否支持')
  }

  const fetchData = async (page: number = 1) => {
    setLoading(true)
    try {
      const startDate = dateRange?.[0]?.format('YYYY-MM-DD')
      const endDate = dateRange?.[1]?.format('YYYY-MM-DD')
      const response = await historyApi.getList(page, pagination.pageSize, startDate, endDate, searchText || undefined)
      setData(response.items)
      setPagination((prev) => ({ ...prev, current: page, total: response.total }))
    } catch (error) {
      message.error('获取识别记录失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchData()
  }, [])

  // 搜索
  const handleSearch = () => {
    fetchData(1)
  }

  // 重置搜索
  const handleReset = () => {
    setDateRange(null)
    setSearchText('')
    fetchData(1)
  }

  const handleDelete = async (id: string) => {
    try {
      await historyApi.delete(id)
      message.success('删除成功')
      fetchData(pagination.current)
    } catch (error) {
      message.error('删除失败')
    }
  }

  const resetPlayerState = useCallback(() => {
    setAudioState({
      isPlaying: false,
      currentTime: 0,
      duration: 0,
      volume: 1,
      isLoading: false,
      error: null,
    })
    setFileLoadError(null)
  }, [])

  const handleViewDetail = async (record: ASRHistory) => {
    resetPlayerState()
    setDetailLoading(true)
    setModalVisible(true)
    setActiveTab('result')
    setEditingText('')
    setEditingLyrics('')
    setEditingSubtitle('')

    try {
      const detail = await historyApi.get(record.id)
      console.log('History detail:', detail)
      console.log('Metadata:', detail.metadata)
      setSelectedHistory(detail)
      setEditingText(detail.text || '')

      // 自动加载媒体文件
      if (detail.file) {
        loadMediaFile(detail.file)
      }

      if (detail.metadata?.lyrics_file_id || detail.metadata?.lyrics_file) {
        try {
          const lyricsContent = await historyApi.getLyricsContent(detail.id)
          console.log('Lyrics content:', lyricsContent)
          setEditingLyrics(lyricsContent)
          const parsed = parseLRC(lyricsContent)
          console.log('Parsed lyrics:', parsed)
          setParsedLyrics(parsed)
        } catch (e) {
          console.error('Failed to load lyrics:', e)
          setEditingLyrics('')
          setParsedLyrics([])
        }
      } else {
        setParsedLyrics([])
      }

      if (detail.metadata?.subtitle_file_id || detail.metadata?.subtitle_file) {
        try {
          const subtitleContent = await historyApi.getSubtitleContent(detail.id)
          console.log('Subtitle content:', subtitleContent)
          setEditingSubtitle(subtitleContent)
          const parsed = parseSRT(subtitleContent)
          console.log('Parsed subtitles:', parsed)
          setParsedSubtitles(parsed)
        } catch (e) {
          console.error('Failed to load subtitle:', e)
          setEditingSubtitle('')
          setParsedSubtitles([])
        }
      } else {
        setParsedSubtitles([])
      }
    } catch (error) {
      message.error('获取详情失败')
      setModalVisible(false)
    } finally {
      setDetailLoading(false)
    }
  }

  const loadMediaFile = useCallback(async (file: FileRecord) => {
    resetPlayerState()
    setAudioState(prev => ({ ...prev, isLoading: true }))
    setFileLoadError(null)

    try {
      const fileCategory = getFileCategory(file.mime_type)
      const streamUrl = fileApi.getStreamUrl(file.id)

      if (fileCategory === 'audio') {
        const response = await fetch(streamUrl)
        if (!response.ok) {
          throw new Error(`文件加载失败: ${response.status}`)
        }

        const blob = await response.blob()
        const url = URL.createObjectURL(blob)

        if (audioRef.current) {
          audioRef.current.pause()
        }
        const audio = new Audio(url)
        audioRef.current = audio

        audio.addEventListener('loadedmetadata', () => {
          setAudioState(prev => ({
            ...prev,
            duration: audio.duration,
            isLoading: false,
          }))
        })

        audio.addEventListener('timeupdate', () => {
          setAudioState(prev => ({
            ...prev,
            currentTime: audio.currentTime,
          }))
        })

        audio.addEventListener('ended', () => {
          setAudioState(prev => ({
            ...prev,
            isPlaying: false,
            currentTime: 0,
          }))
        })

        audio.addEventListener('error', () => {
          setAudioState(prev => ({
            ...prev,
            isLoading: false,
            error: '音频加载失败',
          }))
          setFileLoadError('音频加载失败，请检查文件格式是否支持')
        })

        audio.volume = audioState.volume
      } else if (fileCategory === 'video') {
        // 视频直接使用流URL，通过状态触发video元素加载
        setVideoSrc(streamUrl)
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : '文件加载失败'
      setAudioState(prev => ({
        ...prev,
        isLoading: false,
        error: errorMsg,
      }))
      setFileLoadError(errorMsg)
    }
  }, [audioState.volume, resetPlayerState])

  const handlePlayPause = () => {
    const fileCategory = selectedHistory?.file
      ? getFileCategory(selectedHistory.file.mime_type)
      : 'other'

    if (fileCategory === 'audio' && audioRef.current) {
      if (audioState.isPlaying) {
        audioRef.current.pause()
      } else {
        audioRef.current.play()
      }
      setAudioState(prev => ({ ...prev, isPlaying: !prev.isPlaying }))
    } else if (fileCategory === 'video' && videoRef.current) {
      if (audioState.isPlaying) {
        videoRef.current.pause()
      } else {
        videoRef.current.play()
      }
      setAudioState(prev => ({ ...prev, isPlaying: !prev.isPlaying }))
    }
  }

  const handleSeek = (time: number) => {
    const fileCategory = selectedHistory?.file
      ? getFileCategory(selectedHistory.file.mime_type)
      : 'other'

    if (fileCategory === 'audio' && audioRef.current) {
      audioRef.current.currentTime = time
      setAudioState(prev => ({ ...prev, currentTime: time }))
    } else if (fileCategory === 'video' && videoRef.current) {
      videoRef.current.currentTime = time
      setAudioState(prev => ({ ...prev, currentTime: time }))
    }
  }

  const handleVolumeChange = (value: number) => {
    const volume = value / 100
    if (audioRef.current) {
      audioRef.current.volume = volume
    }
    if (videoRef.current) {
      videoRef.current.volume = volume
    }
    setAudioState(prev => ({ ...prev, volume }))
  }

  const handleSkip = (seconds: number) => {
    const newTime = Math.max(0, Math.min(audioState.currentTime + seconds, audioState.duration))
    handleSeek(newTime)
  }

  const handleDownload = () => {
    if (selectedHistory?.file) {
      const url = fileApi.getStreamUrl(selectedHistory.file.id)
      const link = window.document.createElement('a')
      link.href = url
      link.download = selectedHistory.file.original_filename || 'audio file'
      link.click()
    }
  }

  const handleModalClose = () => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current = null
    }
    if (videoRef.current) {
      videoRef.current.pause()
      videoRef.current = null
    }
    resetPlayerState()
    setModalVisible(false)
    setSelectedHistory(null)
    setParsedLyrics([])
    setCurrentLyricIndex(-1)
    setEditingLyricIndex(-1)
    setEditingLyricText('')
    setParsedSubtitles([])
    setCurrentSubtitleIndex(-1)
    setLyricEditModalVisible(false)
    setEditingLyricLine(null)
    setEditingLyricLineIndex(-1)
    setSubtitleEditModalVisible(false)
    setEditingSubtitleLine(null)
    setEditingSubtitleLineIndex(-1)
    setEditingSubtitleText('')
    setVideoSrc(null)
  }

  const handleSaveLyricLine = async (index: number) => {
    if (!selectedHistory || editingLyricIndex === -1) return

    const newLyrics = [...parsedLyrics]
    newLyrics[index] = { ...newLyrics[index], text: editingLyricText }

    const lrcContent = newLyrics
      .map(line => `[${formatLrcTime(line.time)}]${line.text}`)
      .join('\n')

    setSaving(true)
    try {
      await historyApi.updateLyrics(selectedHistory.id, lrcContent)
      message.success('歌词保存成功')
      setEditingLyrics(lrcContent)
      setParsedLyrics(parseLRC(lrcContent))
      setEditingLyricIndex(-1)
      setEditingLyricText('')
    } catch (error) {
      message.error('歌词保存失败')
    } finally {
      setSaving(false)
    }
  }

  const handleViewFile = () => {
    if (selectedHistory?.file) {
      loadMediaFile(selectedHistory.file)
    }
  }

  const columns: ColumnsType<ASRHistory> = [
    {
      title: '时间',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 180,
      render: (text: string) => new Date(text).toLocaleString(),
    },
    {
      title: '文件名',
      dataIndex: 'original_filename',
      key: 'original_filename',
      width: 300,
      ellipsis: true,
      render: (text: string | null) => text || '-',
    },
    {
      title: '来源',
      dataIndex: 'source_type',
      key: 'source_type',
      width: 100,
      render: (text: string) => (
        <Tag color={text === 'realtime' ? 'green' : 'blue'}>
          {text === 'realtime' ? '录音' : '离线'}
        </Tag>
      ),
    },
    {
      title: '模型',
      dataIndex: 'model_name',
      key: 'model_name',
      width: 150,
    },
    {
      title: '语言',
      dataIndex: 'language',
      key: 'language',
      width: 100,
      render: (text: string) => languageLabel(text) || '自动检测',
    },
    {
      title: '识别结果预览',
      dataIndex: 'text_preview',
      key: 'text_preview',
      width: 120,
      ellipsis: true,
      render: (text: string) => {
        if (!text) return '-'
        return text.length > 10 ? text.substring(0, 10) + '...' : text
      },
    },
    {
      title: '操作',
      key: 'action',
      width: 150,
      fixed: 'right',
      render: (_, record) => (
        <Space>
          <Button
            type="link"
            size="small"
            icon={<EyeOutlined />}
            onClick={() => handleViewDetail(record)}
          >
            查看
          </Button>
          <Popconfirm
            title="确定删除此记录?"
            onConfirm={() => handleDelete(record.id)}
            okText="确定"
            cancelText="取消"
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ]

  return (
    <div>
      <Title level={3}>识别记录</Title>

      {/* 搜索栏 */}
      <Card className="mb-4">
        <Row gutter={16} align="middle">
          <Col span={8}>
            <Space>
              <span>时间范围:</span>
              <RangePicker
                value={dateRange}
                onChange={(dates) => setDateRange(dates)}
                format="YYYY-MM-DD"
                placeholder={['开始日期', '结束日期']}
              />
            </Space>
          </Col>
          <Col span={10}>
            <Input
              placeholder="搜索文件名或识别文本..."
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              onPressEnter={handleSearch}
              prefix={<SearchOutlined />}
              allowClear
            />
          </Col>
          <Col span={6}>
            <Space>
              <Button type="primary" icon={<SearchOutlined />} onClick={handleSearch}>
                搜索
              </Button>
              <Button icon={<ReloadOutlined />} onClick={handleReset}>
                重置
              </Button>
            </Space>
          </Col>
        </Row>
      </Card>

      {/* 表格 */}
      <Card>
        <Table
          columns={columns}
          dataSource={data}
          rowKey="id"
          loading={loading}
          scroll={{ x: 1200 }}
          pagination={{
            ...pagination,
            showSizeChanger: false,
            showTotal: (total) => `共 ${total} 条记录`,
            onChange: (page) => fetchData(page),
          }}
        />
      </Card>

      {/* 详情Modal */}
      <Modal
        title="识别详情"
        open={modalVisible}
        onCancel={handleModalClose}
        footer={null}
        width={900}
      >
        {detailLoading ? (
          <div className="flex flex-col items-center justify-center py-12">
            <Spin size="large" />
            <Text className="mt-4">加载中...</Text>
          </div>
        ) : selectedHistory ? (
          <div>
            {selectedHistory.file && (
              <Card
                size="small"
                title={
                  <Space>
                    {getFileTypeIcon(selectedHistory.file.mime_type)}
                    <span>原始文件信息</span>
                  </Space>
                }
                className="mb-4"

              >
                <Descriptions column={2} size="small" bordered>
                  <Descriptions.Item label="文件名" span={2}>
                    {selectedHistory.file.original_filename || '-'}
                  </Descriptions.Item>
                  <Descriptions.Item label="文件类型">
                    <Tag color="blue">{selectedHistory.file.mime_type || '未知'}</Tag>
                  </Descriptions.Item>
                  <Descriptions.Item label="文件大小">
                    {formatFileSize(selectedHistory.file.file_size || 0)}
                  </Descriptions.Item>
                  <Descriptions.Item label="时长">
                    {formatDuration(selectedHistory.file.duration)}
                  </Descriptions.Item>
                  <Descriptions.Item label="采样率">
                    {selectedHistory.file.sample_rate
                      ? `${selectedHistory.file.sample_rate} Hz`
                      : '-'}
                  </Descriptions.Item>
                  <Descriptions.Item label="声道数">
                    {selectedHistory.file.channels || '-'}
                  </Descriptions.Item>
                  <Descriptions.Item label="音质类型">
                    {selectedHistory.file.is_lossless !== null ? (
                      <Tag color={selectedHistory.file.is_lossless ? 'green' : 'orange'}>
                        {selectedHistory.file.is_lossless ? '无损' : '有损'}
                      </Tag>
                    ) : (
                      '-'
                    )}
                  </Descriptions.Item>
                  <Descriptions.Item label="比特率" span={2}>
                    {selectedHistory.file.bitrate || '-'}
                  </Descriptions.Item>
                  <Descriptions.Item label="上传时间" span={2}>
                    {selectedHistory.file.created_at
                      ? new Date(selectedHistory.file.created_at).toLocaleString()
                      : '-'}
                  </Descriptions.Item>
                </Descriptions>

                {fileLoadError ? (
                  <Alert
                    type="error"
                    message="文件加载失败"
                    description={fileLoadError}
                    showIcon
                    icon={<WarningOutlined />}
                    className="mt-4"
                    action={
                      <Button size="small" onClick={handleViewFile}>
                        重试
                      </Button>
                    }
                  />
                ) : (
                  selectedHistory.file && getFileCategory(selectedHistory.file.mime_type) !== 'other' && (
                    <div className="mt-4">
                      {/* 音频加载中状态 */}
                      {getFileCategory(selectedHistory.file.mime_type) === 'audio' && audioState.isLoading && (
                        <div className="flex flex-col items-center justify-center py-8">
                          <Spin indicator={<LoadingOutlined style={{ fontSize: 48 }} spin />} />
                          <Text className="mt-4">正在加载媒体文件...</Text>
                        </div>
                      )}

                      {getFileCategory(selectedHistory.file.mime_type) === 'audio' && !audioState.isLoading && (
                        <div className="space-y-4">
                          <div className="flex items-center gap-4">
                            <Button
                              type="primary"
                              size="large"
                              icon={audioState.isPlaying ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
                              onClick={handlePlayPause}
                              disabled={audioState.duration === 0}
                            >
                              {audioState.isPlaying ? '暂停' : '播放'}
                            </Button>

                            <Tooltip title="后退5秒">
                              <Button
                                icon={<StepBackwardOutlined />}
                                onClick={() => handleSkip(-5)}
                                disabled={audioState.duration === 0}
                              />
                            </Tooltip>

                            <Tooltip title="前进5秒">
                              <Button
                                icon={<StepForwardOutlined />}
                                onClick={() => handleSkip(5)}
                                disabled={audioState.duration === 0}
                              />
                            </Tooltip>

                            <div className="flex-1">
                              <Slider
                                value={audioState.currentTime}
                                max={audioState.duration || 100}
                                onChange={handleSeek}
                                tooltip={{ formatter: (value) => formatDuration(value || 0) }}
                                disabled={audioState.duration === 0}
                              />
                            </div>

                            <Text className="text-gray-500 whitespace-nowrap">
                              {formatDuration(audioState.currentTime)} / {formatDuration(audioState.duration)}
                            </Text>
                          </div>

                          <div className="flex items-center gap-4">
                            <SoundOutlined />
                            <Slider
                              style={{ width: 120 }}
                              value={audioState.volume * 100}
                              onChange={handleVolumeChange}
                              tooltip={{ formatter: (value) => `${value}%` }}
                            />
                            <Button
                              icon={<DownloadOutlined />}
                              onClick={handleDownload}
                              disabled={!selectedHistory?.file}
                            >
                              下载
                            </Button>
                          </div>

                          <Progress
                            percent={audioState.duration > 0 ? (audioState.currentTime / audioState.duration) * 100 : 0}
                            showInfo={false}
                            strokeColor="#1890ff"
                          />
                        </div>
                      )}

                      {getFileCategory(selectedHistory.file.mime_type) === 'video' && (
                        <div className="space-y-4">
                          <div className="bg-black rounded-lg overflow-hidden">
                            <video
                              key={videoSrc || 'empty'}
                              ref={videoRef}
                              src={videoSrc || undefined}
                              className="w-full max-h-64"
                              controls={false}
                              preload="metadata"
                              onLoadedMetadata={handleVideoLoadedMetadata}
                              onTimeUpdate={handleVideoTimeUpdate}
                              onEnded={handleVideoEnded}
                              onError={handleVideoError}
                            />
                          </div>

                          <div className="flex items-center gap-4">
                            <Button
                              type="primary"
                              size="large"
                              icon={audioState.isPlaying ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
                              onClick={handlePlayPause}
                              disabled={audioState.duration === 0}
                            >
                              {audioState.isPlaying ? '暂停' : '播放'}
                            </Button>

                            <Tooltip title="后退5秒">
                              <Button
                                icon={<StepBackwardOutlined />}
                                onClick={() => handleSkip(-5)}
                                disabled={audioState.duration === 0}
                              />
                            </Tooltip>

                            <Tooltip title="前进5秒">
                              <Button
                                icon={<StepForwardOutlined />}
                                onClick={() => handleSkip(5)}
                                disabled={audioState.duration === 0}
                              />
                            </Tooltip>

                            <div className="flex-1">
                              <Slider
                                value={audioState.currentTime}
                                max={audioState.duration || 100}
                                onChange={handleSeek}
                                tooltip={{ formatter: (value) => formatDuration(value || 0) }}
                                disabled={audioState.duration === 0}
                              />
                            </div>

                            <Text className="text-gray-500 whitespace-nowrap">
                              {formatDuration(audioState.currentTime)} / {formatDuration(audioState.duration)}
                            </Text>
                          </div>

                          <div className="flex items-center gap-4">
                            <SoundOutlined />
                            <Slider
                              style={{ width: 120 }}
                              value={audioState.volume * 100}
                              onChange={handleVolumeChange}
                              tooltip={{ formatter: (value) => `${value}%` }}
                            />
                            <Button
                              icon={<DownloadOutlined />}
                              onClick={handleDownload}
                              disabled={!selectedHistory?.file}
                            >
                              下载
                            </Button>
                          </div>

                          <Progress
                            percent={audioState.duration > 0 ? (audioState.currentTime / audioState.duration) * 100 : 0}
                            showInfo={false}
                            strokeColor="#1890ff"
                          />
                        </div>
                      )}

                      {getFileCategory(selectedHistory.file.mime_type) === 'audio' && parsedLyrics.length > 0 && (
                        <div className="mt-4 p-4 bg-gray-50 rounded-lg max-h-48 overflow-y-auto">
                          <div className="text-sm font-medium text-gray-500 mb-2">歌词同步</div>
                          {parsedLyrics.map((line, index) => (
                            <div
                              key={index}
                              className={`group py-1 px-2 rounded cursor-pointer flex items-center gap-2 ${currentLyricIndex === index
                                  ? 'bg-blue-100 text-blue-700 font-medium'
                                  : 'text-gray-600 hover:bg-gray-100'
                                }`}
                              onClick={() => {
                                if (audioRef.current) {
                                  audioRef.current.currentTime = line.time
                                  setAudioState(prev => ({ ...prev, currentTime: line.time }))
                                }
                              }}
                            >
                              <span className="text-xs text-gray-400 w-16 flex-shrink-0">
                                {formatLrcTime(line.time)}
                              </span>
                              <span className="flex-1">{line.text}</span>
                              <Button
                                type="link"
                                size="small"
                                icon={<EditOutlined />}
                                className="opacity-0 group-hover:opacity-100 transition-opacity"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setEditingLyricLine(line)
                                  setEditingLyricLineIndex(index)
                                  setEditingLyricText(line.text)
                                  setLyricEditModalVisible(true)
                                }}
                              />
                            </div>
                          ))}
                        </div>
                      )}

                      {getFileCategory(selectedHistory.file.mime_type) === 'video' && parsedSubtitles.length > 0 && (
                        <div className="mt-4 p-4 bg-gray-50 rounded-lg max-h-48 overflow-y-auto">
                          <div className="text-sm font-medium text-gray-500 mb-2">字幕同步</div>
                          {parsedSubtitles.map((line, index) => (
                            <div
                              key={index}
                              className={`group py-1 px-2 rounded cursor-pointer flex items-center gap-2 ${currentSubtitleIndex === index
                                  ? 'bg-blue-100 text-blue-700 font-medium'
                                  : 'text-gray-600 hover:bg-gray-100'
                                }`}
                              onClick={() => {
                                if (videoRef.current) {
                                  videoRef.current.currentTime = line.time
                                  setAudioState(prev => ({ ...prev, currentTime: line.time }))
                                }
                              }}
                            >
                              <span className="text-xs text-gray-400 w-16 flex-shrink-0">
                                {formatLrcTime(line.time)}
                              </span>
                              <span className="flex-1">{line.text}</span>
                              <Button
                                type="link"
                                size="small"
                                icon={<EditOutlined />}
                                className="opacity-0 group-hover:opacity-100 transition-opacity"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setEditingSubtitleLine(line)
                                  setEditingSubtitleLineIndex(index)
                                  setEditingSubtitleText(line.text)
                                  setSubtitleEditModalVisible(true)
                                }}
                              />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                )}

                {selectedHistory.file && getFileCategory(selectedHistory.file.mime_type) === 'other' && (
                  <div className="text-center py-4 mt-4">
                    <Text type="secondary">该文件类型不支持预览</Text>
                    <div className="mt-4">
                      <Button
                        type="primary"
                        icon={<DownloadOutlined />}
                        onClick={handleDownload}
                      >
                        下载文件
                      </Button>
                    </div>
                  </div>
                )}
              </Card>
            )}

            <Card size="small" title="识别信息" className="mb-4">
              <Descriptions column={2} size="small">
                <Descriptions.Item label="识别时间">
                  {new Date(selectedHistory.created_at).toLocaleString()}
                </Descriptions.Item>
                <Descriptions.Item label="来源">
                  <Tag color={selectedHistory.source_type === 'realtime' ? 'green' : 'blue'}>
                    {selectedHistory.source_type === 'realtime' ? '录音' : '离线'}
                  </Tag>
                </Descriptions.Item>
                <Descriptions.Item label="模型">
                  {selectedHistory.model_name}
                </Descriptions.Item>
                <Descriptions.Item label="语言">
                  {selectedHistory.language || '自动检测'}
                </Descriptions.Item>
              </Descriptions>

              {((getFileCategory(selectedHistory.file.mime_type) === 'audio' && selectedHistory.metadata?.lyrics_file) ||
                (getFileCategory(selectedHistory.file.mime_type) === 'video' && selectedHistory.metadata?.subtitle_file)) && (
                  <div className="mt-4 pt-4 border-t border-gray-200">
                    <div className="text-sm text-gray-500 mb-2">附加文件:</div>
                    <Space>
                      <Button
                        size="small"
                        icon={<DownloadOutlined />}
                        onClick={() => {
                          const url = historyApi.getLyricsDownloadUrl(selectedHistory.id)
                          const a = document.createElement('a')
                          a.href = url
                          a.download = selectedHistory.metadata?.lyrics_file as string
                          document.body.appendChild(a)
                          a.click()
                          document.body.removeChild(a)
                        }}
                      >
                        下载歌词 (LRC)
                      </Button>
                      <Button
                        size="small"
                        icon={<DownloadOutlined />}
                        onClick={() => {
                          const url = historyApi.getSubtitleDownloadUrl(selectedHistory.id)
                          const a = document.createElement('a')
                          a.href = url
                          a.download = selectedHistory.metadata?.subtitle_file as string
                          document.body.appendChild(a)
                          a.click()
                          document.body.removeChild(a)
                        }}
                      >
                        下载字幕 (SRT)
                      </Button>
                    </Space>
                  </div>
                )}
            </Card>

            <Tabs
              activeKey={activeTab}
              onChange={setActiveTab}
              items={[
                {
                  key: 'result',
                  label: '识别结果',
                  children: (
                    <div>
                      <div className="flex justify-between items-center mb-2">
                        <div className="font-medium">识别文本</div>
                        <Button
                          type="primary"
                          size="small"
                          loading={saving}
                          onClick={async () => {
                            if (!selectedHistory) return
                            setSaving(true)
                            try {
                              await historyApi.updateText(selectedHistory.id, editingText)
                              message.success('保存成功')
                              setSelectedHistory({ ...selectedHistory, text: editingText })
                              fetchData(pagination.current)
                            } catch (error) {
                              message.error('保存失败')
                            } finally {
                              setSaving(false)
                            }
                          }}
                        >
                          保存
                        </Button>
                      </div>
                      <TextArea
                        value={editingText}
                        onChange={(e) => setEditingText(e.target.value)}
                        rows={10}
                        className="font-mono"
                      />
                    </div>
                  ),
                },
                {
                  key: 'lyrics',
                  label: '歌词',
                  children: (
                    <div>
                      {(selectedHistory?.metadata?.lyrics_file_id || selectedHistory?.metadata?.lyrics_file) ? (
                        <div>
                          <div className="flex justify-between items-center mb-2">
                            <div className="font-medium">歌词文件 (LRC)</div>
                            <Button
                              type="primary"
                              size="small"
                              loading={saving}
                              onClick={async () => {
                                if (!selectedHistory) return
                                setSaving(true)
                                try {
                                  await historyApi.updateLyrics(selectedHistory.id, editingLyrics)
                                  message.success('保存成功')
                                  const detail = await historyApi.get(selectedHistory.id)
                                  setSelectedHistory(detail)
                                  fetchData(pagination.current)
                                } catch (error) {
                                  message.error('保存失败')
                                } finally {
                                  setSaving(false)
                                }
                              }}
                            >
                              保存
                            </Button>
                          </div>
                          <TextArea
                            value={editingLyrics}
                            onChange={(e) => setEditingLyrics(e.target.value)}
                            rows={15}
                            className="font-mono"
                          />
                        </div>
                      ) : (
                        <div className="text-center py-8 text-gray-400">
                          该记录没有歌词文件
                        </div>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'subtitle',
                  label: '字幕',
                  children: (
                    <div>
                      {(selectedHistory?.metadata?.subtitle_file_id || selectedHistory?.metadata?.subtitle_file) ? (
                        <div>
                          <div className="flex justify-between items-center mb-2">
                            <div className="font-medium">字幕文件 (SRT)</div>
                            <Button
                              type="primary"
                              size="small"
                              loading={saving}
                              onClick={async () => {
                                if (!selectedHistory) return
                                setSaving(true)
                                try {
                                  await historyApi.updateSubtitle(selectedHistory.id, editingSubtitle)
                                  message.success('保存成功')
                                  const detail = await historyApi.get(selectedHistory.id)
                                  setSelectedHistory(detail)
                                  fetchData(pagination.current)
                                } catch (error) {
                                  message.error('保存失败')
                                } finally {
                                  setSaving(false)
                                }
                              }}
                            >
                              保存
                            </Button>
                          </div>
                          <TextArea
                            value={editingSubtitle}
                            onChange={(e) => setEditingSubtitle(e.target.value)}
                            rows={15}
                            className="font-mono"
                          />
                        </div>
                      ) : (
                        <div className="text-center py-8 text-gray-400">
                          该记录没有字幕文件
                        </div>
                      )}
                    </div>
                  ),
                },
              ]}
            />
          </div>
        ) : null}
      </Modal>

      {/* 歌词行编辑 Modal */}
      <Modal
        title="修改歌词"
        open={lyricEditModalVisible}
        onCancel={() => {
          setLyricEditModalVisible(false)
          setEditingLyricLine(null)
          setEditingLyricLineIndex(-1)
          setEditingLyricText('')
        }}
        footer={[
          <Button
            key="cancel"
            onClick={() => {
              setLyricEditModalVisible(false)
              setEditingLyricLine(null)
              setEditingLyricLineIndex(-1)
              setEditingLyricText('')
            }}
          >
            取消
          </Button>,
          <Button
            key="save"
            type="primary"
            loading={saving}
            onClick={async () => {
              if (!selectedHistory || editingLyricLineIndex === -1) return

              const newLyrics = [...parsedLyrics]
              newLyrics[editingLyricLineIndex] = { ...newLyrics[editingLyricLineIndex], text: editingLyricText }

              const lrcContent = newLyrics
                .map(line => `[${formatLrcTime(line.time)}]${line.text}`)
                .join('\n')

              setSaving(true)
              try {
                await historyApi.updateLyrics(selectedHistory.id, lrcContent)
                message.success('歌词保存成功')
                setEditingLyrics(lrcContent)
                setParsedLyrics(parseLRC(lrcContent))
                setLyricEditModalVisible(false)
                setEditingLyricLine(null)
                setEditingLyricLineIndex(-1)
                setEditingLyricText('')
              } catch (error) {
                message.error('歌词保存失败')
              } finally {
                setSaving(false)
              }
            }}
          >
            保存
          </Button>,
        ]}
      >
        <div className="mb-4">
          <div className="text-sm text-gray-500 mb-2">
            时间: {editingLyricLine ? formatLrcTime(editingLyricLine.time) : ''}
          </div>
          <TextArea
            value={editingLyricText}
            onChange={(e) => setEditingLyricText(e.target.value)}
            rows={3}
            className="font-mono"
          />
        </div>
      </Modal>

      {/* 字幕行编辑 Modal */}
      <Modal
        title="修改字幕"
        open={subtitleEditModalVisible}
        onCancel={() => {
          setSubtitleEditModalVisible(false)
          setEditingSubtitleLine(null)
          setEditingSubtitleLineIndex(-1)
          setEditingSubtitleText('')
        }}
        footer={[
          <Button
            key="cancel"
            onClick={() => {
              setSubtitleEditModalVisible(false)
              setEditingSubtitleLine(null)
              setEditingSubtitleLineIndex(-1)
              setEditingSubtitleText('')
            }}
          >
            取消
          </Button>,
          <Button
            key="save"
            type="primary"
            loading={saving}
            onClick={async () => {
              if (!selectedHistory || editingSubtitleLineIndex === -1) return

              const newSubtitles = [...parsedSubtitles]
              newSubtitles[editingSubtitleLineIndex] = { ...newSubtitles[editingSubtitleLineIndex], text: editingSubtitleText }

              // 生成 SRT 格式内容
              let srtContent = ''
              newSubtitles.forEach((line, idx) => {
                const startTime = formatSrtTime(line.time)
                const endTime = formatSrtTime(newSubtitles[idx + 1]?.time || line.time + 3)
                srtContent += `${idx + 1}\n${startTime} --> ${endTime}\n${line.text}\n\n`
              })

              setSaving(true)
              try {
                await historyApi.updateSubtitle(selectedHistory.id, srtContent)
                message.success('字幕保存成功')
                setEditingSubtitle(srtContent)
                setParsedSubtitles(parseSRT(srtContent))
                setSubtitleEditModalVisible(false)
                setEditingSubtitleLine(null)
                setEditingSubtitleLineIndex(-1)
                setEditingSubtitleText('')
              } catch (error) {
                message.error('字幕保存失败')
              } finally {
                setSaving(false)
              }
            }}
          >
            保存
          </Button>,
        ]}
      >
        <div className="mb-4">
          <div className="text-sm text-gray-500 mb-2">
            时间: {editingSubtitleLine ? formatLrcTime(editingSubtitleLine.time) : ''}
          </div>
          <TextArea
            value={editingSubtitleText}
            onChange={(e) => setEditingSubtitleText(e.target.value)}
            rows={3}
            className="font-mono"
          />
        </div>
      </Modal>
    </div>
  )
}
