import { useEffect } from "react";
import { Form, Input, Modal } from "antd";

interface FolderNameModalProps {
  open: boolean;
  title: string;
  /** 打开时填入的名称，重命名用 */
  initialName?: string;
  onCancel: () => void;
  /** 校验通过后把名称交给调用方，由页面负责请求与刷新 */
  onConfirm: (name: string) => void | Promise<void>;
}

/** 新建 / 重命名文件夹共用的名称输入弹窗。 */
export function FolderNameModal({
  open,
  title,
  initialName = "",
  onCancel,
  onConfirm,
}: FolderNameModalProps) {
  const [form] = Form.useForm<{ name: string }>();

  useEffect(() => {
    if (!open) return;
    form.setFieldsValue({ name: initialName });
  }, [open, initialName, form]);

  const handleOk = async () => {
    const values = await form.validateFields();
    await onConfirm(values.name.trim());
    form.resetFields();
  };

  return (
    <Modal
      title={title}
      open={open}
      onOk={() => void handleOk()}
      onCancel={() => {
        form.resetFields();
        onCancel();
      }}
    >
      <Form form={form} layout="vertical">
        <Form.Item
          name="name"
          label="文件夹名称"
          rules={[{ required: true, message: "请输入文件夹名称" }]}
        >
          <Input placeholder="请输入文件夹名称" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
