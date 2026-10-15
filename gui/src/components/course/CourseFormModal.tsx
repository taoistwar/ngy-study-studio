import { useEffect, useState } from "react";
import { Button, Form, Input, Modal, Select, Spin, message } from "antd";
import { FileOutlined } from "@ant-design/icons";
import { courseApi, fileApi, type Course } from "@/services/api";
import FilePickerModal, { type PickedFileLabel } from "./FilePickerModal";

const { TextArea } = Input;

export interface CourseFormModalProps {
  open: boolean;
  courseSetId: string;
  /** 课程集下的目录选项（含层级缩进） */
  directoryOptions: { value: string; label: string }[];
  /** 新建时的默认所属目录 */
  defaultDirectoryId?: string | null;
  /** 传入表示编辑该课程，null 表示新建 */
  course: Course | null;
  onCancel: () => void;
  onSaved: () => void;
}

/** 按 id 反查文件名，用于编辑课程时回显已选文件 */
const resolveFileLabels = async (ids: string[]): Promise<PickedFileLabel[]> => {
  const unique = [...new Set(ids.filter(Boolean))];
  const rows = await Promise.all(
    unique.map(async (id) => {
      try {
        const f = await fileApi.get(id);
        return { id, label: f.original_filename || id };
      } catch {
        return { id, label: `无法加载 (${id.slice(0, 8)}…)` };
      }
    })
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.filter(Boolean).map((id) => byId.get(id) ?? { id, label: id });
};

const isValidateError = (e: unknown) =>
  e instanceof Error && (e as unknown as { errorFields?: unknown[] }).errorFields !== undefined;

/**
 * 课程新建/编辑弹窗：归属目录、名称、介绍，以及媒体 + 字幕(.srt)/歌词(.lrc) 文件的选择。
 */
export default function CourseFormModal({
  open,
  courseSetId,
  directoryOptions,
  defaultDirectoryId,
  course,
  onCancel,
  onSaved,
}: CourseFormModalProps) {
  const [form] = Form.useForm();
  const [mediaKind, setMediaKind] = useState<"video" | "audio">("video");
  const [submitting, setSubmitting] = useState(false);
  const [labelsLoading, setLabelsLoading] = useState(false);
  const [mediaLabels, setMediaLabels] = useState<PickedFileLabel[]>([]);
  const [subtitleLabels, setSubtitleLabels] = useState<PickedFileLabel[]>([]);
  const [lyricsLabels, setLyricsLabels] = useState<PickedFileLabel[]>([]);
  const [picker, setPicker] = useState<null | "media" | "subtitle" | "lyrics">(null);

  const mediaIds = (Form.useWatch("media_file_ids", form) as string[] | undefined) ?? [];
  const subtitleIds = (Form.useWatch("subtitle_file_ids", form) as string[] | undefined) ?? [];
  const lyricsIds = (Form.useWatch("lyrics_file_ids", form) as string[] | undefined) ?? [];

  useEffect(() => {
    if (!open) return;
    if (course) {
      const mIds = course.media_file_ids?.length ? course.media_file_ids : course.media_file_id ? [course.media_file_id] : [];
      const sIds = course.subtitle_file_ids?.length ? course.subtitle_file_ids : course.subtitle_file_id ? [course.subtitle_file_id] : [];
      const lIds = course.lyrics_file_ids?.length ? course.lyrics_file_ids : course.lyrics_file_id ? [course.lyrics_file_id] : [];
      setMediaKind(sIds.length > 0 ? "video" : "audio");
      form.setFieldsValue({
        directory_id: course.directory_id,
        name: course.name,
        introduction: course.introduction,
        media_file_ids: mIds,
        subtitle_file_ids: sIds,
        lyrics_file_ids: lIds,
      });
      setMediaLabels([]);
      setSubtitleLabels([]);
      setLyricsLabels([]);
      setLabelsLoading(true);
      let cancelled = false;
      void (async () => {
        try {
          const [m, s, l] = await Promise.all([
            resolveFileLabels(mIds),
            resolveFileLabels(sIds),
            resolveFileLabels(lIds),
          ]);
          if (cancelled) return;
          setMediaLabels(m);
          setSubtitleLabels(s);
          setLyricsLabels(l);
        } finally {
          if (!cancelled) setLabelsLoading(false);
        }
      })();
      return () => {
        cancelled = true;
      };
    }
    setMediaKind("video");
    form.setFieldsValue({
      directory_id: defaultDirectoryId || (directoryOptions[0]?.value ?? ""),
      name: "",
      introduction: "",
      media_file_ids: [],
      subtitle_file_ids: [],
      lyrics_file_ids: [],
    });
    setMediaLabels([]);
    setSubtitleLabels([]);
    setLyricsLabels([]);
    setLabelsLoading(false);
    // directoryOptions 变化时不必重置表单，仅在打开/切换课程时初始化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, course]);

  const handleSubmit = async () => {
    if (!courseSetId) return;
    try {
      const v = await form.validateFields();
      setSubmitting(true);
      const mIds = (v.media_file_ids ?? []) as string[];
      const sIds = (v.subtitle_file_ids ?? []) as string[];
      const lIds = (v.lyrics_file_ids ?? []) as string[];
      if (course) {
        await courseApi.update(course.id, {
          name: v.name,
          introduction: v.introduction,
          directory_id: v.directory_id,
          media_file_ids: mIds,
          subtitle_file_ids: sIds,
          lyrics_file_ids: lIds,
        });
        message.success("已更新课程");
      } else {
        await courseApi.create({
          course_set_id: courseSetId,
          directory_id: v.directory_id,
          name: v.name,
          introduction: v.introduction || "",
          media_file_ids: mIds,
          subtitle_file_ids: mediaKind === "video" ? sIds : undefined,
          lyrics_file_ids: mediaKind === "audio" ? lIds : undefined,
        });
        message.success("已创建课程");
      }
      onSaved();
    } catch (e) {
      if (isValidateError(e)) return;
      message.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setSubmitting(false);
    }
  };

  const fileLabelList = (title: string, rows: PickedFileLabel[]) =>
    rows.length > 0 && (
      <div className="rounded border border-gray-200 bg-gray-50/80 px-3 py-2 max-h-36 overflow-y-auto">
        <div className="text-xs text-gray-500 mb-1">{title}</div>
        <ul className="text-sm space-y-0.5 m-0 pl-4 list-disc">
          {rows.map((x) => (
            <li key={x.id} className="truncate" title={x.label}>
              {x.label}
            </li>
          ))}
        </ul>
      </div>
    );

  return (
    <>
      <Modal
        title={course ? "编辑课程" : "新建课程"}
        open={open}
        onCancel={onCancel}
        onOk={handleSubmit}
        confirmLoading={submitting}
        width={620}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item name="directory_id" label="所属目录" rules={[{ required: true, message: "请选择目录" }]}>
            <Select
              options={directoryOptions}
              placeholder={directoryOptions.length === 0 ? "请先在目录面板新建目录" : "选择目录"}
              disabled={directoryOptions.length === 0}
            />
          </Form.Item>
          <Form.Item name="name" label="课程名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="introduction" label="介绍">
            <TextArea rows={2} />
          </Form.Item>
          <Form.Item label="类型">
            <Select
              value={mediaKind}
              onChange={(k) => {
                setMediaKind(k);
                form.setFieldsValue({ subtitle_file_ids: [], lyrics_file_ids: [] });
                setSubtitleLabels([]);
                setLyricsLabels([]);
              }}
              options={[
                { value: "video", label: "视频 + 字幕 (.srt)" },
                { value: "audio", label: "音频 + 歌词 (.lrc)" },
              ]}
              style={{ width: 200 }}
            />
          </Form.Item>
          <Form.Item
            name="media_file_ids"
            label={mediaKind === "video" ? "视频文件" : "音频文件"}
            rules={[
              {
                validator: (_, val: string[] | undefined) =>
                  Array.isArray(val) && val.length >= 1
                    ? Promise.resolve()
                    : Promise.reject(new Error("请至少选择一个媒体文件")),
              },
            ]}
          >
            <div className="space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  type="default"
                  icon={<FileOutlined />}
                  onClick={() => setPicker("media")}
                >
                  {mediaKind === "video" ? "选择视频文件（可多选）" : "选择音频文件（可多选）"}
                </Button>
                <span className="text-gray-500">已选 {mediaIds.length} 个</span>
                {labelsLoading && <Spin size="small" />}
              </div>
              {fileLabelList(mediaKind === "video" ? "已选视频" : "已选音频", mediaLabels)}
            </div>
          </Form.Item>
          {mediaKind === "video" && (
            <Form.Item name="subtitle_file_ids" label="字幕文件 (.srt)">
              <div className="space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <Button type="default" icon={<FileOutlined />} onClick={() => setPicker("subtitle")}>
                    选择字幕文件（可多选）
                  </Button>
                  <span className="text-gray-500">已选 {subtitleIds.length} 个</span>
                </div>
                {fileLabelList("已选字幕", subtitleLabels)}
              </div>
            </Form.Item>
          )}
          {mediaKind === "audio" && (
            <Form.Item name="lyrics_file_ids" label="歌词文件 (.lrc)">
              <div className="space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <Button type="default" icon={<FileOutlined />} onClick={() => setPicker("lyrics")}>
                    选择歌词文件（可多选）
                  </Button>
                  <span className="text-gray-500">已选 {lyricsIds.length} 个</span>
                </div>
                {fileLabelList("已选歌词", lyricsLabels)}
              </div>
            </Form.Item>
          )}
        </Form>
      </Modal>

      <FilePickerModal
        open={picker === "media"}
        title={mediaKind === "video" ? "选择视频文件（可多选）" : "选择音频文件（可多选）"}
        mediaType={mediaKind}
        selectedIds={mediaIds}
        onCancel={() => setPicker(null)}
        onOk={(ids, labels) => {
          form.setFieldsValue({ media_file_ids: ids });
          setMediaLabels(labels);
          setPicker(null);
        }}
      />
      <FilePickerModal
        open={picker === "subtitle"}
        title="选择字幕文件 (.srt)（可多选）"
        extension=".srt"
        selectedIds={subtitleIds}
        allowEmpty
        onCancel={() => setPicker(null)}
        onOk={(ids, labels) => {
          form.setFieldsValue({ subtitle_file_ids: ids });
          setSubtitleLabels(labels);
          setPicker(null);
        }}
      />
      <FilePickerModal
        open={picker === "lyrics"}
        title="选择歌词文件 (.lrc)（可多选）"
        extension=".lrc"
        selectedIds={lyricsIds}
        allowEmpty
        onCancel={() => setPicker(null)}
        onOk={(ids, labels) => {
          form.setFieldsValue({ lyrics_file_ids: ids });
          setLyricsLabels(labels);
          setPicker(null);
        }}
      />
    </>
  );
}
