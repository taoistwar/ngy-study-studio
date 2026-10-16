import { Card, Typography, Row, Col, Button } from 'antd'
import {
  AudioOutlined,
  SoundOutlined,
  ThunderboltOutlined,
  CustomerServiceOutlined,
  HistoryOutlined,
  FolderOutlined,
} from '@ant-design/icons'
import { useNavigate } from 'react-router-dom'

const { Title, Paragraph } = Typography

const features = [
  {
    key: 'offline',
    title: '离线识别',
    description: '上传音频文件进行语音识别，支持多种音频格式',
    icon: <AudioOutlined className="text-4xl text-blue-500" />,
    path: '/offline',
  },
  {
    key: 'offline-tts',
    title: '离线 TTS',
    description: '文本转语音，多种预设音色，生成音频纳入文件管理',
    icon: <CustomerServiceOutlined className="text-4xl text-teal-500" />,
    path: '/offline-tts',
  },
  {
    key: 'realtime',
    title: '录音识别',
    description: '用麦克风录制语音，再对录音文件进行识别',
    icon: <SoundOutlined className="text-4xl text-green-500" />,
    path: '/realtime',
  },
  {
    key: 'streaming',
    title: '流式识别',
    description: '麦克风流式识别，边说边出文字',
    icon: <ThunderboltOutlined className="text-4xl text-cyan-500" />,
    path: '/streaming',
  },
  {
    key: 'history',
    title: '识别记录',
    description: '查看和管理所有识别记录，支持搜索和音频播放',
    icon: <HistoryOutlined className="text-4xl text-orange-500" />,
    path: '/history',
  },
  {
    key: 'files',
    title: '文件管理',
    description: '管理上传的音频文件，支持拆分和格式转换',
    icon: <FolderOutlined className="text-4xl text-purple-500" />,
    path: '/files',
  },
]

export default function Home() {
  const navigate = useNavigate()

  return (
    <div className="max-w-5xl mx-auto">
      <div className="text-center mb-12">
        <Title level={2}>语音识别应用</Title>
        <Paragraph className="text-lg text-gray-500">
          基于 Qwen3-ASR 模型的语音转文字系统
        </Paragraph>
      </div>

      <Row gutter={[24, 24]}>
        {features.map((feature) => (
          <Col key={feature.key} xs={24} sm={12}>
            <Card
              hoverable
              className="h-full"
              onClick={() => navigate(feature.path)}
            >
              <div className="text-center">
                <div className="mb-4">{feature.icon}</div>
                <Title level={4}>{feature.title}</Title>
                <Paragraph className="text-gray-500">
                  {feature.description}
                </Paragraph>
                <Button type="primary">进入</Button>
              </div>
            </Card>
          </Col>
        ))}
      </Row>

      <Card className="mt-8">
        <Title level={4}>使用说明</Title>
        <ul className="list-disc list-inside text-gray-600 space-y-2">
          <li>离线识别：上传音频文件，系统将自动进行语音识别</li>
          <li>离线 TTS：输入文本、选择音色，生成语音并纳入文件管理</li>
          <li>录音识别：点击开始录制，录完后系统识别录音文件</li>
          <li>流式识别：点击开始，说话时文字实时出现（首次需加载引擎）</li>
          <li>文件管理：可以拆分长音频、转换音频格式</li>
          <li>识别记录：查看所有识别结果，支持搜索、下载和音频播放</li>
        </ul>
      </Card>
    </div>
  )
}
