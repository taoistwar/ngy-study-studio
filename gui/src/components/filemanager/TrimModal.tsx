import { useEffect, useRef, useState } from "react";
import { Col, Divider, InputNumber, Modal, Row, Spin, Typography, message } from "antd";
import { fileApi } from "@/services/api";
import type { FileRecord } from "@/types";
import Waveform from "@/components/Waveform";
import { formatTime } from "@/utils/audio";

const { Text } = Typography;

const formatDuration = (seconds: number | null) => {
  if (!seconds) return "-";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
};

const formatToMMSS = (value: number | undefined): string => {
  if (value === undefined) return "00:00";
  const mins = Math.floor(value / 60);
  const secs = Math.floor(value % 60);
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
};

const parseMMSS = (displayValue: string | undefined): number => {
  if (!displayValue) return 0;
  const parts = displayValue.split(":");
  if (parts.length === 2) {
    const mins = parseInt(parts[0], 10);
    const secs = parseInt(parts[1], 10);
    if (!isNaN(mins) && !isNaN(secs)) {
      return mins * 60 + secs;
    }
  }
  const num = parseFloat(displayValue);
  return isNaN(num) ? 0 : num;
};

interface TrimModalProps {
  open: boolean;
  file: FileRecord | null;
  onClose: () => void;
  /** 剪切成功后由页面刷新列表 */
  onDone: () => void;
  /** 视频文件只能靠预览器定位，不显示波形 */
  isVideo?: boolean;
}

/** 剪切音频/视频：拖波形或直接填起止时间，生成新的原始文件。 */
export function TrimModal({ open, file, onClose, onDone, isVideo = false }: TrimModalProps) {
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [startTime, setStartTime] = useState(0);
  const [endTime, setEndTime] = useState(0);
  const [trimming, setTrimming] = useState(false);

  // 弹窗打开时按当前文件重置选区和波形；视频不解码波形
  useEffect(() => {
    if (!open || !file) return;
    setStartTime(0);
    setEndTime(file.duration || 0);
    setAudioBuffer(null);
    if (isVideo) return;

    let cancelled = false;
    const context = new AudioContext();
    audioContextRef.current = context;
    (async () => {
      try {
        const response = await fetch(fileApi.getStreamUrl(file.id));
        const arrayBuffer = await response.arrayBuffer();
        const buffer = await context.decodeAudioData(arrayBuffer);
        if (!cancelled) setAudioBuffer(buffer);
      } catch (err) {
        console.error("Failed to load audio for waveform:", err);
      }
    })();

    return () => {
      cancelled = true;
      void context.close();
      audioContextRef.current = null;
    };
  }, [open, file, isVideo]);

  const handleClose = () => {
    const el = mediaRef.current;
    if (el) {
      el.pause();
      el.currentTime = 0;
    }
    onClose();
  };

  const handleSelectionChange = (start: number, end: number) => {
    setStartTime(start);
    setEndTime(end);
  };

  const handleStartTimeChange = (value: number | null) => {
    if (value === null) return;
    setStartTime(Math.max(0, Math.min(value, endTime - 0.1)));
  };

  const handleEndTimeChange = (value: number | null) => {
    if (value === null) return;
    setEndTime(Math.min(file?.duration || 0, Math.max(value, startTime + 0.1)));
  };

  const handleTrim = async () => {
    if (!file) return;
    if (startTime >= endTime) {
      message.error("开始时间必须小于结束时间");
      return;
    }

    setTrimming(true);
    try {
      const result = await fileApi.trim(file.id, startTime, endTime);
      message.success(result.message || "剪切成功");
      onClose();
      onDone();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "剪切失败");
    } finally {
      setTrimming(false);
    }
  };

  return (
    <Modal
      title={isVideo ? "剪切视频" : "剪切音频"}
      open={open}
      onOk={handleTrim}
      onCancel={handleClose}
      confirmLoading={trimming}
      okText="确定剪切"
      cancelText="取消"
      width={800}
    >
      {file && (
        <div className="space-y-4">
          <div className="text-gray-600">
            <Text strong>文件: </Text>
            <Text>{file.original_filename}</Text>
            <Text className="ml-4" type="secondary">
              总时长: {formatDuration(file.duration)}
            </Text>
          </div>

          <Divider>{isVideo ? "视频预览" : "音频预览"}</Divider>
          {isVideo ? (
            <video
              ref={(el) => {
                mediaRef.current = el;
              }}
              controls
              src={fileApi.getStreamUrl(file.id)}
              className="w-full max-h-96"
            />
          ) : (
            <audio
              ref={(el) => {
                mediaRef.current = el;
              }}
              controls
              src={fileApi.getStreamUrl(file.id)}
              className="w-full"
            />
          )}

          <Divider>选择片段</Divider>
          <div className="space-y-4">
            {isVideo ? (
              <div className="h-20 flex items-center justify-center border border-gray-300 rounded bg-gray-50">
                <Text type="secondary">视频文件请使用上方预览器选择时间点</Text>
              </div>
            ) : audioBuffer ? (
              <Waveform
                audioBuffer={audioBuffer}
                currentTime={0}
                duration={file.duration || 0}
                selectionStart={startTime}
                selectionEnd={endTime}
                onSelectionChange={handleSelectionChange}
                mode="select"
              />
            ) : (
              <div className="h-40 flex items-center justify-center border border-gray-300 rounded">
                <Spin tip="加载波形中..." />
              </div>
            )}

            <div className="border-t pt-4">
              <div className="text-xs text-gray-500 mb-2 font-medium">选择片段时间调整</div>
              <Row gutter={16} align="middle">
                <Col span={8}>
                  <div className="text-xs text-gray-500 mb-1">开始时间</div>
                  <InputNumber
                    value={startTime}
                    onChange={handleStartTimeChange}
                    min={0}
                    max={endTime}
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
                    {formatTime(endTime - startTime)}
                  </div>
                </Col>
                <Col span={8}>
                  <div className="text-xs text-gray-500 mb-1">结束时间</div>
                  <InputNumber
                    value={endTime}
                    onChange={handleEndTimeChange}
                    min={startTime}
                    max={file.duration || 0}
                    step={0.1}
                    precision={1}
                    className="w-full"
                    formatter={formatToMMSS}
                    parser={parseMMSS}
                  />
                </Col>
              </Row>
            </div>
          </div>

          <div className="p-3 bg-blue-50 rounded">
            <Text type="secondary">剪切将生成新的原始文件，原文件保持不变</Text>
          </div>
        </div>
      )}
    </Modal>
  );
}
