import { useState, useRef, useEffect } from 'react'
import { Card, Button, Typography, message, Space, Select, Modal, Input, Tabs, InputNumber, Row, Col } from 'antd'
import {
  AudioOutlined,
  StopOutlined,
  AudioMutedOutlined,
  LoadingOutlined,
  CheckCircleOutlined,
  ScissorOutlined,
  PlayCircleOutlined,
} from '@ant-design/icons'
import { asrApi } from '@/services/api'
import Waveform from '@/components/Waveform'
import AudioPlayer from '@/components/AudioPlayer'
import { trimAudioBuffer, audioBufferToBlob, formatTime } from '@/utils/audio'

const { Title, Paragraph } = Typography
const { TextArea } = Input

const MODEL_CHOICES = [
  { label: 'Qwen3-ASR-1.7B', value: 'Qwen3-ASR-1.7B' },
]

type RecordingState = 'idle' | 'recording' | 'recorded' | 'processing' | 'recognized'

export default function Realtime() {
  // State
  const [recordingState, setRecordingState] = useState<RecordingState>('idle')
  const [modelName, setModelName] = useState('Qwen3-ASR-1.7B')
  const [result, setResult] = useState('')
  const [taskProgress, setTaskProgress] = useState(0)
  const [taskMessage, setTaskMessage] = useState('')
  const [activeTab, setActiveTab] = useState('play') // 默认显示播放进度Tab
  
  // Audio state
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null)
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [selectionStart, setSelectionStart] = useState<number | null>(null)
  const [selectionEnd, setSelectionEnd] = useState<number | null>(null)
  
  // Refs
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const audioChunksRef = useRef<Blob[]>([])
  const audioContextRef = useRef<AudioContext | null>(null)
  const audioSourceRef = useRef<AudioBufferSourceNode | null>(null)
  const animationFrameRef = useRef<number | null>(null)
  const startTimeRef = useRef<number>(0)

  // Initialize AudioContext
  useEffect(() => {
    audioContextRef.current = new AudioContext()
    return () => {
      if (audioContextRef.current) {
        audioContextRef.current.close()
      }
    }
  }, [])

  // Recording functions
  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mediaRecorder = new MediaRecorder(stream, {
        mimeType: 'audio/webm;codecs=opus'
      })
      mediaRecorderRef.current = mediaRecorder
      audioChunksRef.current = []

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data)
        }
      }

      mediaRecorder.onstop = async () => {
        const blob = new Blob(audioChunksRef.current, { type: 'audio/webm' })
        setAudioBlob(blob)
        
        // Decode audio for visualization
        if (audioContextRef.current) {
          const arrayBuffer = await blob.arrayBuffer()
          const buffer = await audioContextRef.current.decodeAudioData(arrayBuffer)
          setAudioBuffer(buffer)
          setDuration(buffer.duration)
        }
        
        setRecordingState('recorded')
        message.success('录音完成')
      }

      mediaRecorder.start(1000)
      setRecordingState('recording')
      message.success('开始录音')
    } catch (error) {
      message.error('无法访问麦克风: ' + (error as Error).message)
    }
  }

  const stopRecording = () => {
    if (mediaRecorderRef.current && recordingState === 'recording') {
      mediaRecorderRef.current.stop()
      mediaRecorderRef.current.stream.getTracks().forEach((track) => track.stop())
    }
  }

  // Playback functions
  const playAudio = () => {
    if (!audioContextRef.current || !audioBuffer) return

    // Stop current playback
    if (audioSourceRef.current) {
      audioSourceRef.current.stop()
      audioSourceRef.current = null
    }

    // Create new source
    const source = audioContextRef.current.createBufferSource()
    source.buffer = audioBuffer
    source.connect(audioContextRef.current.destination)
    
    source.onended = () => {
      setIsPlaying(false)
      setCurrentTime(0)
    }

    source.start(0, currentTime)
    startTimeRef.current = audioContextRef.current.currentTime - currentTime
    audioSourceRef.current = source
    setIsPlaying(true)

    // Update progress
    const updateProgress = () => {
      if (!audioContextRef.current || !isPlaying) return
      
      const elapsed = audioContextRef.current.currentTime - startTimeRef.current
      setCurrentTime(Math.min(elapsed, duration))
      
      if (elapsed < duration) {
        animationFrameRef.current = requestAnimationFrame(updateProgress)
      }
    }
    
    updateProgress()
  }

  const pauseAudio = () => {
    if (audioSourceRef.current) {
      audioSourceRef.current.stop()
      audioSourceRef.current = null
    }
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current)
    }
    setIsPlaying(false)
  }

  const handlePlayPause = () => {
    if (isPlaying) {
      pauseAudio()
    } else {
      playAudio()
    }
  }

  const handleSeek = (time: number) => {
    setCurrentTime(time)
    if (isPlaying) {
      pauseAudio()
      playAudio()
    }
  }

  const handleForward = () => {
    handleSeek(Math.min(currentTime + 5, duration))
  }

  const handleBackward = () => {
    handleSeek(Math.max(currentTime - 5, 0))
  }

  // Selection functions
  const handleSelectionChange = (start: number, end: number) => {
    setSelectionStart(start)
    setSelectionEnd(end)
  }

  // 时间输入框处理函数
  const formatToMMSS = (value: number | undefined): string => {
    if (value === undefined) return '00:00'
    const mins = Math.floor(value / 60)
    const secs = Math.floor(value % 60)
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`
  }

  const parseMMSS = (displayValue: string | undefined): number => {
    if (!displayValue) return 0
    
    const parts = displayValue.split(':')
    if (parts.length === 2) {
      const mins = parseInt(parts[0], 10)
      const secs = parseInt(parts[1], 10)
      if (!isNaN(mins) && !isNaN(secs)) {
        return mins * 60 + secs
      }
    }
    
    const num = parseFloat(displayValue)
    return isNaN(num) ? 0 : num
  }

  const handleStartTimeChange = (value: number | null) => {
    if (value === null || selectionEnd === null) return
    const newStart = Math.max(0, Math.min(value, selectionEnd - 0.1))
    setSelectionStart(newStart)
  }

  const handleEndTimeChange = (value: number | null) => {
    if (value === null || selectionStart === null) return
    const newEnd = Math.min(duration, Math.max(value, selectionStart + 0.1))
    setSelectionEnd(newEnd)
  }

  // Trim function
  const handleTrim = async () => {
    if (!audioBuffer || selectionStart === null || selectionEnd === null) return

    try {
      message.loading({ content: '正在剪辑...', key: 'trim' })
      
      const trimmedBuffer = trimAudioBuffer(audioBuffer, selectionStart, selectionEnd)
      const trimmedBlob = await audioBufferToBlob(trimmedBuffer)
      
      setAudioBuffer(trimmedBuffer)
      setAudioBlob(trimmedBlob)
      setDuration(trimmedBuffer.duration)
      setCurrentTime(0)
      setSelectionStart(null)
      setSelectionEnd(null)
      
      message.success({ content: '剪辑完成', key: 'trim' })
    } catch (error) {
      message.error({ content: '剪辑失败: ' + (error as Error).message, key: 'trim' })
    }
  }

  // Download function
  const handleDownload = () => {
    if (!audioBlob) return

    const url = URL.createObjectURL(audioBlob)
    const a = document.createElement('a')
    a.href = url
    a.download = `recording_${new Date().toISOString().slice(0, 19).replace(/[:-]/g, '')}.wav`
    a.click()
    URL.revokeObjectURL(url)
    message.success('录音已下载')
  }

  // Delete function
  const handleDelete = () => {
    Modal.confirm({
      title: '确认删除',
      content: '确定要删除这段录音吗？',
      onOk: () => {
        // Stop playback
        if (audioSourceRef.current) {
          audioSourceRef.current.stop()
        }
        
        // Reset state
        setAudioBuffer(null)
        setAudioBlob(null)
        setResult('')
        setCurrentTime(0)
        setDuration(0)
        setSelectionStart(null)
        setSelectionEnd(null)
        setIsPlaying(false)
        setRecordingState('idle')
        
        message.success('录音已删除')
      },
    })
  }

  // ASR recognition
  const handleRecognize = async () => {
    if (!audioBlob) return

    setRecordingState('processing')
    message.loading({ content: '正在识别...', key: 'recognizing' })

    try {
      // Convert Blob to File
      const audioFile = new File(
        [audioBlob], 
        `recording_${new Date().toISOString().slice(0, 19).replace(/[:-]/g, '')}.wav`,
        { type: 'audio/wav' }
      )
      
      setTaskProgress(0)
      setTaskMessage('任务已加入离线队列…')
      const response = await asrApi.recognizeRealtime(audioFile, modelName, (progress) => {
        setTaskProgress(progress.progress)
        setTaskMessage(progress.message || '正在识别…')
        message.loading({ content: progress.message || '正在识别…', key: 'recognizing' })
      })

      let displayText = response.text
      if (response.language) {
        displayText = `[检测语言: ${response.language}]\n\n${displayText}`
      }

      setResult(displayText)
      setRecordingState('recognized')
      setTaskProgress(100)
      message.success({ content: '识别完成！', key: 'recognizing' })
    } catch (error) {
      setRecordingState('recorded')
      message.error({
        content: '识别失败: ' + (error as Error).message,
        key: 'recognizing',
      })
    }
  }

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (mediaRecorderRef.current) {
        mediaRecorderRef.current.stream.getTracks().forEach((track) => track.stop())
      }
      if (audioSourceRef.current) {
        audioSourceRef.current.stop()
      }
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current)
      }
    }
  }, [])

  const isProcessing = recordingState === 'processing'

  return (
    <div className="max-w-4xl mx-auto">
      <Title level={3}>录音识别</Title>
      <Paragraph className="text-gray-500">
        用麦克风录制语音，录音结束后对录好的音频文件进行识别，支持录音编辑和剪辑功能
      </Paragraph>

      {/* Recording Section */}
      <Card className="mb-6">
        <div className="text-center py-8">
          {recordingState === 'idle' && (
            <>
              <div className="mb-4">
                <Select
                  value={modelName}
                  onChange={setModelName}
                  options={MODEL_CHOICES}
                  style={{ width: 200 }}
                />
              </div>

              <Button
                type="primary"
                size="large"
                icon={<AudioOutlined />}
                onClick={startRecording}
                className="w-32 h-32 rounded-full text-2xl"
              >
                开始
              </Button>

              <Paragraph className="mt-6 text-gray-500">
                点击按钮开始录音
              </Paragraph>
            </>
          )}

          {recordingState === 'recording' && (
            <>
              <Button
                type="default"
                danger
                size="large"
                icon={<StopOutlined />}
                onClick={stopRecording}
                className="w-32 h-32 rounded-full text-2xl"
              >
                停止
              </Button>

              <Paragraph className="mt-6 text-red-500 flex items-center justify-center gap-2">
                <span className="w-2 h-2 bg-red-500 rounded-full animate-pulse" />
                正在录音...
              </Paragraph>
            </>
          )}

          {(recordingState === 'recorded' || recordingState === 'recognized' || recordingState === 'processing') && (
            <>
              <div className="mb-4">
                <Select
                  value={modelName}
                  onChange={setModelName}
                  options={MODEL_CHOICES}
                  style={{ width: 200 }}
                  disabled={isProcessing}
                />
              </div>

              <Button
                type="primary"
                size="large"
                icon={isProcessing ? <LoadingOutlined /> : <CheckCircleOutlined />}
                onClick={handleRecognize}
                disabled={isProcessing}
                className="w-40 h-12 text-lg"
              >
                {isProcessing ? '识别中...' : '开始识别'}
              </Button>

              <Paragraph className="mt-4 text-gray-500">
                {isProcessing
                  ? `${taskMessage || '正在识别，请稍候...'}${taskProgress > 0 ? `（${Math.round(taskProgress)}%）` : ''}`
                  : '录音完成，点击按钮开始识别'}
              </Paragraph>
            </>
          )}
        </div>
      </Card>

      {/* Audio Player Section */}
      {(recordingState === 'recorded' || recordingState === 'recognized') && audioBuffer && (
        <Card title="音频预览" className="mb-6">
          <div className="space-y-6">
            {/* Tabs for different waveform views */}
            <Tabs
              activeKey={activeTab}
              onChange={setActiveTab}
              items={[
                {
                  key: 'play',
                  label: (
                    <span>
                      <PlayCircleOutlined />
                      播放进度
                    </span>
                  ),
                  children: (
                    <div className="space-y-4">
                      <Waveform
                        audioBuffer={audioBuffer}
                        currentTime={currentTime}
                        duration={duration}
                        onSeek={handleSeek}
                        mode="play"
                      />
                    </div>
                  ),
                },
                {
                  key: 'select',
                  label: (
                    <span>
                      <ScissorOutlined />
                      选择片段
                    </span>
                  ),
                  children: (
                    <div className="space-y-4">
                      <Waveform
                        audioBuffer={audioBuffer}
                        currentTime={currentTime}
                        duration={duration}
                        selectionStart={selectionStart}
                        selectionEnd={selectionEnd}
                        onSelectionChange={handleSelectionChange}
                        mode="select"
                      />
                      
                      {/* 时间输入框 - 仅在有选择时显示 */}
                      {selectionStart !== null && selectionEnd !== null && (
                        <div className="border-t pt-4">
                          <div className="text-xs text-gray-500 mb-2 font-medium">选择片段时间调整</div>
                          <Row gutter={16} align="middle">
                            <Col span={8}>
                              <div className="text-xs text-gray-500 mb-1">开始时间</div>
                              <InputNumber
                                value={selectionStart}
                                onChange={handleStartTimeChange}
                                min={0}
                                max={selectionEnd}
                                step={0.1}
                                precision={1}
                                className="w-full"
                                formatter={formatToMMSS}
                                parser={parseMMSS}
                              />
                            </Col>
                            <Col span={8} className="text-center">
                              <div className="text-xs text-gray-500 mb-1">选择时长</div>
                              <div className="text-sm font-medium text-blue-600">
                                {formatTime(selectionEnd - selectionStart)}
                              </div>
                            </Col>
                            <Col span={8}>
                              <div className="text-xs text-gray-500 mb-1">结束时间</div>
                              <InputNumber
                                value={selectionEnd}
                                onChange={handleEndTimeChange}
                                min={selectionStart}
                                max={duration}
                                step={0.1}
                                precision={1}
                                className="w-full"
                                formatter={formatToMMSS}
                                parser={parseMMSS}
                              />
                            </Col>
                          </Row>
                        </div>
                      )}
                    </div>
                  ),
                },
              ]}
            />

            {/* Player Controls - Outside tabs so playback continues when switching tabs */}
            <AudioPlayer
              isPlaying={isPlaying}
              currentTime={currentTime}
              duration={duration}
              onPlayPause={handlePlayPause}
              onSeek={handleSeek}
              onForward={handleForward}
              onBackward={handleBackward}
              onTrim={handleTrim}
              onDelete={handleDelete}
              onDownload={handleDownload}
              hasSelection={selectionStart !== null && selectionEnd !== null}
            />
          </div>
        </Card>
      )}

      {/* Recognition Result */}
      <Card title="识别结果">
        {result ? (
          <>
            <TextArea value={result} rows={10} readOnly className="font-mono" />
            <Space className="mt-4">
              <Button
                onClick={() => {
                  navigator.clipboard.writeText(result)
                  message.success('已复制到剪贴板')
                }}
              >
                复制结果
              </Button>
              <Button
                onClick={() => {
                  const blob = new Blob([result], { type: 'text/plain' })
                  const url = URL.createObjectURL(blob)
                  const a = document.createElement('a')
                  a.href = url
                  a.download = 'recording-result.txt'
                  a.click()
                  URL.revokeObjectURL(url)
                }}
              >
                下载结果
              </Button>
              <Button
                onClick={() => {
                  setResult('')
                }}
              >
                清空
              </Button>
            </Space>
          </>
        ) : (
          <div className="text-center text-gray-400 py-12">
            <AudioMutedOutlined className="text-4xl mb-4" />
            <p>识别结果将在此显示</p>
          </div>
        )}
      </Card>
    </div>
  )
}
