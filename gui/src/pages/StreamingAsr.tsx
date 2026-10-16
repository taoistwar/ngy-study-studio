import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Card, Space, Spin, Tag, Typography } from 'antd'
import { AudioOutlined, DownloadOutlined, StopOutlined } from '@ant-design/icons'
import {
  streamingAsrApi,
  type StreamingAsrConnection,
  type StreamingAsrFinal,
} from '@/services/api'

const { Title, Paragraph, Text } = Typography

const SAMPLE_RATE = 16000
/** 每累积约 250ms 音频发送一次（4000 samples @16k） */
const SEND_CHUNK_SAMPLES = 4000
/** 采集缓冲（约 256ms @16k） */
const CAPTURE_BUFFER_SIZE = 4096

type Phase = 'idle' | 'preparing' | 'loading' | 'listening' | 'stopping' | 'done'

/** 将任意采样率的 float32 PCM 线性插值重采样到 16k */
function resampleTo16k(input: Float32Array, srcRate: number): Float32Array {
  const ratio = srcRate / SAMPLE_RATE
  const outLen = Math.max(1, Math.floor(input.length / ratio))
  const out = new Float32Array(outLen)
  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio
    const idx = Math.floor(pos)
    const frac = pos - idx
    const s0 = input[idx] ?? 0
    const s1 = input[Math.min(idx + 1, input.length - 1)] ?? s0
    out[i] = s0 + (s1 - s0) * frac
  }
  return out
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i))
  }
}

/** 将 float32 PCM 编码为 16-bit 单声道 WAV Blob */
function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const bytesPerSample = 2
  const dataSize = samples.length * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * bytesPerSample, true)
  view.setUint16(32, bytesPerSample, true)
  view.setUint16(34, 16, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataSize, true)
  let offset = 44
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
    offset += bytesPerSample
  }
  return new Blob([buffer], { type: 'audio/wav' })
}

function concatChunks(chunks: Float32Array[]): Float32Array {
  let total = 0
  for (const chunk of chunks) total += chunk.length
  const merged = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  return merged
}

function formatTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  )
}

export default function StreamingAsr() {
  const [phase, setPhase] = useState<Phase>('idle')
  const [text, setText] = useState('')
  const [language, setLanguage] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [error, setError] = useState('')
  const [final, setFinal] = useState<StreamingAsrFinal | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [audioUrl, setAudioUrl] = useState('')
  const [audioFileName, setAudioFileName] = useState('')

  const phaseRef = useRef<Phase>('idle')
  const connRef = useRef<StreamingAsrConnection | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const gainRef = useRef<GainNode | null>(null)
  const timerRef = useRef<number | null>(null)
  const pendingRef = useRef<Float32Array[]>([])
  const pendingLenRef = useRef(0)
  /** 本次会话已发送的全部 PCM（与后端保存的音频内容一致），用于本地回放与下载 */
  const recordedRef = useRef<Float32Array[]>([])
  const audioUrlRef = useRef('')

  const setPhaseSafe = useCallback((next: Phase) => {
    phaseRef.current = next
    setPhase(next)
  }, [])

  const clearAudio = useCallback(() => {
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current)
      audioUrlRef.current = ''
    }
    setAudioUrl('')
    setAudioFileName('')
  }, [])

  const stopCapture = useCallback(() => {
    if (processorRef.current) {
      processorRef.current.onaudioprocess = null
      processorRef.current.disconnect()
      processorRef.current = null
    }
    if (gainRef.current) {
      gainRef.current.disconnect()
      gainRef.current = null
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => undefined)
      audioCtxRef.current = null
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop())
      mediaStreamRef.current = null
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    pendingRef.current = []
    pendingLenRef.current = 0
  }, [])

  const flushPending = useCallback(() => {
    if (pendingLenRef.current === 0) return
    const merged = new Float32Array(pendingLenRef.current)
    let offset = 0
    for (const chunk of pendingRef.current) {
      merged.set(chunk, offset)
      offset += chunk.length
    }
    pendingRef.current = []
    pendingLenRef.current = 0
    connRef.current?.sendAudio(merged)
    recordedRef.current.push(merged)
  }, [])

  const beginCapture = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      })
      mediaStreamRef.current = stream

      const ctx = new AudioContext({ sampleRate: SAMPLE_RATE })
      audioCtxRef.current = ctx
      if (ctx.state === 'suspended') {
        await ctx.resume()
      }

      const source = ctx.createMediaStreamSource(stream)
      const processor = ctx.createScriptProcessor(CAPTURE_BUFFER_SIZE, 1, 1)
      processorRef.current = processor
      const gain = ctx.createGain()
      gain.gain.value = 0
      gainRef.current = gain

      processor.onaudioprocess = (e) => {
        if (!connRef.current) return
        const input = e.inputBuffer.getChannelData(0)
        const chunk =
          ctx.sampleRate === SAMPLE_RATE ? input.slice() : resampleTo16k(input, ctx.sampleRate)
        pendingRef.current.push(chunk)
        pendingLenRef.current += chunk.length
        if (pendingLenRef.current >= SEND_CHUNK_SAMPLES) {
          flushPending()
        }
      }

      source.connect(processor)
      processor.connect(gain)
      gain.connect(ctx.destination)

      timerRef.current = window.setInterval(() => setElapsed((v) => v + 1), 1000)
      setPhaseSafe('listening')
    } catch (err) {
      setError(`无法访问麦克风：${err instanceof Error ? err.message : String(err)}`)
      connRef.current?.close()
      connRef.current = null
      stopCapture()
      setPhaseSafe('idle')
    }
  }, [flushPending, setPhaseSafe, stopCapture])

  const start = useCallback(() => {
    setError('')
    setFinal(null)
    setText('')
    setLanguage('')
    setStatusMessage('')
    setElapsed(0)
    clearAudio()
    recordedRef.current = []
    setPhaseSafe('preparing')

    const conn = streamingAsrApi.createConnection({
      onLoading: (message) => {
        setStatusMessage(message)
        setPhaseSafe('loading')
      },
      onReady: () => {
        void beginCapture()
      },
      onPartial: (nextText, nextLanguage) => {
        setText(nextText)
        if (nextLanguage) setLanguage(nextLanguage)
      },
      onFinal: (result) => {
        setFinal(result)
        setText(result.text)
        if (result.language) setLanguage(result.language)
        stopCapture()
        connRef.current?.close()
        connRef.current = null
        setPhaseSafe('done')
      },
      onError: (message) => {
        setError(message)
        if (phaseRef.current !== 'listening') {
          stopCapture()
          setPhaseSafe('idle')
        }
      },
      onClose: () => {
        if (
          phaseRef.current === 'preparing' ||
          phaseRef.current === 'loading' ||
          phaseRef.current === 'listening'
        ) {
          setError('连接已断开（若刚使用过 TTS 或离线识别，流式引擎需要重新加载）')
          stopCapture()
          setPhaseSafe('idle')
        }
      },
    })
    connRef.current = conn
    conn.start({ chunkSizeSec: 2.0 })
  }, [beginCapture, clearAudio, setPhaseSafe, stopCapture])

  const stop = useCallback(() => {
    setPhaseSafe('stopping')
    flushPending()
    connRef.current?.stop()
    stopCapture()

    // 本地生成录音 WAV（内容与后端保存的音频一致：全部已发送的 16k PCM）
    if (recordedRef.current.length > 0) {
      const blob = encodeWav(concatChunks(recordedRef.current), SAMPLE_RATE)
      clearAudio()
      const url = URL.createObjectURL(blob)
      audioUrlRef.current = url
      setAudioUrl(url)
      setAudioFileName(`streaming-recording-${formatTimestamp(new Date())}.wav`)
    }
  }, [clearAudio, flushPending, setPhaseSafe, stopCapture])

  const downloadTranscript = useCallback(() => {
    if (!text) return
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `streaming-transcript-${formatTimestamp(new Date())}.txt`
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    URL.revokeObjectURL(url)
  }, [text])

  useEffect(
    () => () => {
      connRef.current?.close()
      connRef.current = null
      stopCapture()
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current)
        audioUrlRef.current = ''
      }
    },
    [stopCapture]
  )

  const busy = phase === 'preparing' || phase === 'loading' || phase === 'stopping'

  return (
    <div className="max-w-4xl mx-auto">
      <Title level={3}>流式识别</Title>
      <Paragraph className="text-gray-500">
        麦克风流式识别：说话时文字实时出现，停止后结果自动保存到识别记录
      </Paragraph>

      <Card className="mb-6">
        <div className="text-center py-8">
          {phase === 'idle' && (
            <>
              <Button
                type="primary"
                size="large"
                icon={<AudioOutlined />}
                onClick={start}
                className="w-32 h-32 rounded-full text-2xl"
              >
                开始
              </Button>
              <Paragraph className="mt-6 text-gray-500">
                点击按钮开始流式识别（首次使用需允许麦克风权限）
              </Paragraph>
            </>
          )}

          {busy && (
            <>
              <Spin size="large" />
              <Paragraph className="mt-6 text-gray-500">
                {phase === 'preparing' && '正在连接流式识别服务...'}
                {phase === 'loading' && (statusMessage || '正在加载流式识别引擎...')}
                {phase === 'stopping' && '正在识别收尾并保存结果...'}
              </Paragraph>
            </>
          )}

          {phase === 'listening' && (
            <>
              <Button
                danger
                size="large"
                icon={<StopOutlined />}
                onClick={stop}
                className="w-32 h-32 rounded-full text-2xl"
              >
                停止
              </Button>
              <Paragraph className="mt-6 text-red-500 flex items-center justify-center gap-2">
                <span className="w-2 h-2 bg-red-500 rounded-full animate-pulse" />
                正在识别，已录制 {elapsed} 秒
              </Paragraph>
            </>
          )}

          {phase === 'done' && (
            <>
              <Button
                type="primary"
                size="large"
                icon={<AudioOutlined />}
                onClick={start}
                className="w-32 h-32 rounded-full text-2xl"
              >
                再次识别
              </Button>
              <Paragraph className="mt-6 text-gray-500">
                {final?.duration != null && `本次共 ${final.duration.toFixed(1)} 秒；`}
                {final?.history_id ? '结果已保存到识别记录' : '本次结果未保存（内容为空）'}
              </Paragraph>
            </>
          )}
        </div>
      </Card>

      {error && <Alert type="error" showIcon message={error} className="mb-6" />}

      {audioUrl && (
        <Card
          title="录音回放"
          className="mb-6"
          extra={
            <Button
              size="small"
              icon={<DownloadOutlined />}
              href={audioUrl}
              download={audioFileName}
            >
              下载 WAV
            </Button>
          }
        >
          <audio controls src={audioUrl} style={{ width: '100%' }}>
            <track kind="captions" />
          </audio>
        </Card>
      )}

      <Card
        title="识别文本"
        extra={
          <Space>
            {language && <Tag color="green">{language}</Tag>}
            {text && (
              <Button size="small" icon={<DownloadOutlined />} onClick={downloadTranscript}>
                下载 TXT
              </Button>
            )}
          </Space>
        }
      >
        <Paragraph
          style={{ minHeight: 120, whiteSpace: 'pre-wrap', fontSize: 16, marginBottom: 0 }}
        >
          {text || <Text type="secondary">识别文本会在这里随说话逐段出现...</Text>}
        </Paragraph>
      </Card>
    </div>
  )
}
