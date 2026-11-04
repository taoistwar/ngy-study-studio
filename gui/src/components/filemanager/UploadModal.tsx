import { useState } from "react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Input, Modal, Typography, Upload, message } from "antd";
import type { UploadFile } from "antd/es/upload/interface";
import type { RcFile } from "antd/es/upload/interface";
import { UploadOutlined } from "@ant-design/icons";
import { fileApi } from "@/services/api";

const { Text } = Typography;
const { Dragger } = Upload;

interface UploadModalProps {
  open: boolean;
  /** 上传目标目录，null 表示根目录 */
  folderId: string | null;
  /** 目标目录显示名，仅用于提示文案 */
  folderName: string;
  onClose: () => void;
  /** 上传结束后由页面刷新列表 */
  onUploaded: () => void;
}

/** 批量上传：一次最多 50 个文件，可逐个填描述。 */
export function UploadModal({
  open,
  folderId,
  folderName,
  onClose,
  onUploaded,
}: UploadModalProps) {
  const navigate = useNavigate();
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [descriptions, setDescriptions] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<ReactNode>(null);

  const reset = () => {
    setFileList([]);
    setDescriptions({});
    setError(null);
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const handleUpload = async () => {
    if (fileList.length === 0) {
      setError("请选择文件");
      return;
    }

    const files = fileList
      .map((f) => f.originFileObj)
      .filter((f): f is RcFile => f != null);
    if (files.length === 0) {
      setError("请选择有效文件");
      return;
    }

    const fileDescriptions = fileList.map((f) => descriptions[f.uid ?? f.name] ?? "");

    setUploading(true);
    setError(null);

    try {
      const { results } = await fileApi.uploadBatch(files, folderId, fileDescriptions);

      const failed = results.filter((r) => "error" in r && r.error);
      const alreadyExists = results.filter((r) => r.already_exists);
      const succeeded = results.filter((r) => r.id && !("error" in r && r.error));

      if (failed.length > 0) {
        setError(
          <span>
            部分上传失败：
            {failed.map((r, i) => (
              <span key={i}>
                {r.original_filename}: {r.error ?? r.message}
              </span>
            ))}
          </span>,
        );
      } else if (alreadyExists.length > 0 && succeeded.length === 0) {
        setError(
          <span>
            {alreadyExists.length} 个文件已存在，已跳过。
            {alreadyExists[0].id && (
              <>
                {" "}
                <a
                  onClick={() => navigate(`/files/${alreadyExists[0].id}`)}
                  style={{ color: "var(--brand)", cursor: "pointer" }}
                >
                  查看第一个
                </a>
              </>
            )}
          </span>,
        );
        setUploading(false);
        return;
      }

      onClose();
      reset();
      onUploaded();
      if (failed.length > 0) {
        message.error(
          `上传完成，其中 ${failed.length} 个失败：${failed.map((r) => r.original_filename).join("、")}`,
        );
      } else {
        message.success(
          succeeded.length > 0
            ? `成功上传 ${succeeded.length} 个文件${alreadyExists.length > 0 ? `，${alreadyExists.length} 个已存在已跳过` : ""}`
            : "上传完成",
        );
      }
    } catch (err) {
      setError(`上传失败: ${(err as Error).message}`);
    } finally {
      setUploading(false);
    }
  };

  return (
    <Modal
      title="上传文件"
      open={open}
      onOk={handleUpload}
      onCancel={handleClose}
      confirmLoading={uploading}
      width={640}
    >
      <p className="text-gray-500 mb-2">将上传到：{folderName}</p>
      {error && (
        <Alert
          message={error}
          type="error"
          showIcon
          closable
          onClose={() => setError(null)}
          className="mb-4"
        />
      )}

      <Dragger
        fileList={fileList}
        beforeUpload={() => false}
        onChange={(info) => {
          const nextList = info.fileList;
          setFileList(nextList);
          setDescriptions((prev) => {
            const next = { ...prev };
            const keys = new Set(nextList.map((f) => f.uid ?? f.name));
            Object.keys(next).forEach((k) => {
              if (!keys.has(k)) delete next[k];
            });
            nextList.forEach((f) => {
              const key = f.uid ?? f.name;
              if (!(key in next)) next[key] = "";
            });
            return next;
          });
          setError(null);
        }}
        maxCount={50}
        multiple
      >
        <p className="ant-upload-drag-icon">
          <UploadOutlined />
        </p>
        <p className="ant-upload-text">点击或拖拽文件到此区域，可多选</p>
        <p className="ant-upload-hint">
          支持音频、视频、字幕等多种文件上传，每个文件可单独填写描述
        </p>
      </Dragger>

      {fileList.length > 0 && (
        <div className="mt-4 mb-2">
          <Text type="secondary" className="block mb-2">
            为每个文件填写描述（选填）
          </Text>
          <div className="space-y-3 max-h-64 overflow-y-auto pr-2">
            {fileList.map((file) => (
              <div key={file.uid ?? file.name} className="flex flex-col gap-1">
                <Text className="text-xs text-gray-600 truncate" title={file.name}>
                  {file.name}
                </Text>
                <Input.TextArea
                  value={descriptions[file.uid ?? file.name] ?? ""}
                  onChange={(e) =>
                    setDescriptions((prev) => ({
                      ...prev,
                      [file.uid ?? file.name]: e.target.value,
                    }))
                  }
                  placeholder="选填，便于日后查找"
                  rows={2}
                  maxLength={2000}
                  showCount
                  className="text-sm"
                />
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}
