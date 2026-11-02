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
import { useI18n } from '@/i18n'

const { Title, Paragraph } = Typography

const features = [
  {
    key: 'offline',
    icon: <AudioOutlined />,
    color: '#2563eb',
    tint: 'rgba(37, 99, 235, 0.12)',
    path: '/offline',
  },
  {
    key: 'tts',
    icon: <CustomerServiceOutlined />,
    color: '#0d9488',
    tint: 'rgba(13, 148, 136, 0.12)',
    path: '/offline-tts',
  },
  {
    key: 'realtime',
    icon: <SoundOutlined />,
    color: '#16a34a',
    tint: 'rgba(22, 163, 74, 0.12)',
    path: '/realtime',
  },
  {
    key: 'streaming',
    icon: <ThunderboltOutlined />,
    color: '#0891b2',
    tint: 'rgba(8, 145, 178, 0.12)',
    path: '/streaming',
  },
  {
    key: 'history',
    icon: <HistoryOutlined />,
    color: '#ea580c',
    tint: 'rgba(234, 88, 12, 0.12)',
    path: '/history',
  },
  {
    key: 'files',
    icon: <FolderOutlined />,
    color: '#7c3aed',
    tint: 'rgba(124, 58, 237, 0.12)',
    path: '/files',
  },
]

export default function Home() {
  const navigate = useNavigate()
  const { t } = useI18n()

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <section className="hero">
        <div className="hero-content">
          <span className="hero-badge">
            <span className="hero-dot" />
            {t('home.badge')}
          </span>
          <h1 className="hero-title">
            {t('home.titleLine1')}
            <br />
            {t('home.titleLine2')}
          </h1>
          <Paragraph className="hero-desc">{t('home.desc')}</Paragraph>
          <Space size={12} wrap>
            <Button type="primary" size="large" onClick={() => navigate('/offline')}>
              {t('home.startAsr')}
            </Button>
            <Button size="large" icon={<BookOutlined />} onClick={() => navigate('/courses')}>
              {t('home.browseCourses')}
            </Button>
            <Button
              type="text"
              size="large"
              icon={<AppstoreOutlined />}
              onClick={() => navigate('/offline-tasks')}
            >
              {t('home.offlineTasks')}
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
                  {t(`home.feature.${feature.key}.title`)}
                </Title>
              </div>
              <Paragraph className="!mb-0 !mt-3 text-gray-500 text-[13px] leading-relaxed">
                {t(`home.feature.${feature.key}.desc`)}
              </Paragraph>
              <span className="feature-link">
                {t('home.enter')}
                <ArrowRightOutlined />
              </span>
            </Card>
          </Col>
        ))}
      </Row>

      <Card title={t('home.guide')} className="shadow-card">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-3">
          {[1, 2, 3, 4, 5, 6].map((index) => (
            <div key={index} className="flex items-start gap-3">
              <span className="tip-index">{index}</span>
              <span className="text-gray-600 text-[13px] leading-6">{t(`home.tip${index}`)}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  )
}
