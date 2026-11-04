import { Form, Input, Modal, Select } from "antd";
import type { FormInstance } from "antd";

interface ChapterFormModalProps {
  open: boolean;
  /** 有编辑对象时标题显示「编辑章节」 */
  editing: boolean;
  form: FormInstance;
  chapterOptions: { value: string; label: string }[];
  submitting: boolean;
  onCancel: () => void;
  onSubmit: () => void;
}

/** 新建/编辑章节：父章节 + 章节名称。 */
export function ChapterFormModal(props: ChapterFormModalProps) {
  const { open, editing, form, chapterOptions, submitting, onCancel, onSubmit } = props;

  return (
    <Modal
      title={editing ? "编辑章节" : "新建章节"}
      open={open}
      onCancel={onCancel}
      onOk={onSubmit}
      confirmLoading={submitting}
      destroyOnHidden
    >
      <Form form={form} layout="vertical">
        <Form.Item name="parent_id" label="父章节" extra="清空即移到根层级">
          <Select allowClear options={chapterOptions} placeholder="不选为根章节" />
        </Form.Item>
        <Form.Item
          name="name"
          label="章节名称"
          rules={[{ required: true, whitespace: true, message: "请输入章节名称" }]}
        >
          <Input maxLength={100} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
