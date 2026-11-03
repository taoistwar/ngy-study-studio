import { useEffect, useState } from "react";
import { Alert, Button, Input, Modal, Radio, Spin, Table, Typography } from "antd";
import { EditOutlined, FileOutlined, FolderOutlined } from "@ant-design/icons";
import { fileApi, historyApi, ttsApi, type TTSVoice } from "@/services/api";
import type { ASRHistory, FileRecord } from "@/types";
import RefAudioPickerModal, { type RefSourceType } from "./RefAudioPickerModal";
import { formatDateTime, formatDuration, formatSize } from "./format";

const { Text } = Typography;
const { TextArea } = Input;

export type VoiceEditorMode = "create" | "edit";

interface VoiceEditorModalProps {
  open: boolean;
  mode: VoiceEditorMode;
  /** cloned：参考音频 + 参考文本；designed：语音描述 */
  voiceType: "cloned" | "designed";
  /** 编辑时传入被编辑的音色 */
  voice?: TTSVoice | null;
  onCancel: () => void;
  /** 保存成功回调：调用方负责关闭弹窗并刷新列表 */
  onSaved: () => void;
}

/** 新增/编辑音色的弹窗，克隆与设计两种音色共用。 */
export default function VoiceEditorModal({
  open,
  mode,
  voiceType,
  voice,
  onCancel,
  onSaved,
}: VoiceEditorModalProps) {
  const isEdit = mode === "edit" && !!voice;
  const isClone = voiceType === "cloned";

  const [name, setName] = useState("");
  const [instruct, setInstruct] = useState("");
  const [refFile, setRefFile] = useState<FileRecord | null>(null);
  const [refText, setRefText] = useState("");
  const [sourceType, setSourceType] = useState<RefSourceType>("original");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [history, setHistory] = useState<ASRHistory[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setError("");
    setName(voice?.name ?? "");
    setInstruct(voice?.instruct ?? "");
    setRefText(voice?.ref_text ?? "");
    setRefFile(null);
    setSourceType("original");
    setPickerOpen(false);
  }, [open, voice]);

  // 编辑克隆音色时，把已保存的参考音频还原成文件信息展示
  useEffect(() => {
    if (!open || !voice?.ref_audio_file_id) return;
    let cancelled = false;
    fileApi
      .get(voice.ref_audio_file_id)
      .then((record) => {
        if (!cancelled) setRefFile(record);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, voice]);

  useEffect(() => {
    if (!open || !refFile) {
      setHistory([]);
      return;
    }
    let cancelled = false;
    setHistoryLoading(true);
    historyApi
      .getByFile(refFile.id)
      .then((list) => {
        if (!cancelled) setHistory(list);
      })
      .catch(() => {
        if (!cancelled) setHistory([]);
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, refFile]);

  const handleSave = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("请输入音色名称");
      return;
    }
    // 编辑时允许不改参考音频（后端保留原值）
    if (voiceType === "cloned" && !refFile && !isEdit) {
      setError("请选择参考音频文件");
      return;
    }
    if (voiceType === "designed" && !instruct.trim()) {
      setError("请填写语音描述");
      return;
    }

    setError("");
    setSaving(true);
    try {
      if (isEdit && voice) {
        await ttsApi.updateVoice(
          voice.id,
          voiceType === "cloned"
            ? { name: trimmedName, ref_audio_file_id: refFile?.id, ref_text: refText.trim() }
            : { name: trimmedName, instruct: instruct.trim() }
        );
      } else if (voiceType === "cloned" && refFile) {
        await ttsApi.cloneVoice({
          name: trimmedName,
          ref_audio_file_id: refFile.id,
          ref_text: refText.trim() || undefined,
        });
      } else {
        await ttsApi.designVoice({ name: trimmedName, instruct: instruct.trim() });
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : isEdit ? "保存失败" : "添加音色失败");
    } finally {
      setSaving(false);
    }
  };

  const title = `${isEdit ? "编辑" : "添加"}${isClone ? "克隆" : "设计"}音色`;
  const canSubmit = isClone ? !!name.trim() && (isEdit || !!refFile) : !!name.trim() && !!instruct.trim();

  return (
    <>
      <Modal
        title={title}
        open={open}
        onCancel={onCancel}
        onOk={handleSave}
        okText={isEdit ? "保存" : "添加"}
        cancelText="取消"
        width={isClone ? 720 : 560}
        confirmLoading={saving}
        okButtonProps={{ disabled: !canSubmit }}
        destroyOnHidden
      >
        <div className="space-y-4 py-2">
          {error && <Alert message={error} type="error" showIcon />}

          <div>
            <label className="block mb-1 font-medium text-sm">音色名称</label>
            <Input
              placeholder={isClone ? "例如：我的配音" : "例如：少年男声"}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          {isClone ? (
            <>
              <div>
                <label className="block mb-2 font-medium text-sm">参考音频</label>
                <div className="flex items-center gap-4 flex-wrap mb-2">
                  <span className="text-gray-600 text-sm">音频来源：</span>
                  <Radio.Group
                    value={sourceType}
                    onChange={(e) => {
                      setSourceType(e.target.value);
                      setRefFile(null);
                    }}
                  >
                    <Radio value="original">
                      <FileOutlined className="mr-1" />
                      原始文件
                    </Radio>
                    <Radio value="child">
                      <FolderOutlined className="mr-1" />
                      子文件
                    </Radio>
                  </Radio.Group>
                  <Button type="primary" size="small" onClick={() => setPickerOpen(true)}>
                    {sourceType === "original" ? "选择原始文件" : "选择子文件"}
                  </Button>
                </div>
                {refFile && (
                  <div className="rounded border border-gray-200 bg-gray-50 px-3 py-2 text-sm">
                    <Text strong>已选：</Text>
                    {refFile.original_filename}
                    <span className="text-gray-500 ml-2">
                      时长 {formatDuration(refFile.duration)} · 大小 {formatSize(refFile.file_size)}
                    </span>
                  </div>
                )}
                {isEdit && (
                  <div className="text-gray-500 text-xs mt-2">
                    修改参考音频只影响之后生成的音频，已生成的音频不会被改写。
                  </div>
                )}
              </div>

              {refFile && (
                <div>
                  <label className="block mb-2 font-medium text-sm">识别记录（可选用作参考文本）</label>
                  <Spin spinning={historyLoading}>
                    {history.length === 0 && !historyLoading && (
                      <div className="text-gray-400 py-3 text-sm">
                        该文件暂无识别记录，请手动输入下方参考文本
                      </div>
                    )}
                    {history.length > 0 && (
                      <div className="border border-gray-200 rounded overflow-hidden">
                        <Table
                          dataSource={history}
                          rowKey="id"
                          size="small"
                          pagination={false}
                          scroll={{ y: 200 }}
                          columns={[
                            {
                              title: "识别时间",
                              dataIndex: "created_at",
                              key: "created_at",
                              width: 150,
                              render: (v: string) => formatDateTime(v),
                            },
                            {
                              title: "识别结果预览",
                              dataIndex: "text",
                              key: "text",
                              ellipsis: true,
                              render: (text: string) => (
                                <span title={text} className="line-clamp-2">
                                  {text ? (text.length > 80 ? text.slice(0, 80) + "…" : text) : "(空)"}
                                </span>
                              ),
                            },
                            {
                              title: "操作",
                              key: "action",
                              width: 120,
                              render: (_, record: ASRHistory) => (
                                <Button
                                  type="link"
                                  size="small"
                                  icon={<EditOutlined />}
                                  onClick={() => setRefText(record.text || "")}
                                >
                                  设为参考文本
                                </Button>
                              ),
                            },
                          ]}
                          expandable={{
                            expandedRowRender: (record: ASRHistory) => (
                              <div className="bg-gray-50 p-2 rounded text-sm whitespace-pre-wrap max-h-40 overflow-auto">
                                {record.text || "(无内容)"}
                              </div>
                            ),
                          }}
                        />
                      </div>
                    )}
                  </Spin>
                </div>
              )}

              <div>
                <label className="block mb-1 font-medium text-sm">
                  参考文本（参考音频对应的文字，可提升克隆效果）
                </label>
                <TextArea
                  placeholder="输入参考音频中朗读的文字，或从上方识别记录中「设为参考文本」填入"
                  value={refText}
                  onChange={(e) => setRefText(e.target.value)}
                  rows={4}
                />
              </div>
            </>
          ) : (
            <div>
              <label className="block mb-1 font-medium text-sm">
                语音描述（自然语言，用于 VoiceDesign 模型）
              </label>
              <TextArea
                placeholder="描述音色特点，如：男声，17 岁左右，音调偏亮，带一点紧张感"
                value={instruct}
                onChange={(e) => setInstruct(e.target.value)}
                rows={4}
              />
            </div>
          )}
        </div>
      </Modal>

      <RefAudioPickerModal
        open={pickerOpen}
        sourceType={sourceType}
        onCancel={() => setPickerOpen(false)}
        onSelect={(record) => {
          setRefFile(record);
          setPickerOpen(false);
        }}
      />
    </>
  );
}
