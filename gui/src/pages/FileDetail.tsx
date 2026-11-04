import { useState, useEffect, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Card,
  Button,
  Typography,
  message,
  Space,
  Tag,
  Popconfirm,
  Divider,
  Empty,
  Table,
  Spin,
  Modal,
  Input,
} from "antd";
import {
  DeleteOutlined,
  HistoryOutlined,
  DownloadOutlined,
  ArrowLeftOutlined,
  AudioOutlined,
  ScissorOutlined,
  SwapOutlined,
  EyeOutlined,
  DragOutlined,
  TranslationOutlined,
  CustomerServiceOutlined,
  SoundOutlined,
} from "@ant-design/icons";
import { fileApi, historyApi, type ASRTaskProgress, type Folder } from "@/services/api";
import type { FileRecord, ASRHistory } from "@/types";
import ReplaceAudioModal from "@/components/files/ReplaceAudioModal";
import { FileInfoPanel } from "@/components/files/FileInfoPanel";
import { ChildFilesPanel } from "@/components/files/ChildFilesPanel";
import { buildChildColumns } from "@/components/files/childColumns";
import { isPlayableMediaFile, isSubtitleOrLyricsFile, isVideoFile } from "@/utils/fileKind";
import type { ColumnsType } from "antd/es/table";
import { RecognizeModal } from "@/components/filemanager/RecognizeModal";
import { TrimModal } from "@/components/filemanager/TrimModal";
import { ConvertModal } from "@/components/filemanager/ConvertModal";
import { FolderPickerModal } from "@/components/filemanager/FolderPickerModal";
import { SplitModal } from "@/components/filemanager/SplitModal";
import { buildPickerTree, buildRootPickerNode } from "@/components/filemanager/folderTree";

const { Text } = Typography;


const DEFAULT_LEFT_PANEL_PERCENT = 66.67;
const MIN_LEFT_PANEL_PERCENT = 30;
const MAX_LEFT_PANEL_PERCENT = 78;

export default function FileDetail() {
  const { fileId } = useParams<{ fileId: string }>();
  const navigate = useNavigate();

  const [file, setFile] = useState<FileRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [children, setChildren] = useState<FileRecord[]>([]);
  const [relatedFiles, setRelatedFiles] = useState<FileRecord[]>([]);
  const [activeTab, setActiveTab] = useState<"child" | "related">("child");
  const [mainHistory, setMainHistory] = useState<ASRHistory[]>([]);
  const [selectedHistory, setSelectedHistory] = useState<ASRHistory | null>(null);
  const [childPagination, setChildPagination] = useState({ current: 1, pageSize: 20, total: 0 });
  const [recognizing, setRecognizing] = useState(false);
  const [recognizeProgress, setRecognizeProgress] = useState<ASRTaskProgress | null>(null);
  const [splitModalVisible, setSplitModalVisible] = useState(false);
  const [convertModalVisible, setConvertModalVisible] = useState(false);
  const [trimModalVisible, setTrimModalVisible] = useState(false);
  const [trimTargetFile, setTrimTargetFile] = useState<FileRecord | null>(null);
  const [replaceAudioModalVisible, setReplaceAudioModalVisible] = useState(false);

  const [recognizeModalVisible, setRecognizeModalVisible] = useState(false);
  const [recognizeTargetFile, setRecognizeTargetFile] = useState<FileRecord | null>(null);
  const [recognizeIsMainLongFile, setRecognizeIsMainLongFile] = useState(false);
  const [subtitleLyricsLines, setSubtitleLyricsLines] = useState<{ time: number; text: string }[] | null>(null);
  const [moveFileModalVisible, setMoveFileModalVisible] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [descriptionModalVisible, setDescriptionModalVisible] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState("");
  const [descriptionSaving, setDescriptionSaving] = useState(false);
  const [leftPanelPercent, setLeftPanelPercent] = useState(DEFAULT_LEFT_PANEL_PERCENT);
  const [resizingPanels, setResizingPanels] = useState(false);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const leftPanelRef = useRef<HTMLDivElement | null>(null);
  const resizeStartRef = useRef({ pointerX: 0, leftWidth: 0 });

  useEffect(() => {
    if (fileId) {
      loadFileDetail();
    }
  }, [fileId]);

  const handleSplitterPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const leftPanel = leftPanelRef.current;
    if (!leftPanel) return;
    e.preventDefault();
    resizeStartRef.current = {
      pointerX: e.clientX,
      leftWidth: leftPanel.getBoundingClientRect().width,
    };
    setResizingPanels(true);
  };

  useEffect(() => {
    if (!resizingPanels) return;

    const handlePointerMove = (e: PointerEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const containerWidth = container.getBoundingClientRect().width;
      if (!containerWidth) return;

      const { pointerX, leftWidth } = resizeStartRef.current;
      const nextWidth = leftWidth + (e.clientX - pointerX);
      const nextPercent = (nextWidth / containerWidth) * 100;
      setLeftPanelPercent(
        Math.min(MAX_LEFT_PANEL_PERCENT, Math.max(MIN_LEFT_PANEL_PERCENT, nextPercent))
      );
    };

    const stopResizing = () => setResizingPanels(false);

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", stopResizing);
    window.addEventListener("pointercancel", stopResizing);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", stopResizing);
      window.removeEventListener("pointercancel", stopResizing);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [resizingPanels]);

  const loadFileDetail = async () => {
    if (!fileId) return;

    setLoading(true);
    try {
      const fileData = await fileApi.get(fileId);
      setFile(fileData);

      const childFiles = await fileApi.getChildren(fileId, "child");
      setChildren(childFiles);

      const related = await fileApi.getChildren(fileId, "related");
      setRelatedFiles(related);

      // 歌词/字幕这类文件没有子文件，默认直接展示相关文件（原音频 + 另一份文本）
      if (childFiles.length === 0 && related.length > 0) {
        setActiveTab("related");
      }

      setChildPagination({ current: 1, pageSize: 20, total: childFiles.length });

      if (fileData.file_type === "lyrics" || fileData.file_type === "subtitles") {
        try {
          const contentRes = await fileApi.getContent(fileId);
          setSubtitleLyricsLines(contentRes.lines ?? []);
        } catch {
          setSubtitleLyricsLines([]);
        }
      } else {
        setSubtitleLyricsLines(null);
      }

      // 只有当前文件是音频或视频时才有识别记录
      const isMedia = fileData.file_type === "audio" || fileData.file_type === "video"
        || fileData.mime_type?.startsWith("audio/") || fileData.mime_type?.startsWith("video/");
      if (isMedia) {
        const history = await historyApi.getByFile(fileId);
        setMainHistory(history);
      } else {
        setMainHistory([]);
      }
    } catch (error) {
      message.error("加载文件详情失败");
      navigate("/files");
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (targetFileId: string) => {
    try {
      await fileApi.delete(targetFileId);
      message.success("删除成功");

      if (targetFileId === fileId) {
        navigate("/files");
      } else {
        loadFileDetail();
      }
    } catch (error) {
      message.error("删除失败");
    }
  };

  const handleDownload = (record: FileRecord) => {
    const url = `${fileApi.getStreamUrl(record.id)}?download=true`;
    const a = document.createElement("a");
    a.href = url;
    a.download = record.original_filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    message.success("开始下载");
  };

  const openRecognizeModal = (record: FileRecord, isMainFile: boolean) => {
    setRecognizeTargetFile(record);
    // 只看音频类子文件：识别生成的 srt/lrc 不算「已经拆过」
    const hasAudioChildren = children.some(isPlayableMediaFile);
    setRecognizeIsMainLongFile(isMainFile && !hasAudioChildren && (record.duration ?? 0) > 180);
    setRecognizeModalVisible(true);
  };

  const openTrimModal = (_targetFileId: string, record: FileRecord) => {
    setTrimTargetFile(record);
    setTrimModalVisible(true);
  };

  const openSplitModal = () => {
    if (!fileId) return;
    setSplitModalVisible(true);
  };

  const openConvertModal = () => {
    setConvertModalVisible(true);
  };

  const openMoveModal = async () => {
    setMoveFileModalVisible(true);
    try {
      const res = await fileApi.getFolderTree();
      setFolders(res.folders ?? []);
    } catch {
      message.error("获取文件夹列表失败");
    }
  };

  const handleMoveFile = async (targetFolderId: string | null) => {
    if (!fileId) return;
    try {
      await fileApi.moveFile(fileId, targetFolderId);
      message.success("移动成功");
      setMoveFileModalVisible(false);
      loadFileDetail();
    } catch {
      message.error("移动失败");
    }
  };

  const handleSaveDescription = async () => {
    if (!fileId) return;
    setDescriptionSaving(true);
    try {
      const updated = await fileApi.update(fileId, { description: descriptionDraft.trim() || null });
      setFile(updated);
      message.success("描述已保存");
      setDescriptionModalVisible(false);
    } catch {
      message.error("保存描述失败");
    } finally {
      setDescriptionSaving(false);
    }
  };

  const handleChildFileClick = (record: FileRecord) => {
    // 只有拆分片段（category=child）用子文件详情页；原文件、歌词、字幕都用文件详情页，
    // 这样在相关文件里点回原音频时能看到它的子文件/相关文件两个列表
    if (record.file_category === "child") {
      navigate(`/files/child/${record.id}`);
      return;
    }
    navigate(`/files/${record.id}`);
  };


  const childColumns = buildChildColumns({
    currentFile: file,
    onOpen: (record) => handleChildFileClick(record),
    onDownload: (record) => handleDownload(record),
    onDelete: (fileId) => handleDelete(fileId),
    onRecognize: (record) => openRecognizeModal(record, false),
    onTrim: (record) => openTrimModal(record.id, record),
    onSplit: () => openSplitModal(),
    onConvert: () => openConvertModal(),
  });

  const historyColumns: ColumnsType<ASRHistory> = [
    {
      title: "时间",
      dataIndex: "created_at",
      key: "created_at",
      width: 180,
      render: (text: string) => new Date(text).toLocaleString(),
    },
    {
      title: "模型",
      dataIndex: "model_name",
      key: "model_name",
      width: 150,
    },
    {
      title: "语言",
      dataIndex: "language",
      key: "language",
      width: 100,
      render: (text: string) => text || "自动检测",
    },
    {
      title: "预览",
      key: "preview",
      width: 90,
      render: (_, record) => (
        <Button
          type="link"
          size="small"
          icon={<EyeOutlined />}
          className="px-0"
          onClick={(e) => {
            e.stopPropagation();
            setSelectedHistory(record);
          }}
        >
          预览
        </Button>
      ),
    },
  ];

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <Spin size="large" />
      </div>
    );
  }

  if (!file || !fileId) {
    return <Empty description="文件不存在" />;
  }

  const recognizeTip = recognizeProgress
    ? `${recognizeProgress.message}${
        recognizeProgress.total > 1 ? `（${recognizeProgress.done}/${recognizeProgress.total} 段）` : ""
      }，已用 ${Math.round(recognizeProgress.elapsed)} 秒`
    : "正在识别中…（首次识别要加载模型，约 1 分钟；长音频会更久）";

  return (
    <Spin spinning={recognizing} tip={recognizeTip}>
      <div>
        <div className="mb-4 flex justify-between items-center">
          <Button icon={<ArrowLeftOutlined />} onClick={() => navigate("/files")}>
            返回文件列表
          </Button>
          <Space>
            {isPlayableMediaFile(file) && (
              <Button icon={<AudioOutlined />} onClick={() => file && openRecognizeModal(file, true)}>
                识别
              </Button>
            )}
            <Button icon={<ScissorOutlined />} onClick={() => file && openTrimModal(fileId, file)}>
              剪切
            </Button>
            <Button icon={<SwapOutlined />} onClick={openSplitModal}>
              拆分
            </Button>
            <Button icon={<SwapOutlined />} onClick={openConvertModal}>
              转换
            </Button>
            {isVideoFile(file.mime_type, file.file_type) && (
              <Button icon={<SoundOutlined />} onClick={() => setReplaceAudioModalVisible(true)}>
                替换音频
              </Button>
            )}
            <Button icon={<DragOutlined />} onClick={openMoveModal}>
              移动到
            </Button>
            {isSubtitleOrLyricsFile(file) && (
              <>
                <Button
                  icon={<TranslationOutlined />}
                  onClick={() => navigate(`/files/translate/${fileId}`)}
                >
                  翻译
                </Button>
                <Button
                  icon={<CustomerServiceOutlined />}
                  onClick={() => navigate(`/files/dub/${fileId}`)}
                >
                  配音
                </Button>
              </>
            )}
            <Button icon={<DownloadOutlined />} onClick={() => handleDownload(file)}>
              下载
            </Button>
            <Popconfirm
              title="确定删除此文件?"
              onConfirm={() => handleDelete(fileId)}
              okText="确定"
              cancelText="取消"
            >
              <Button danger icon={<DeleteOutlined />}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        </div>

      <div ref={splitContainerRef} className="flex flex-col lg:flex-row gap-4">
        <div
          ref={leftPanelRef}
          className="w-full min-w-0 space-y-4 lg:flex-none lg:w-[var(--left-panel-width)]"
          style={{ "--left-panel-width": `${leftPanelPercent}%` } as CSSProperties}
        >
          <FileInfoPanel
            file={file}
            subtitleLyricsLines={subtitleLyricsLines}
            onEditDescription={() => {
              setDescriptionDraft(file.description ?? "");
              setDescriptionModalVisible(true);
            }}
          />

          <ChildFilesPanel
            activeTab={activeTab}
            onTabChange={setActiveTab}
            childrenFiles={children}
            relatedFiles={relatedFiles}
            columns={childColumns}
            childPagination={childPagination}
            onChildPaginationChange={(page, pageSize) =>
              setChildPagination((prev) => ({
                ...prev,
                current: page,
                pageSize: pageSize || 20,
              }))
            }
            onRowClick={handleChildFileClick}
            onClearChildren={async () => {
              try {
                const result = await fileApi.deleteChildren(fileId ?? "");
                message.success(result.message || "清空成功");
                loadFileDetail();
              } catch {
                message.error("清空子文件失败");
              }
            }}
          />
        </div>

        {isPlayableMediaFile(file) && (
          <div
            role="separator"
            aria-orientation="vertical"
            title="拖动调整左右宽度，双击恢复默认"
            className="hidden lg:flex self-stretch w-2 shrink-0 items-center justify-center cursor-col-resize touch-none group"
            onPointerDown={handleSplitterPointerDown}
            onDoubleClick={() => setLeftPanelPercent(DEFAULT_LEFT_PANEL_PERCENT)}
          >
            <div
              className={`h-full w-0.5 rounded transition-colors ${
                resizingPanels ? "bg-blue-500" : "bg-gray-200 group-hover:bg-blue-400"
              }`}
            />
          </div>
        )}

        {isPlayableMediaFile(file) && (
        <Card title="识别记录" className="min-w-0 lg:flex-1">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <HistoryOutlined />
              <Text strong>原始文件识别记录</Text>
              {mainHistory.length > 0 && <Tag color="blue">{mainHistory.length} 条</Tag>}
            </div>

            {mainHistory.length > 0 ? (
              <Table
                columns={historyColumns}
                dataSource={mainHistory}
                rowKey="id"
                size="small"
                pagination={false}
                scroll={{ x: 560 }}
                onRow={(record) => ({
                  onClick: () => setSelectedHistory(record),
                  className: selectedHistory?.id === record.id ? "bg-blue-50" : "",
                })}
              />
            ) : (
              <Empty description="无识别记录" />
            )}

            {selectedHistory && (
              <div className="mt-4">
                <Divider>识别结果详情</Divider>
                <div className="mb-2">
                  <Text type="secondary" className="text-xs font-medium">文本结果</Text>
                </div>
                <div className="rounded bg-gray-50 p-3 border border-gray-100 max-h-48 overflow-y-auto">
                  <Text copyable className="whitespace-pre-wrap block text-sm">
                    {selectedHistory.text?.trim() ? selectedHistory.text : "暂无识别文本"}
                  </Text>
                </div>
                <div className="mt-2 text-gray-500 text-sm">
                  <p>模型: {selectedHistory.model_name}</p>
                  <p>语言: {selectedHistory.language || "自动检测"}</p>
                  <p>时间: {new Date(selectedHistory.created_at).toLocaleString()}</p>
                </div>
                {(selectedHistory.metadata?.lyrics_file || selectedHistory.metadata?.subtitle_file) && (
                  <div className="mt-4 pt-4 border-t border-gray-200">
                    <div className="text-sm text-gray-500 mb-2">附加文件下载</div>
                    <Space size="small">
                      {selectedHistory.metadata?.lyrics_file && (
                        <Button
                          size="small"
                          type="primary"
                          icon={<DownloadOutlined />}
                          onClick={() => {
                            const url = historyApi.getLyricsDownloadUrl(selectedHistory!.id);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = selectedHistory!.metadata?.lyrics_file as string;
                            document.body.appendChild(a);
                            a.click();
                            document.body.removeChild(a);
                            message.success("开始下载歌词文件");
                          }}
                        >
                          下载歌词 (LRC)
                        </Button>
                      )}
                      {selectedHistory.metadata?.subtitle_file && (
                        <Button
                          size="small"
                          type="primary"
                          icon={<DownloadOutlined />}
                          onClick={() => {
                            const url = historyApi.getSubtitleDownloadUrl(selectedHistory!.id);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = selectedHistory!.metadata?.subtitle_file as string;
                            document.body.appendChild(a);
                            a.click();
                            document.body.removeChild(a);
                            message.success("开始下载字幕文件");
                          }}
                        >
                          下载字幕 (SRT)
                        </Button>
                      )}
                    </Space>
                  </div>
                )}
              </div>
            )}
          </div>
        </Card>
        )}
      </div>

      <SplitModal
        open={splitModalVisible}
        fileId={fileId ?? null}
        onClose={() => setSplitModalVisible(false)}
        onDone={() => loadFileDetail()}
      />

      <ConvertModal
        open={convertModalVisible}
        fileId={fileId ?? null}
        onClose={() => setConvertModalVisible(false)}
        onDone={() => loadFileDetail()}
      />

      <TrimModal
        open={trimModalVisible}
        file={trimTargetFile}
        isVideo={isVideoFile(trimTargetFile?.mime_type, trimTargetFile?.file_type)}
        onClose={() => {
          setTrimModalVisible(false);
          setTrimTargetFile(null);
        }}
        onDone={() => loadFileDetail()}
      />

      <RecognizeModal
        open={recognizeModalVisible}
        file={recognizeTargetFile}
        forceLongFile={recognizeIsMainLongFile}
        defaultGenerate={{ lyrics: true, subtitle: true, text: true }}
        onClose={() => {
          setRecognizeModalVisible(false);
          setRecognizeTargetFile(null);
        }}
        onProgress={setRecognizeProgress}
        onBusyChange={setRecognizing}
        onRecognized={(result) => {
          const parts = [result.summary || "识别完成"];
          if (result.is_split && result.child_count) {
            parts.push(`已自动拆分为 ${result.child_count} 段`);
          }
          if (result.skipped_count) {
            parts.push(`跳过 ${result.skipped_count} 段已有结果`);
          }
          message.success(parts.join("；"));
          if (result.warnings?.length) {
            message.warning(`部分分段失败：${result.warnings[0]}`);
          }
        }}
        onDone={() => loadFileDetail()}
      />


      <FolderPickerModal
        open={moveFileModalVisible}
        title="移动到文件夹"
        treeData={buildRootPickerNode(buildPickerTree(folders))}
        onCancel={() => setMoveFileModalVisible(false)}
        onPick={handleMoveFile}
      />

      <ReplaceAudioModal
        open={replaceAudioModalVisible}
        video={file}
        onCancel={() => setReplaceAudioModalVisible(false)}
        onReplaced={(newFileId) => {
          setReplaceAudioModalVisible(false);
          navigate(`/files/${newFileId}`);
        }}
      />

      <Modal
        title="编辑描述"
        open={descriptionModalVisible}
        onOk={handleSaveDescription}
        onCancel={() => setDescriptionModalVisible(false)}
        confirmLoading={descriptionSaving}
        okText="保存"
      >
        <Input.TextArea
          value={descriptionDraft}
          onChange={(e) => setDescriptionDraft(e.target.value)}
          placeholder="输入对该文件的描述（选填）"
          rows={4}
          className="mt-2"
        />
      </Modal>
    </div>
    </Spin>
  );
}
