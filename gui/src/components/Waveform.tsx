import React, { useRef, useEffect, useState } from 'react'
import { drawWaveform, drawProgress, formatTime, cssVar } from '@/utils/audio'
import { useThemeStore } from '@/stores'

interface WaveformProps {
  audioBuffer: AudioBuffer | null
  currentTime: number
  duration: number
  selectionStart?: number | null
  selectionEnd?: number | null
  onSeek?: (time: number) => void
  onSelectionChange?: (start: number, end: number) => void
  mode: 'select' | 'play' // select: 选择片段模式, play: 播放进度模式
}

export default function Waveform({
  audioBuffer,
  currentTime,
  duration,
  selectionStart = null,
  selectionEnd = null,
  onSeek = () => {},
  onSelectionChange = () => {},
  mode,
}: WaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  // 皮肤变化时重绘画布，保证波形配色跟随主题
  const themeMode = useThemeStore((state) => state.mode)
  const [isDragging, setIsDragging] = useState(false)
  const [dragMode, setDragMode] = useState<'seek' | 'select' | 'adjust-start' | 'adjust-end'>('seek')
  const [dragStartTime, setDragStartTime] = useState<number | null>(null)

  const HANDLE_WIDTH = 12 // 手柄宽度（像素）
  const HANDLE_HIT_AREA = 20 // 手柄点击区域（像素）

  useEffect(() => {
    if (!canvasRef.current || !audioBuffer) return

    const canvas = canvasRef.current
    const container = containerRef.current
    if (!container) return

    // Set canvas size
    canvas.width = container.clientWidth
    canvas.height = 150

    // Draw waveform
    drawWaveform(canvas, audioBuffer, 0, duration, selectionStart || undefined, selectionEnd || undefined)

    // Draw progress
    drawProgress(canvas, currentTime, duration)
  }, [audioBuffer, currentTime, duration, selectionStart, selectionEnd, themeMode])

  // 检测是否点击在手柄上
  const getHandleAtPosition = (x: number): 'start' | 'end' | null => {
    // 仅在选择模式下检测手柄
    if (mode !== 'select' || selectionStart === null || selectionEnd === null) return null
    
    const canvas = canvasRef.current
    if (!canvas) return null

    const startX = (selectionStart / duration) * canvas.width
    const endX = (selectionEnd / duration) * canvas.width

    // 检查是否在左侧手柄区域
    if (Math.abs(x - startX) <= HANDLE_HIT_AREA) {
      return 'start'
    }
    // 检查是否在右侧手柄区域
    if (Math.abs(x - endX) <= HANDLE_HIT_AREA) {
      return 'end'
    }
    
    return null
  }

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canvasRef.current) return

    const canvas = canvasRef.current
    const rect = canvas.getBoundingClientRect()
    const x = e.clientX - rect.left
    const time = (x / canvas.width) * duration

    // 播放模式：直接跳转
    if (mode === 'play') {
      setDragMode('seek')
      onSeek(time)
      setIsDragging(true)
      return
    }

    // 选择模式：检测手柄点击
    const handle = getHandleAtPosition(x)
    if (handle === 'start') {
      setDragMode('adjust-start')
      setIsDragging(true)
      return
    } else if (handle === 'end') {
      setDragMode('adjust-end')
      setIsDragging(true)
      return
    }

    // 如果已有选择区域，点击选择区域内部进行拖拽调整
    if (selectionStart !== null && selectionEnd !== null) {
      const startX = (selectionStart / duration) * canvas.width
      const endX = (selectionEnd / duration) * canvas.width
      
      if (x >= startX && x <= endX) {
        // 点击在选择区域内，开始新的选择
        setDragMode('select')
        setDragStartTime(time)
        onSelectionChange(time, time)
        setIsDragging(true)
        return
      }
    }

    // 默认行为：开始新的选择
    setDragMode('select')
    setDragStartTime(time)
    onSelectionChange(time, time)
    setIsDragging(true)
  }

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canvasRef.current) return

    const canvas = canvasRef.current
    const rect = canvas.getBoundingClientRect()
    const x = Math.max(0, Math.min(e.clientX - rect.left, canvas.width))
    const time = (x / canvas.width) * duration

    // 更新鼠标样式
    if (!isDragging) {
      if (mode === 'play') {
        // 播放模式：显示指针
        canvas.style.cursor = 'pointer'
      } else {
        // 选择模式：检测手柄和选择区域
        const handle = getHandleAtPosition(x)
        if (handle) {
          canvas.style.cursor = 'ew-resize'
        } else if (selectionStart !== null && selectionEnd !== null) {
          const startX = (selectionStart / duration) * canvas.width
          const endX = (selectionEnd / duration) * canvas.width
          if (x >= startX && x <= endX) {
            canvas.style.cursor = 'crosshair'
          } else {
            canvas.style.cursor = 'pointer'
          }
        } else {
          canvas.style.cursor = 'pointer'
        }
      }
    }

    if (!isDragging) return

    // 根据拖拽模式执行不同操作
    if (dragMode === 'seek') {
      onSeek(time)
    } else if (dragMode === 'select' && dragStartTime !== null) {
      const start = Math.min(dragStartTime, time)
      const end = Math.max(dragStartTime, time)
      onSelectionChange(start, end)
    } else if (dragMode === 'adjust-start' && selectionEnd !== null) {
      // 调整开始时间，确保不超过结束时间
      const newStart = Math.min(time, selectionEnd - 0.1)
      onSelectionChange(Math.max(0, newStart), selectionEnd)
    } else if (dragMode === 'adjust-end' && selectionStart !== null) {
      // 调整结束时间，确保不小于开始时间
      const newEnd = Math.max(time, selectionStart + 0.1)
      onSelectionChange(selectionStart, Math.min(duration, newEnd))
    }
  }

  const handleMouseUp = () => {
    setIsDragging(false)
    setDragStartTime(null)
  }

  // 绘制手柄（仅在选择模式且有选择区域时）
  useEffect(() => {
    if (mode !== 'select' || !canvasRef.current || selectionStart === null || selectionEnd === null) return

    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const startX = (selectionStart / duration) * canvas.width
    const endX = (selectionEnd / duration) * canvas.width

    // 绘制左侧手柄
    ctx.fillStyle = cssVar('--wave-line', '#1890ff')
    ctx.beginPath()
    ctx.moveTo(startX - HANDLE_WIDTH/2, 0)
    ctx.lineTo(startX + HANDLE_WIDTH/2, 0)
    ctx.lineTo(startX + HANDLE_WIDTH/2, 20)
    ctx.lineTo(startX, 30)
    ctx.lineTo(startX - HANDLE_WIDTH/2, 20)
    ctx.closePath()
    ctx.fill()

    // 绘制右侧手柄
    ctx.beginPath()
    ctx.moveTo(endX - HANDLE_WIDTH/2, 0)
    ctx.lineTo(endX + HANDLE_WIDTH/2, 0)
    ctx.lineTo(endX + HANDLE_WIDTH/2, 20)
    ctx.lineTo(endX, 30)
    ctx.lineTo(endX - HANDLE_WIDTH/2, 20)
    ctx.closePath()
    ctx.fill()
  }, [mode, selectionStart, selectionEnd, duration, themeMode])

  return (
    <div ref={containerRef} className="w-full">
      <canvas
        ref={canvasRef}
        className="w-full border border-gray-300 rounded"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
      />
      <div className="flex justify-between text-xs text-gray-500 mt-1">
        <span>{formatTime(currentTime)}</span>
        <span>{formatTime(duration)}</span>
      </div>
      <p className="text-xs text-gray-400 mt-2">
        {mode === 'select' 
          ? '提示: 拖拽选择片段 | 拖拽手柄调整边界'
          : '提示: 点击跳转播放位置'
        }
      </p>
    </div>
  )
}
