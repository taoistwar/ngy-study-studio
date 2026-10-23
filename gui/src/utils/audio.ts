/**
 * Audio utility functions for waveform visualization and audio processing
 */

/**
 * 读取主题色变量：canvas 不参与 CSS 继承，只能手动取值。
 */
export const cssVar = (name: string, fallback: string) => {
  if (typeof window === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

/**
 * Draw waveform on canvas
 */
export const drawWaveform = (
  canvas: HTMLCanvasElement,
  audioBuffer: AudioBuffer,
  startTime: number = 0,
  endTime: number = audioBuffer.duration,
  selectionStart?: number,
  selectionEnd?: number
) => {
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const width = canvas.width
  const height = canvas.height
  const data = audioBuffer.getChannelData(0)
  const step = Math.ceil(data.length / width)
  const amp = height / 2

  // Clear canvas
  ctx.fillStyle = cssVar('--wave-bg', '#f5f5f5')
  ctx.fillRect(0, 0, width, height)

  // Calculate visible range
  const startSample = Math.floor(startTime * audioBuffer.sampleRate)
  const endSample = Math.floor(endTime * audioBuffer.sampleRate)
  const visibleSamples = endSample - startSample
  const samplesPerPixel = visibleSamples / width

  // Draw selection region if exists
  if (selectionStart !== undefined && selectionEnd !== undefined) {
    const startX = ((selectionStart - startTime) / (endTime - startTime)) * width
    const endX = ((selectionEnd - startTime) / (endTime - startTime)) * width
    ctx.fillStyle = cssVar('--wave-selection', 'rgba(24, 144, 255, 0.2)')
    ctx.fillRect(startX, 0, endX - startX, height)
  }

  // Draw waveform
  ctx.strokeStyle = cssVar('--wave-line', '#1890ff')
  ctx.lineWidth = 1
  ctx.beginPath()

  for (let i = 0; i < width; i++) {
    const sampleIndex = startSample + Math.floor(i * samplesPerPixel)
    let min = 1.0
    let max = -1.0

    for (let j = 0; j < samplesPerPixel; j++) {
      const idx = sampleIndex + j
      if (idx < data.length) {
        const datum = data[idx]
        if (datum < min) min = datum
        if (datum > max) max = datum
      }
    }

    const y1 = (1 + min) * amp
    const y2 = (1 + max) * amp

    if (i === 0) {
      ctx.moveTo(i, y1)
    }

    ctx.lineTo(i, y1)
    ctx.lineTo(i, y2)
  }

  ctx.stroke()

  // Draw center line
  ctx.strokeStyle = cssVar('--wave-axis', '#d9d9d9')
  ctx.beginPath()
  ctx.moveTo(0, amp)
  ctx.lineTo(width, amp)
  ctx.stroke()
}

/**
 * Draw progress indicator
 */
export const drawProgress = (
  canvas: HTMLCanvasElement,
  currentTime: number,
  duration: number
) => {
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const width = canvas.width
  const height = canvas.height
  const progress = (currentTime / duration) * width

  // Draw progress line
  ctx.strokeStyle = cssVar('--wave-progress', '#ff4d4f')
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(progress, 0)
  ctx.lineTo(progress, height)
  ctx.stroke()
}

/**
 * Trim audio buffer
 */
export const trimAudioBuffer = (
  audioBuffer: AudioBuffer,
  startTime: number,
  endTime: number
): AudioBuffer => {
  const audioContext = new AudioContext()
  const startSample = Math.floor(startTime * audioBuffer.sampleRate)
  const endSample = Math.floor(endTime * audioBuffer.sampleRate)
  const trimmedLength = endSample - startSample

  const trimmedBuffer = audioContext.createBuffer(
    audioBuffer.numberOfChannels,
    trimmedLength,
    audioBuffer.sampleRate
  )

  for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
    const channelData = audioBuffer.getChannelData(channel)
    const trimmedData = trimmedBuffer.getChannelData(channel)
    for (let i = 0; i < trimmedLength; i++) {
      trimmedData[i] = channelData[startSample + i]
    }
  }

  return trimmedBuffer
}

/**
 * Convert AudioBuffer to Blob
 */
export const audioBufferToBlob = async (
  audioBuffer: AudioBuffer,
  mimeType: string = 'audio/webm'
): Promise<Blob> => {
  const audioContext = new AudioContext()
  const offlineContext = new OfflineAudioContext(
    audioBuffer.numberOfChannels,
    audioBuffer.length,
    audioBuffer.sampleRate
  )

  const source = offlineContext.createBufferSource()
  source.buffer = audioBuffer
  source.connect(offlineContext.destination)
  source.start(0)

  const renderedBuffer = await offlineContext.startRendering()

  // Convert to WAV
  const wavBlob = audioBufferToWav(renderedBuffer)
  return wavBlob
}

/**
 * Convert AudioBuffer to WAV Blob
 */
const audioBufferToWav = (buffer: AudioBuffer): Blob => {
  const numChannels = buffer.numberOfChannels
  const sampleRate = buffer.sampleRate
  const format = 1 // PCM
  const bitDepth = 16

  const bytesPerSample = bitDepth / 8
  const blockAlign = numChannels * bytesPerSample

  const dataLength = buffer.length * blockAlign
  const bufferLength = 44 + dataLength

  const arrayBuffer = new ArrayBuffer(bufferLength)
  const view = new DataView(arrayBuffer)

  // Write WAV header
  writeString(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataLength, true)
  writeString(view, 8, 'WAVE')
  writeString(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, format, true)
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bitDepth, true)
  writeString(view, 36, 'data')
  view.setUint32(40, dataLength, true)

  // Write audio data
  const channels = []
  for (let i = 0; i < numChannels; i++) {
    channels.push(buffer.getChannelData(i))
  }

  let offset = 44
  for (let i = 0; i < buffer.length; i++) {
    for (let channel = 0; channel < numChannels; channel++) {
      const sample = Math.max(-1, Math.min(1, channels[channel][i]))
      const int16 = sample < 0 ? sample * 0x8000 : sample * 0x7FFF
      view.setInt16(offset, int16, true)
      offset += 2
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' })
}

const writeString = (view: DataView, offset: number, string: string) => {
  for (let i = 0; i < string.length; i++) {
    view.setUint8(offset + i, string.charCodeAt(i))
  }
}

/**
 * Format time to mm:ss
 */
export const formatTime = (seconds: number): string => {
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`
}
