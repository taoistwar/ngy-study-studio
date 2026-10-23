import { Avatar, Card, Typography } from "antd";

const { Title, Paragraph, Link, Text } = Typography;

const profile = [
  { label: "主要在做", value: "大数据、AI 研发" },
  { label: "兴趣", value: "具身智能" },
  { label: "一个特点", value: "把复杂问题简单化" },
];

export default function About() {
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
        <Paragraph className="text-slate-600 text-base !mb-3">
          一个正在使用 VibeCoding 的程序员
        </Paragraph>
        <Text type="secondary" className="text-xs">
          Vibe Coding 练习：
          <Link href="https://www.vibevibe.cn/Basic/" target="_blank">
            https://www.vibevibe.cn/Basic/
          </Link>
        </Text>
      </div>

      {/* 个人信息区 */}
      <Card className="mt-8 shadow-card" title="关于我">
        <dl className="space-y-4">
          {profile.map((item) => (
            <div key={item.label}>
              <dt className="text-slate-500 text-xs font-medium mb-1">{item.label}</dt>
              <dd className="text-slate-700">{item.value}</dd>
            </div>
          ))}
        </dl>
      </Card>
    </div>
  );
}
