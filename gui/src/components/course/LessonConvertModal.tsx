import { useEffect, useState } from "react";
import { Alert, Checkbox, Form, Modal, Select, message } from "antd";
import { lessonApi, llmApi, type Lesson, type LlmProvider } from "@/services/api";
import { convertLanguageOptions, useLanguages } from "@/services/languages";

export interface LessonConvertModalProps {
  open: boolean;
  /** 要转换的课节 */
  lesson: Lesson | null;
  /** 课节原始语言（课节未设置时用课程默认语言），用于排除同语言目标 */
  sourceLanguage?: string | null;
  onCancel: () => void;
  /** 转换完成或已提交后刷新课节列表 */
  onDone: () => void;
}

/**
 * 课节「转换」弹窗：选目标语言 → 后台任务识别（或复用原文字幕/歌词）+ 翻译，
 * 生成目标语言的字幕(.srt) / 歌词(.lrc) 并关联到课节。
 */
export default function LessonConvertModal({
  open,
  lesson,
  sourceLanguage,
  onCancel,
  onDone,
}: LessonConvertModalProps) {
  const languages = useLanguages();
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [providerId, setProviderId] = useState("");
  const [modelId, setModelId] = useState("");
  const [targetLanguage, setTargetLanguage] = useState<string | undefined>();
  const [bilingual, setBilingual] = useState(true);
  const [dubbed, setDubbed] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");

  const lessonId = lesson?.id;
  const lessonLanguage = lesson?.language;

  useEffect(() => {
    if (!open) return;
    setError("");
    setRunning(false);
    setBilingual(true);
    setDubbed(true);
    void (async () => {
      try {
        const res = await llmApi.listProviders();
        const list = res.providers ?? [];
        setProviders(list);
        setProviderId(list[0]?.id ?? "");
        setModelId(list[0]?.models?.[0]?.id ?? "");
      } catch (e) {
        setError(e instanceof Error ? e.message : "加载大模型列表失败");
      }
    })();
  }, [open, lessonId, lessonLanguage, sourceLanguage]);

  const provider = providers.find((p) => p.id === providerId);
  const modelOptions = (provider?.models ?? []).map((m) => ({
    value: m.id,
    label: m.name || m.id,
  }));
  const source = lessonLanguage ?? sourceLanguage ?? "";
  const languageOptions = convertLanguageOptions(languages).filter((o) => o.value !== source);
  const targetLabel = languageOptions.find((o) => o.value === targetLanguage)?.label ?? "";

  // 语言表异步加载；选项就绪后补默认目标，并纠正已失效的旧选择（如原语言被排除）
  useEffect(() => {
    if (!open || languageOptions.length === 0) return;
    if (!targetLanguage || !languageOptions.some((o) => o.value === targetLanguage)) {
      setTargetLanguage(languageOptions[0].value);
    }
  }, [open, targetLanguage, languageOptions]);
  const existingVersion = (lesson?.versions ?? []).find(
    (v) =>
      v.language === targetLanguage &&
      (v.subtitle_file_ids.length > 0 || v.lyrics_file_ids.length > 0)
  );

  const handleOk = async () => {
    if (!lesson) return;
    if (!targetLanguage) {
      setError("请选择目标语言");
      return;
    }
    if (!providerId || !modelId) {
      setError("请先配置并选择大模型，翻译需要调用大模型");
      return;
    }
    setRunning(true);
    setError("");
    const key = `lesson-convert-${lesson.id}`;
    message.loading({ content: "已提交转换任务，排队中…", key, duration: 0 });
    try {
      const { task_id: taskId } = await lessonApi.convert(lesson.id, {
        target_language: targetLanguage,
        provider_id: providerId,
        model_id: modelId,
        bilingual,
        dubbed,
      });
      const task = await lessonApi.waitConvertTask(taskId, (t) => {
        message.loading({
          content: `正在转换：${t.message || "处理中…"}（${Math.round(t.progress)}%）`,
          key,
          duration: 0,
        });
      });
      const count =
        (task.result?.subtitle_file_ids?.length ?? 0) + (task.result?.lyrics_file_ids?.length ?? 0);
      message.success({
        content: task.message || `已生成 ${count} 个目标语言文件并关联到课节`,
        key,
        duration: 4,
      });
      onDone();
      onCancel();
    } catch (e) {
      message.destroy(key);
      setError(e instanceof Error ? e.message : "转换失败");
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal
      title={lesson ? `转换语言 · ${lesson.name}` : "转换语言"}
      open={open}
      onCancel={onCancel}
      onOk={handleOk}
      okText="开始转换"
      confirmLoading={running}
      okButtonProps={{ disabled: !targetLanguage || !providerId || !modelId }}
      destroyOnHidden
      width={520}
    >
      {error && <Alert type="error" showIcon message={error} className="mb-3" />}
      {!error && providers.length === 0 && (
        <Alert
          type="warning"
          showIcon
          className="mb-3"
          message="未配置大模型提供方"
          description="转换需要调用大模型翻译，请先到「提供方管理」页添加提供方，再到「模型管理」页添加模型。"
        />
      )}
      <Form layout="vertical">
        <Form.Item label="目标语言" required>
          <Select
            value={targetLanguage}
            onChange={setTargetLanguage}
            options={languageOptions}
            placeholder="选择目标语言"
          />
        </Form.Item>
        <Form.Item label="翻译用大模型" extra="视频生成 .srt 字幕，音频生成 .lrc 歌词">
          <div className="flex gap-2">
            <Select
              value={providerId || undefined}
              onChange={(id) => {
                setProviderId(id);
                setModelId(providers.find((p) => p.id === id)?.models?.[0]?.id ?? "");
              }}
              options={providers.map((p) => ({ value: p.id, label: p.name }))}
              placeholder="大模型提供方"
              style={{ flex: 1 }}
            />
            <Select
              value={modelId || undefined}
              onChange={setModelId}
              options={modelOptions}
              placeholder="模型"
              style={{ flex: 1 }}
            />
          </div>
        </Form.Item>
        <Form.Item>
          <Checkbox checked={bilingual} onChange={(e) => setBilingual(e.target.checked)}>
            双语（原文 + 译文）
          </Checkbox>
        </Form.Item>
        <Form.Item extra="按声纹区分视频里的每位说话人，再用他们原来的音色合成目标语言配音；逐句合成，比只做字幕慢很多">
          <Checkbox checked={dubbed} onChange={(e) => setDubbed(e.target.checked)}>
            同时生成配音（区分说话人、克隆原音色）
          </Checkbox>
        </Form.Item>
      </Form>
      {existingVersion && (
        <Alert
          type="info"
          showIcon
          className="mb-3"
          message={`该课节已有${targetLabel}版本`}
          description="重新转换会覆盖这个版本的字幕/歌词，旧文件仍保留在文件管理里。"
        />
      )}
      <div className="text-xs text-gray-500 leading-relaxed">
        课节已有原文版本的字幕/歌词时直接翻译，没有则先做一次识别再翻译。勾选配音时会先做说话人
        分离，再为每位说话人克隆原音色逐句合成，最后按原时间轴混成音轨（视频同时生成换轨版本）。
        转换结果是课节的一个「语言版本」；整个过程在离线任务队列执行，可到「离线任务」页查看进度。
      </div>
    </Modal>
  );
}
