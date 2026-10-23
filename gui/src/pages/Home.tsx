import { Button, Card, Col, Row, Space, Typography } from 'antd'
import {
  AudioOutlined,
  SoundOutlined,
  ThunderboltOutlined,
  CustomerServiceOutlined,
  HistoryOutlined,
  FolderOutlined,
  ArrowRightOutlined,
  BookOutlined,
  AppstoreOutlined,
} from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'

const { Title, Paragraph } = Typography

const features = [
  {
    key: 'offline',
    title: '离线识别',
    description: '上传音频文件进行语音识别，支持多种音频格式',
    icon: <AudioOutlined />,
    color: '#2563eb',
    tint: 'rgba(37, 99, 235, 0.12)',
    path: '/offline',
  },
  {
    key: 'offline-tts',
    title: '离线合成',
    description: '文本转语音，多种预设音色，生成音频纳入文件管理',
    icon: <CustomerServiceOutlined />,
    color: '#0d9488',
    tint: 'rgba(13, 148, 136, 0.12)',
    path: '/offline-tts',
  },
  {
    key: 'realtime',
    title: '录音识别',
    description: '用麦克风录制语音，再对录音文件进行识别',
    icon: <SoundOutlined />,
    color: '#16a34a',
    tint: 'rgba(22, 163, 74, 0.12)',
    path: '/realtime',
  },
  {
    key: 'streaming',
    title: '流式识别',
    description: '麦克风流式识别，边说边出文字',
    icon: <ThunderboltOutlined />,
    color: '#0891b2',
    tint: 'rgba(8, 145, 178, 0.12)',
    path: '/streaming',
  },
  {
    key: 'history',
    title: '识别记录',
    description: '查看和管理所有识别记录，支持搜索和音频播放',
    icon: <HistoryOutlined />,
    color: '#ea580c',
    tint: 'rgba(234, 88, 12, 0.12)',
    path: '/history',
  },
  {
    key: 'files',
    title: '文件管理',
    description: '管理上传的音频文件，支持拆分和格式转换',
    icon: <FolderOutlined />,
    color: '#7c3aed',
    tint: 'rgba(124, 58, 237, 0.12)',
    path: '/files',
  },
]

const tips = [
  '离线识别：上传音频文件，系统将自动进行语音识别',
  '离线合成：输入文本、选择音色，生成语音并纳入文件管理',
  '录音识别：点击开始录制，录完后系统识别录音文件',
  '流式识别：点击开始，说话时文字实时出现（首次需加载引擎）',
  '文件管理：可以拆分长音频、转换音频格式',
  '识别记录：查看所有识别结果，支持搜索、下载和音频播放',
]

export default function Home() {
  const navigate = useNavigate()

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <section className="hero">
        <div className="hero-content">
          <span className="hero-badge">
            <span className="hero-dot" />
            本地推理 · 数据不外传
          </span>
          <h1 className="hero-title">
            把音频与视频
            <br />
            变成可编辑的知识
          </h1>
          <Paragraph className="hero-desc">
            基于 Qwen3-ASR 的语音转文字系统，串起识别、翻译、配音、字幕与课程管理，全部在本地完成。
          </Paragraph>
          <Space size={12} wrap>
            <Button type="primary" size="large" onClick={() => navigate('/offline')}>
              开始识别
            </Button>
            <Button size="large" icon={<BookOutlined />} onClick={() => navigate('/courses')}>
              浏览课程
            </Button>
            <Button
              type="text"
              size="large"
              icon={<AppstoreOutlined />}
              onClick={() => navigate('/offline-tasks')}
            >
              离线任务
            </Button>
          </Space>
        </div>
        <div className="hero-art" aria-hidden="true">
          {[38, 62, 44, 80, 56, 96, 68, 40, 84, 52, 72, 34, 58, 90, 46, 66].map((height, index) => (
            <span
              key={index}
              className="hero-bar"
              style={{ height: `${height}%`, animationDelay: `${index * 0.09}s` }}
            />
          ))}
        </div>
      </section>

      <Row gutter={[16, 16]}>
        {features.map((feature) => (
          <Col key={feature.key} xs={24} sm={12} lg={8}>
            <Card
              hoverable
              className="h-full feature-card"
              onClick={() => navigate(feature.path)}
              styles={{ body: { padding: 20 } }}
            >
              <div className="feature-head">
                <span
                  className="feature-icon"
                  style={{ color: feature.color, background: feature.tint }}
                >
                  {feature.icon}
                </span>
                <Title level={5} className="!mb-0 !mt-0">
                  {feature.title}
                </Title>
              </div>
              <Paragraph className="!mb-0 !mt-3 text-gray-500 text-[13px] leading-relaxed">
                {feature.description}
              </Paragraph>
              <span className="feature-link">
                进入
                <ArrowRightOutlined />
              </span>
            </Card>
          </Col>
        ))}
      </Row>

      <Card title="使用说明" className="shadow-card">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-3">
          {tips.map((tip, index) => (
            <div key={tip} className="flex items-start gap-3">
              <span className="tip-index">{index + 1}</span>
              <span className="text-gray-600 text-[13px] leading-6">{tip}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  )
}
