import { Avatar, Card, Typography } from "antd";
import { useI18n } from "@/i18n";

const { Title, Paragraph, Link, Text } = Typography;

const PROFILE_ITEMS = [
  { labelKey: "about.role", valueKey: "about.roleValue" },
  { labelKey: "about.interest", valueKey: "about.interestValue" },
  { labelKey: "about.trait", valueKey: "about.traitValue" },
];

export default function About() {
  const { t } = useI18n();

  return (
    <div className="max-w-3xl mx-auto">
      {/* 顶部：头像 + 名字 + 一句话介绍 */}
      <div className="flex flex-col items-center text-center pt-4 pb-8 border-b border-slate-200">
        <Avatar
          size={84}
          className="mb-4 text-2xl"
          style={{
            background: "linear-gradient(135deg, #2563eb 0%, #06b6d4 100%)",
            color: "#fff",
          }}
        >
          宁
        </Avatar>
        <Title level={2} className="!mb-1">
          宁贯一
        </Title>
        <Paragraph className="text-slate-600 text-base !mb-3">{t("about.tagline")}</Paragraph>
        <Text type="secondary" className="text-xs">
          {t("about.vibeCoding")}
          <Link href="https://www.vibevibe.cn/Basic/" target="_blank">
            https://www.vibevibe.cn/Basic/
          </Link>
        </Text>
      </div>

      {/* 个人信息区 */}
      <Card className="mt-8 shadow-card" title={t("about.aboutMe")}>
        <dl className="space-y-4">
          {PROFILE_ITEMS.map((item) => (
            <div key={item.labelKey}>
              <dt className="text-slate-500 text-xs font-medium mb-1">{t(item.labelKey)}</dt>
              <dd className="text-slate-700">{t(item.valueKey)}</dd>
            </div>
          ))}
        </dl>
      </Card>
    </div>
  );
}
