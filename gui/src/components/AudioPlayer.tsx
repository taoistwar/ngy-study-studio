import React from 'react'
import { Button, Slider, Space, Tooltip } from 'antd'
import {
  PlayCircleOutlined,
  PauseCircleOutlined,
  BackwardOutlined,
  ForwardOutlined,
  ScissorOutlined,
  DeleteOutlined,
  DownloadOutlined,
} from '@ant-design/icons'
import { formatTime } from '@/utils/audio'

interface AudioPlayerProps {
  isPlaying: boolean
  currentTime: number
  duration: number
  onPlayPause: () => void
  onSeek: (time: number) => void
  onForward: () => void
  onBackward: () => void
  onTrim: () => void
  onDelete: () => void
  onDownload: () => void
  hasSelection: boolean
}

export default function AudioPlayer({
  isPlaying,
  currentTime,
  duration,
  onPlayPause,
  onSeek,
  onForward,
  onBackward,
  onTrim,
  onDelete,
  onDownload,
  hasSelection,
}: AudioPlayerProps) {
  return (
    <div className="space-y-4">
      {/* Progress slider */}
      <div className="flex items-center gap-3">
        <span className="text-sm text-gray-600 w-16">{formatTime(currentTime)}</span>
        <Slider
          value={currentTime}
          max={duration}
          onChange={onSeek}
          className="flex-1"
          tooltip={{ formatter: (value) => formatTime(value || 0) }}
        />
        <span className="text-sm text-gray-600 w-16 text-right">{formatTime(duration)}</span>
      </div>

      {/* Control buttons */}
      <div className="flex justify-center gap-2">
        <Space>
          <Tooltip title="后退5秒">
            <Button
              icon={<BackwardOutlined />}
              onClick={onBackward}
              disabled={duration === 0}
            />
          </Tooltip>

          <Tooltip title={isPlaying ? '暂停' : '播放'}>
            <Button
              type="primary"
              size="large"
              icon={isPlaying ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
              onClick={onPlayPause}
              disabled={duration === 0}
            />
          </Tooltip>

          <Tooltip title="前进5秒">
            <Button
              icon={<ForwardOutlined />}
              onClick={onForward}
              disabled={duration === 0}
            />
          </Tooltip>
        </Space>
      </div>

      {/* Action buttons */}
      <div className="flex justify-center gap-2">
        <Space>
          <Tooltip title="剪辑选中片段">
            <Button
              icon={<ScissorOutlined />}
              onClick={onTrim}
              disabled={!hasSelection}
            >
              剪辑
            </Button>
          </Tooltip>

          <Tooltip title="下载录音">
            <Button
              icon={<DownloadOutlined />}
              onClick={onDownload}
              disabled={duration === 0}
            >
              下载
            </Button>
          </Tooltip>

          <Tooltip title="删除录音">
            <Button
              danger
              icon={<DeleteOutlined />}
              onClick={onDelete}
              disabled={duration === 0}
            >
              删除
            </Button>
          </Tooltip>
        </Space>
      </div>
    </div>
  )
}
