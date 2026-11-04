import { useState, useEffect, useRef, useCallback } from 'react'
import {
  Card,
  Table,
  Typography,
  message,
  Modal,
  Spin,
} from 'antd'
import dayjs from 'dayjs'
import { historyApi, fileApi } from '@/services/api'
import { useLanguages } from "@/services/languages"
import type { ASRHistory, FileRecord } from '@/types'
import { buildHistoryColumns } from '@/components/history/historyColumns'
import { LyricLineEditModal } from '@/components/history/LyricLineEditModal'
import { HistoryMediaPanel } from '@/components/history/HistoryMediaPanel'
import { HistoryInfoCard } from '@/components/history/HistoryInfoCard'
import { HistoryContentTabs } from '@/components/history/HistoryContentTabs'
import { HistoryToolbar } from '@/components/history/HistoryToolbar'
import {
  formatLrcTime,
  formatSrtTime,
  getFileCategory,
  parseLRC,
  parseSRT,
  type AudioState,
  type LyricLine,
} from '@/components/history/historyUtils'

const { Title, Text } = Typography

export default function History() {
  const languages = useLanguages()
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
      ? getFileCategory(selectedHistory.file?.mime_type)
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
      ? getFileCategory(selectedHistory.file?.mime_type)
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

  const handleViewFile = () => {
    if (selectedHistory?.file) {
      loadMediaFile(selectedHistory.file)
    }
  }

  const columns = buildHistoryColumns({
    languages,
    onViewDetail: (record) => handleViewDetail(record),
    onDelete: (id) => handleDelete(id),
  })

  const resetLyricEdit = () => {
    setLyricEditModalVisible(false)
    setEditingLyricLine(null)
    setEditingLyricLineIndex(-1)
    setEditingLyricText('')
  }

  const saveLyricLine = async () => {
    if (!selectedHistory || editingLyricLineIndex === -1) return
    const newLyrics = [...parsedLyrics]
    newLyrics[editingLyricLineIndex] = {
      ...newLyrics[editingLyricLineIndex],
      text: editingLyricText,
    }
    const lrcContent = newLyrics
      .map((line) => `[${formatLrcTime(line.time)}]${line.text}`)
      .join('\n')

    setSaving(true)
    try {
      await historyApi.updateLyrics(selectedHistory.id, lrcContent)
      message.success('歌词保存成功')
      setEditingLyrics(lrcContent)
      setParsedLyrics(parseLRC(lrcContent))
      resetLyricEdit()
    } catch {
      message.error('歌词保存失败')
    } finally {
      setSaving(false)
    }
  }

  const resetSubtitleEdit = () => {
    setSubtitleEditModalVisible(false)
    setEditingSubtitleLine(null)
    setEditingSubtitleLineIndex(-1)
    setEditingSubtitleText('')
  }

  const saveSubtitleLine = async () => {
    if (!selectedHistory || editingSubtitleLineIndex === -1) return
    const newSubtitles = [...parsedSubtitles]
    newSubtitles[editingSubtitleLineIndex] = {
      ...newSubtitles[editingSubtitleLineIndex],
      text: editingSubtitleText,
    }

    // 重新生成 SRT 内容：每行的结束时间取下一条的起始时间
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
      resetSubtitleEdit()
    } catch {
      message.error('字幕保存失败')
    } finally {
      setSaving(false)
    }
  }

  const seekToTime = (time: number) => {
    if (audioRef.current) audioRef.current.currentTime = time
    if (videoRef.current) videoRef.current.currentTime = time
    setAudioState((prev) => ({ ...prev, currentTime: time }))
  }

  /** 三个页签整段保存：文本直接回填，歌词/字幕要重新拉详情 */
  const saveContent = async (kind: 'text' | 'lyrics' | 'subtitle') => {
    if (!selectedHistory) return
    setSaving(true)
    try {
      if (kind === 'text') {
        await historyApi.updateText(selectedHistory.id, editingText)
        setSelectedHistory({ ...selectedHistory, text: editingText })
      } else if (kind === 'lyrics') {
        await historyApi.updateLyrics(selectedHistory.id, editingLyrics)
        setSelectedHistory(await historyApi.get(selectedHistory.id))
      } else {
        await historyApi.updateSubtitle(selectedHistory.id, editingSubtitle)
        setSelectedHistory(await historyApi.get(selectedHistory.id))
      }
      message.success('保存成功')
      fetchData(pagination.current)
    } catch {
      message.error('保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <Title level={3}>识别记录</Title>

      {/* 搜索栏 */}
      <HistoryToolbar
        dateRange={dateRange}
        onDateRangeChange={setDateRange}
        searchText={searchText}
        onSearchTextChange={setSearchText}
        onSearch={handleSearch}
        onReset={handleReset}
      />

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
              <HistoryMediaPanel
                file={selectedHistory.file}
                fileLoadError={fileLoadError}
                onRetry={handleViewFile}
                audioState={audioState}
                onPlayPause={handlePlayPause}
                onSeek={handleSeek}
                onVolumeChange={handleVolumeChange}
                onSkip={handleSkip}
                onDownload={handleDownload}
                videoSrc={videoSrc}
                videoRef={videoRef}
                onVideoLoadedMetadata={handleVideoLoadedMetadata}
                onVideoTimeUpdate={handleVideoTimeUpdate}
                onVideoEnded={handleVideoEnded}
                onVideoError={handleVideoError}
                lyrics={parsedLyrics}
                currentLyricIndex={currentLyricIndex}
                subtitles={parsedSubtitles}
                currentSubtitleIndex={currentSubtitleIndex}
                onSeekToTime={seekToTime}
                onEditLyric={(line, index) => {
                  setEditingLyricLine(line)
                  setEditingLyricLineIndex(index)
                  setEditingLyricText(line.text)
                  setLyricEditModalVisible(true)
                }}
                onEditSubtitle={(line, index) => {
                  setEditingSubtitleLine(line)
                  setEditingSubtitleLineIndex(index)
                  setEditingSubtitleText(line.text)
                  setSubtitleEditModalVisible(true)
                }}
              />
            )}

            <HistoryInfoCard record={selectedHistory} />

            <HistoryContentTabs
              activeTab={activeTab}
              onTabChange={setActiveTab}
              text={editingText}
              onTextChange={setEditingText}
              lyrics={editingLyrics}
              onLyricsChange={setEditingLyrics}
              hasLyrics={Boolean(
                selectedHistory.metadata?.lyrics_file_id || selectedHistory.metadata?.lyrics_file
              )}
              subtitle={editingSubtitle}
              onSubtitleChange={setEditingSubtitle}
              hasSubtitle={Boolean(
                selectedHistory.metadata?.subtitle_file_id || selectedHistory.metadata?.subtitle_file
              )}
              saving={saving}
              onSaveText={() => saveContent('text')}
              onSaveLyrics={() => saveContent('lyrics')}
              onSaveSubtitle={() => saveContent('subtitle')}
            />
          </div>
        ) : null}
      </Modal>

      <LyricLineEditModal
        open={lyricEditModalVisible}
        title="修改歌词"
        time={editingLyricLine?.time}
        text={editingLyricText}
        saving={saving}
        onTextChange={setEditingLyricText}
        onSave={saveLyricLine}
        onClose={resetLyricEdit}
      />

      <LyricLineEditModal
        open={subtitleEditModalVisible}
        title="修改字幕"
        time={editingSubtitleLine?.time}
        text={editingSubtitleText}
        saving={saving}
        onTextChange={setEditingSubtitleText}
        onSave={saveSubtitleLine}
        onClose={resetSubtitleEdit}
      />
    </div>
  )
}
