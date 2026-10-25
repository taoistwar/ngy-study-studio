import { useEffect, useState } from "react";
import { Button, Form, Input, Modal, Select, Spin, message } from "antd";
import { FileOutlined, UploadOutlined } from "@ant-design/icons";
import { fileApi, lessonApi, type Lesson } from "@/services/api";
import { courseLanguageOptions, useLanguages } from "@/services/languages";
import FilePickerModal, { type PickedFileLabel } from "./FilePickerModal";

const { TextArea } = Input;

export interface LessonFormModalProps {
  open: boolean;
  courseId: string;
  /** 课程下的章节选项（含层级缩进） */
  chapterOptions: { value: string; label: string }[];
  /** 新建时的默认所属章节 */
  defaultChapterId?: string | null;
  /** 课程的语言，作为新建课节的默认语言 */
  courseLanguage?: string | null;
  /** 课程的文件目录：课节里上传的媒体/字幕/歌词都存到这个目录 */
  courseFolderId?: string | null;
  /** 传入表示编辑该课节，null 表示新建 */
  lesson: Lesson | null;
  onCancel: () => void;
  onSaved: (created?: Lesson) => void;
}

/** 按 id 反查文件名，用于编辑课节时回显已选文件 */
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
 * 课节新建/编辑弹窗：所属章节、名称、媒体语言、介绍，以及媒体 + 字幕(.srt)/歌词(.lrc) 文件的选择。
 */
export default function LessonFormModal({
  open,
  courseId,
  chapterOptions,
  defaultChapterId,
  courseLanguage,
  courseFolderId,
  lesson,
  onCancel,
  onSaved,
}: LessonFormModalProps) {
  const [form] = Form.useForm();
  const languages = useLanguages();
  const [mediaKind, setMediaKind] = useState<"video" | "audio">("video");
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState<null | "media" | "subtitle" | "lyrics">(null);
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
    if (lesson) {
      const mIds = lesson.media_file_ids?.length ? lesson.media_file_ids : lesson.media_file_id ? [lesson.media_file_id] : [];
      const sIds = lesson.subtitle_file_ids?.length ? lesson.subtitle_file_ids : lesson.subtitle_file_id ? [lesson.subtitle_file_id] : [];
      const lIds = lesson.lyrics_file_ids?.length ? lesson.lyrics_file_ids : lesson.lyrics_file_id ? [lesson.lyrics_file_id] : [];
      setMediaKind(sIds.length > 0 ? "video" : "audio");
      form.setFieldsValue({
        chapter_id: lesson.chapter_id,
        name: lesson.name,
        introduction: lesson.introduction,
        language: lesson.language ?? undefined,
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
      chapter_id: defaultChapterId || (chapterOptions[0]?.value ?? ""),
      name: "",
      introduction: "",
      language: courseLanguage ?? undefined,
      media_file_ids: [],
      subtitle_file_ids: [],
      lyrics_file_ids: [],
    });
    setMediaLabels([]);
    setSubtitleLabels([]);
    setLyricsLabels([]);
    setLabelsLoading(false);
    // chapterOptions / courseLanguage 变化时不必重置表单，仅在打开/切换课节时初始化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, lesson]);

  const mergeLabels = (current: PickedFileLabel[], added: PickedFileLabel[]) => {
    const byId = new Map(current.map((x) => [x.id, x]));
    added.forEach((x) => byId.set(x.id, x));
    return [...byId.values()];
  };

  const handleUpload = async (
    files: File[],
    target: "media" | "subtitle" | "lyrics"
  ) => {
    if (files.length === 0) return;
    setUploading(target);
    try {
      // 上传到课程绑定的文件目录；未绑定目录时落到根目录
      const res = await fileApi.uploadBatch(files, courseFolderId);
      const ok = res.results.filter(
        (r): r is typeof r & { id: string } => Boolean(r.id)
      );
      const failed = res.results.filter((r) => !r.id);
      if (ok.length > 0) {
        const added = ok.map((r) => ({ id: r.id, label: r.original_filename }));
        if (target === "media") {
          form.setFieldsValue({ media_file_ids: [...new Set([...mediaIds, ...ok.map((r) => r.id)])] });
          setMediaLabels((prev) => mergeLabels(prev, added));
        } else if (target === "subtitle") {
          form.setFieldsValue({ subtitle_file_ids: [...new Set([...subtitleIds, ...ok.map((r) => r.id)])] });
          setSubtitleLabels((prev) => mergeLabels(prev, added));
        } else {
          form.setFieldsValue({ lyrics_file_ids: [...new Set([...lyricsIds, ...ok.map((r) => r.id)])] });
          setLyricsLabels((prev) => mergeLabels(prev, added));
        }
        message.success(`已上传 ${ok.length} 个文件`);
      }
      if (failed.length > 0) {
        message.warning(
          `${failed.length} 个文件上传失败：${failed.map((r) => r.error || r.original_filename).join("；")}`
        );
      }
    } catch (e) {
      message.error(e instanceof Error ? e.message : "上传失败");
    } finally {
      setUploading(null);
    }
  };

  // 点击「上传」时临时创建文件选择框，选完立即走批量上传，不打断当前表单
  const openUploadDialog = (accept: string, target: "media" | "subtitle" | "lyrics") => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = true;
    input.onchange = () => {
      void handleUpload(Array.from(input.files ?? []), target);
    };
    input.click();
  };

  const handleSubmit = async () => {
    if (!courseId) return;
    try {
      const v = await form.validateFields();
      setSubmitting(true);
      const mIds = (v.media_file_ids ?? []) as string[];
      const sIds = (v.subtitle_file_ids ?? []) as string[];
      const lIds = (v.lyrics_file_ids ?? []) as string[];
      if (lesson) {
        await lessonApi.update(lesson.id, {
          name: v.name,
          introduction: v.introduction,
          chapter_id: v.chapter_id,
          media_file_ids: mIds,
          subtitle_file_ids: sIds,
          lyrics_file_ids: lIds,
          language: v.language,
        });
        message.success("已更新课节");
      } else {
        const created = await lessonApi.create(courseId, {
          chapter_id: v.chapter_id,
          name: v.name,
          introduction: v.introduction || "",
          media_file_ids: mIds,
          subtitle_file_ids: mediaKind === "video" ? sIds : undefined,
          lyrics_file_ids: mediaKind === "audio" ? lIds : undefined,
          language: v.language,
        });
        message.success("已创建课节");
        onSaved(created);
        return;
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
        title={lesson ? "编辑课节" : "新建课节"}
        open={open}
        onCancel={onCancel}
        onOk={handleSubmit}
        confirmLoading={submitting}
        width={620}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item name="chapter_id" label="所属章节" rules={[{ required: true, message: "请选择章节" }]}>
            <Select
              options={chapterOptions}
              placeholder={chapterOptions.length === 0 ? "请先在章节面板新建章节" : "选择章节"}
              disabled={chapterOptions.length === 0}
            />
          </Form.Item>
          <Form.Item name="name" label="课节名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item
            name="language"
            label="媒体语言"
            tooltip="所选视频/音频的语言，用于学习时的识别与朗读"
            rules={[{ required: true, message: "请选择视频/音频的语言" }]}
          >
            <Select
              options={courseLanguageOptions(languages)}
              placeholder="选择视频/音频的语言"
              style={{ width: 200 }}
            />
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
                <Button
                  icon={<UploadOutlined />}
                  loading={uploading === "media"}
                  onClick={() => openUploadDialog(mediaKind === "video" ? "video/*" : "audio/*", "media")}
                >
                  上传{mediaKind === "video" ? "视频" : "音频"}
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
                  <Button
                    icon={<UploadOutlined />}
                    loading={uploading === "subtitle"}
                    onClick={() => openUploadDialog(".srt", "subtitle")}
                  >
                    上传字幕
                  </Button>
                  <span className="text-gray-500">已选 {subtitleIds.length} 个</span>
                </div>
                {fileLabelList("已选字幕", subtitleLabels)}
                {subtitleIds.length === 0 && (
                  <div className="text-xs text-gray-500">
                    未选择字幕时，保存后会自动创建任务，为视频生成字幕 (.srt)。
                  </div>
                )}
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
                  <Button
                    icon={<UploadOutlined />}
                    loading={uploading === "lyrics"}
                    onClick={() => openUploadDialog(".lrc", "lyrics")}
                  >
                    上传歌词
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
