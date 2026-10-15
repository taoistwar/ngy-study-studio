import { useState } from "react";
import { Card, Typography, Avatar, Input, Button, message } from "antd";
import { SendOutlined, UserOutlined } from "@ant-design/icons";
import { aboutApi } from "@/services/api";

const { Title, Text, Paragraph } = Typography;
const { TextArea } = Input;

type ChatMessage = { role: "user" | "assistant"; content: string };

export default function About() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSend = async () => {
    const content = input.trim();
    if (!content || loading) return;
    setInput("");
    const userMsg: ChatMessage = { role: "user", content };
    setMessages((prev) => [...prev, userMsg]);
    setLoading(true);
    try {
      const nextMessages = [...messages, userMsg];
      const { reply } = await aboutApi.chat({
        messages: nextMessages.map((m) => ({ role: m.role, content: m.content })),
      });
      setMessages((prev) => [...prev, { role: "assistant", content: reply }]);
    } catch (e: unknown) {
      const errMsg = e instanceof Error ? e.message : "请求失败，请稍后重试";
      if (errMsg.includes("配置") || errMsg.includes("503")) {
        message.warning("请先在大模型管理中配置 LLM 后再使用数字分身对话");
      } else {
        message.error(errMsg);
      }
      setMessages((prev) => prev.slice(0, -1));
    } finally {
      setLoading(false);
    }
  };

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

      {/* 数字分身聊天区 */}
      <Card
        className="mt-8 shadow-sm border-slate-200"
        title={<span className="text-[#0f172a]">向我的数字分身提问</span>}
      >
        <div className="flex flex-col min-h-[280px]">
          <div className="flex-1 overflow-y-auto max-h-[320px] mb-4 space-y-4 pr-2">
            {messages.length === 0 && (
              <div className="text-center text-slate-400 py-8">
                <UserOutlined className="text-3xl mb-2 block" />
                <Text type="secondary">输入问题，和我的数字分身聊聊天</Text>
              </div>
            )}
            {messages.map((m, i) => (
              <div
                key={i}
                className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[85%] rounded-lg px-4 py-2 ${
                    m.role === "user"
                      ? "bg-[#1e3a5f] text-white"
                      : "bg-slate-100 text-slate-800"
                  }`}
                >
                  <Text className={m.role === "user" ? "!text-white" : ""}>
                    {m.content}
                  </Text>
                </div>
              </div>
            ))}
          </div>
          <div className="flex gap-2">
            <TextArea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPressEnter={(e) => {
                if (!e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder="输入你的问题..."
              autoSize={{ minRows: 2, maxRows: 4 }}
              disabled={loading}
              className="flex-1"
            />
            <Button
              type="primary"
              icon={<SendOutlined />}
              onClick={handleSend}
              loading={loading}
              className="bg-[#1e3a5f] hover:!bg-[#0f172a] self-end"
            >
              发送
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
