import { Card, Typography, Avatar } from "antd";

const { Title, Paragraph } = Typography;

export default function About() {
  return (
    <div className="max-w-3xl mx-auto px-4 md:px-6 pb-8">
      <div>Vibe Coding 练习：https://www.vibevibe.cn/Basic/</div>
      {/* 顶部：头像 + 名字 + 一句话介绍 */}
      <div className="flex flex-col items-center text-center pt-6 pb-8 border-b border-slate-200">
        <Avatar
          size={80}
          className="mb-4 text-2xl"
          style={{ backgroundColor: "#1e3a5f", color: "#fff" }}
        >
          宁
        </Avatar>
        <Title level={2} className="!mb-1 !text-[#0f172a]">
          宁贯一
        </Title>
        <Paragraph className="text-slate-600 text-base m-0">
          一个正在使用 VibeCoding 的程序员
        </Paragraph>
      </div>

      {/* 个人信息区 */}
      <Card
        className="mt-8 shadow-sm border-slate-200"
        title={<span className="text-[#0f172a]">关于我</span>}
      >
        <dl className="space-y-3 text-slate-700">
          <div>
            <dt className="text-slate-500 text-sm font-medium">主要在做</dt>
            <dd className="mt-0.5">大数据、AI 研发</dd>
          </div>
          <div>
            <dt className="text-slate-500 text-sm font-medium">兴趣</dt>
            <dd className="mt-0.5">具身智能</dd>
          </div>
          <div>
            <dt className="text-slate-500 text-sm font-medium">一个特点</dt>
            <dd className="mt-0.5">把复杂问题简单化</dd>
          </div>
        </dl>
      </Card>
    </div>
  );
}
