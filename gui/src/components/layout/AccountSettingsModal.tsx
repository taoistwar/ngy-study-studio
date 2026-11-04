import { useEffect, useState } from 'react'
import { Form, Input, Modal, Select, message } from 'antd'
import { authApi } from '@/services/api'
import { useAuthStore } from '@/stores'
import {
  UI_LANGUAGE_OPTIONS,
  localeToAccountLanguage,
  normalizeLocale,
  useI18n,
  type LocaleCode,
} from '@/i18n'

interface ProfileFormValues {
  display_name: string
  default_language: LocaleCode
  old_password?: string
  new_password?: string
}

const LOCALE_OPTIONS = UI_LANGUAGE_OPTIONS.map((item) => ({
  value: item.value,
  label: item.label,
}))

interface AccountSettingsModalProps {
  open: boolean
  onClose: () => void
}

/** 顶栏账号设置：改显示名、界面默认语言、密码。 */
export default function AccountSettingsModal({ open, onClose }: AccountSettingsModalProps) {
  const { t } = useI18n()
  const user = useAuthStore((s) => s.user)
  const [form] = Form.useForm<ProfileFormValues>()
  const [saving, setSaving] = useState(false)

  // 每次打开都按当前账号信息重置表单，避免残留上次输入
  useEffect(() => {
    if (!open) return
    form.setFieldsValue({
      display_name: user?.display_name ?? '',
      default_language: normalizeLocale(user?.default_language),
      old_password: '',
      new_password: '',
    })
  }, [open, user, form])

  const handleSave = async () => {
    const values = await form.validateFields()
    setSaving(true)
    try {
      if (values.new_password) {
        const res = await authApi.changePassword(values.old_password ?? '', values.new_password)
        useAuthStore.getState().applySession(res.token, res.user)
        message.success(t('auth.passwordChanged'))
      }
      const updated = await authApi.updateProfile({
        display_name: values.display_name,
        default_language: localeToAccountLanguage(values.default_language),
      })
      useAuthStore.getState().setUser(updated)
      message.success(t('auth.profileSaved'))
      onClose()
    } catch (e) {
      message.error(e instanceof Error ? e.message : t('common.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={t('auth.accountSettings')}
      open={open}
      onCancel={onClose}
      onOk={handleSave}
      confirmLoading={saving}
      okText={t('common.save')}
      cancelText={t('common.cancel')}
      forceRender
    >
      <Form form={form} layout="vertical">
        <Form.Item
          name="display_name"
          label={t('auth.displayName')}
          rules={[{ required: true, message: t('auth.displayNameRequired') }]}
        >
          <Input placeholder={t('auth.displayNamePlaceholder')} />
        </Form.Item>
        <Form.Item
          name="default_language"
          label={t('auth.defaultLanguage')}
          extra={t('auth.defaultLanguageExtra')}
        >
          <Select options={LOCALE_OPTIONS} />
        </Form.Item>
        <Form.Item name="old_password" label={t('auth.oldPassword')} extra={t('auth.oldPasswordExtra')}>
          <Input.Password placeholder={t('auth.oldPassword')} autoComplete="current-password" />
        </Form.Item>
        <Form.Item
          name="new_password"
          label={t('auth.newPassword')}
          rules={[{ min: 6, message: t('auth.newPasswordMin') }]}
        >
          <Input.Password
            placeholder={t('auth.newPasswordPlaceholder')}
            autoComplete="new-password"
          />
        </Form.Item>
      </Form>
    </Modal>
  )
}
