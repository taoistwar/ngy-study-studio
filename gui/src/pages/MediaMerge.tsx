import { useState, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button, Card, Table, message, Progress, Modal, Input, Select, Checkbox, Space, Tag, Tooltip, Badge } from 'antd'
import { HolderOutlined, DeleteOutlined, PlusOutlined, PlayCircleOutlined, StopOutlined, SearchOutlined, FileOutlined, FolderOpenOutlined, RightOutlined } from '@ant-design/icons'
import { fileApi, mergeApi, MergeRequest } from '../services/api'
import type { FileRecord } from '../types'

const { Option } = Select

interface SelectedFile extends FileRecord {
  order: number
}

interface MergeTask {
  taskId: string
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled'
  progress: number
  message: string
  outputFileId?: string
  output_file_id?: string  // API 返回 snake_case
}

const MERGE_PAGE_SIZE = 20

export default function MediaMerge() {
  const navigate = useNavigate()
  const [files, setFiles] = useState<FileRecord[]>([])
  const [filesTotal, setFilesTotal] = useState(0)
  const [filesPage, setFilesPage] = useState(1)
  const [filesLoading, setFilesLoading] = useState(false)
  const [selectedFiles, setSelectedFiles] = useState<SelectedFile[]>([])
  // 拖动排序时记录被拖动的行下标（null 表示当前没有拖动）
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [mergeTask, setMergeTask] = useState<MergeTask | null>(null)
  const [isMerging, setIsMerging] = useState(false)
  const [supportedFormats, setSupportedFormats] = useState<{ audio: string[]; video: string[] }>({ audio: [], video: [] })
  
  // 可选文件：搜索与类型过滤（合并时只能选一种：音频或视频；后端会排除歌词/字幕）
  const [searchKeyword, setSearchKeyword] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [mediaTypeFilter, setMediaTypeFilter] = useState<'audio' | 'video'>('video')
  
  // 合并选项
  const [outputFormat, setOutputFormat] = useState<string | undefined>()
  const [outputFilename, setOutputFilename] = useState('')
  const [reencode, setReencode] = useState(false)
  const [preserveQuality, setPreserveQuality] = useState(true)
  
  // 子文件/相关文件状态
  const [selectedParentFile, setSelectedParentFile] = useState<FileRecord | null>(null)
  const [childFiles, setChildFiles] = useState<FileRecord[]>([])
  const [childFilesLoading, setChildFilesLoading] = useState(false)
  const [relatedFiles, setRelatedFiles] = useState<FileRecord[]>([])
  const [relatedFilesLoading, setRelatedFilesLoading] = useState(false)

  // 获取文件列表（支持搜索、类型过滤、分页；类型过滤时后端会排除 .srt/.lrc）
  const fetchFiles = useCallback(async (page: number = 1) => {
    setFilesLoading(true)
    try {
      const response = await fileApi.getAllParents(page, MERGE_PAGE_SIZE, {
        search: searchKeyword.trim() || undefined,
        media_type: mediaTypeFilter,
      })
      setFiles(response.items)
      setFilesTotal(response.total)
      setFilesPage(page)
    } catch (error) {
      message.error('获取文件列表失败')
    } finally {
      setFilesLoading(false)
    }
  }, [searchKeyword, mediaTypeFilter])

  // 获取支持的格式
  const fetchSupportedFormats = useCallback(async () => {
    try {
      const formats = await mergeApi.getSupportedFormats()
      setSupportedFormats({
        audio: formats.audio.extensions,
        video: formats.video.extensions
      })
    } catch (error) {
      console.error('获取支持格式失败', error)
    }
  }, [])

  useEffect(() => {
    fetchFiles(1)
  }, [fetchFiles])

  // 切换媒体类型时，从已选列表中移除不匹配类型的文件
  useEffect(() => {
    setSelectedFiles(prev =>
      prev.filter(f => getFileType(f.original_filename) === mediaTypeFilter).map((f, i) => ({ ...f, order: i }))
    )
  }, [mediaTypeFilter])

  useEffect(() => {
    fetchSupportedFormats()
  }, [fetchSupportedFormats])

  // 获取子文件与相关文件（相关文件含派生产物如歌词/字幕/提取音频，后端会自动带上来源文件）
  const fetchParentRelations = useCallback(async (parentId: string) => {
    setChildFilesLoading(true)
    setRelatedFilesLoading(true)
    try {
      const [children, related] = await Promise.all([
        fileApi.getChildren(parentId, 'child'),
        fileApi.getChildren(parentId, 'related'),
      ])
      setChildFiles(children)
      setRelatedFiles(related)
    } catch (error) {
      console.error('获取子文件/相关文件失败', error)
      setChildFiles([])
      setRelatedFiles([])
    } finally {
      setChildFilesLoading(false)
      setRelatedFilesLoading(false)
    }
  }, [])

  // 点击原始文件，显示子文件与相关文件
  const handleSelectParentFile = async (file: FileRecord) => {
    if (selectedParentFile?.id === file.id) {
      setSelectedParentFile(null)
      setChildFiles([])
      setRelatedFiles([])
    } else {
      setSelectedParentFile(file)
      await fetchParentRelations(file.id)
    }
  }

  // 轮询合并进度
  useEffect(() => {
    if (!mergeTask?.taskId || !isMerging) return

    const interval = setInterval(async () => {
      try {
        const progress = await mergeApi.getProgress(mergeTask.taskId)
        setMergeTask(prev => prev ? { ...prev, ...progress } : null)

        if (progress.status === 'completed') {
          setIsMerging(false)
          message.success('合并完成！')
          clearInterval(interval)
        } else if (progress.status === 'failed') {
          setIsMerging(false)
          message.error(`合并失败: ${progress.error}`)
          clearInterval(interval)
        } else if (progress.status === 'cancelled') {
          setIsMerging(false)
          message.info('合并已取消')
          clearInterval(interval)
        }
      } catch (error) {
        console.error('获取进度失败', error)
      }
    }, 1000)

    return () => clearInterval(interval)
  }, [mergeTask?.taskId, isMerging])

  // 添加文件到合并列表
  const handleAddFile = (file: FileRecord) => {
    if (selectedFiles.find(f => f.id === file.id)) {
      message.warning('文件已在列表中')
      return
    }

    // 检查文件类型一致性
    if (selectedFiles.length > 0) {
      const firstFile = selectedFiles[0]
      const firstExt = firstFile.original_filename.split('.').pop()?.toLowerCase()
      const newExt = file.original_filename.split('.').pop()?.toLowerCase()
      
      const firstType = supportedFormats.audio.includes(`.${firstExt}`) ? 'audio' : 'video'
      const newType = supportedFormats.audio.includes(`.${newExt}`) ? 'audio' : 'video'
      
      if (firstType !== newType) {
        message.error('不能混合音频和视频文件')
        return
      }
    }

    setSelectedFiles([...selectedFiles, { ...file, order: selectedFiles.length }])
  }

  // 移除文件
  const handleRemoveFile = (index: number) => {
    const newFiles = selectedFiles.filter((_, i) => i !== index)
    setSelectedFiles(newFiles.map((f, i) => ({ ...f, order: i })))
  }

  // 拖动排序：把 from 位置的文件插到 to 位置，重新编号
  const handleReorderFiles = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0) return
    if (from >= selectedFiles.length || to >= selectedFiles.length) return
    const newFiles = [...selectedFiles]
    const [moved] = newFiles.splice(from, 1)
    newFiles.splice(to, 0, moved)
    setSelectedFiles(newFiles.map((f, i) => ({ ...f, order: i })))
  }

  // 开始合并
  const handleStartMerge = async () => {
    if (selectedFiles.length < 2) {
      message.error('请至少选择两个文件')
      return
    }

    // 验证文件
    setLoading(true)
    try {
      const fileIds = selectedFiles.map(f => f.id)
      const validation = await mergeApi.validateFiles(fileIds)
      
      if (!validation.valid) {
        message.error(validation.message)
        setLoading(false)
        return
      }

      // 构建请求
      const request: MergeRequest = {
        file_ids: fileIds,
        output_filename: outputFilename || undefined,
        reencode,
        preserve_quality: preserveQuality
      }

      if (outputFormat) {
        request.output_format = outputFormat
      }

      const response = await mergeApi.startMerge(request)
      
      if (response.success && response.task_id) {
        setMergeTask({
          taskId: response.task_id,
          status: 'pending',
          progress: 0,
          message: '等待开始...'
        })
        setIsMerging(true)
        message.success('合并任务已启动')
      } else {
        message.error(response.message)
      }
    } catch (error) {
      message.error('启动合并失败')
    } finally {
      setLoading(false)
    }
  }

  // 取消合并
  const handleCancelMerge = async () => {
    if (!mergeTask?.taskId) return
    
    try {
      await mergeApi.cancelMerge(mergeTask.taskId)
      message.info('已发送取消请求')
    } catch (error) {
      message.error('取消失败')
    }
  }

  // 清空列表
  const handleClear = () => {
    Modal.confirm({
      title: '确认清空',
      content: '确定要清空所有已选文件吗？',
      onOk: () => {
        setSelectedFiles([])
        setMergeTask(null)
        setIsMerging(false)
      }
    })
  }

  // 获取文件类型
  const getFileType = (filename: string): 'audio' | 'video' => {
    const ext = filename.split('.').pop()?.toLowerCase() || ''
    return supportedFormats.audio.includes(`.${ext}`) ? 'audio' : 'video'
  }

  // 列表展示用的类型标签：音视频之外还有歌词/字幕/文本，避免一律显示为「视频」
  const getFileTag = (filename: string): { text: string; color: string } => {
    const ext = filename.split('.').pop()?.toLowerCase() || ''
    if (supportedFormats.audio.includes(`.${ext}`)) return { text: '音频', color: 'blue' }
    if (supportedFormats.video.includes(`.${ext}`)) return { text: '视频', color: 'green' }
    if (ext === 'lrc') return { text: '歌词', color: 'purple' }
    if (['srt', 'vtt', 'ass'].includes(ext)) return { text: '字幕', color: 'orange' }
    return { text: '文本', color: 'default' }
  }

  // 只有音视频能参与合并，歌词/字幕/文本只能查看
  const isMergeableFile = (filename: string) => {
    const ext = filename.split('.').pop()?.toLowerCase() || ''
    return supportedFormats.audio.includes(`.${ext}`) || supportedFormats.video.includes(`.${ext}`)
  }

  // 文件名单元格：类型标签固定不收缩，名称单行省略并悬浮显示全名
  const renderNameCell = (text: string) => {
    const tag = getFileTag(text)
    return (
      <div className="flex items-center gap-1 min-w-0">
        <Tag color={tag.color} className="shrink-0" style={{ marginInlineEnd: 0 }}>
          {tag.text}
        </Tag>
        <Tooltip title={text}>
          <span className="truncate min-w-0 text-gray-600">{text}</span>
        </Tooltip>
      </div>
    )
  }

  // 表格列定义
  const fileColumns = [
    {
      title: '文件名',
      dataIndex: 'original_filename',
      key: 'name',
      render: (text: string, record: FileRecord) => (
        <div className="flex items-center gap-1 min-w-0">
          <Tag
            color={getFileType(text) === 'audio' ? 'blue' : 'green'}
            className="shrink-0"
            style={{ marginInlineEnd: 0 }}
          >
            {getFileType(text) === 'audio' ? '音频' : '视频'}
          </Tag>
          <Tooltip title={text}>
            <span
              className="truncate min-w-0 cursor-pointer hover:text-blue-600"
              onClick={() => handleSelectParentFile(record)}
            >
              {text}
            </span>
          </Tooltip>
          {record.children_count && record.children_count > 0 && (
            <Badge count={record.children_count} size="small" title="子文件数量" />
          )}
        </div>
      )
    },
    {
      title: '时长',
      dataIndex: 'duration',
      key: 'duration',
      width: 80,
      render: (duration: number) => duration ? `${Math.floor(duration / 60)}:${(duration % 60).toFixed(0).padStart(2, '0')}` : '-'
    },
    {
      title: '大小',
      dataIndex: 'file_size',
      key: 'size',
      width: 90,
      render: (size: number) => `${(size / 1024 / 1024).toFixed(2)} MB`
    },
    {
      title: '操作',
      key: 'action',
      width: 120,
      render: (_: unknown, record: FileRecord) => (
        <Space>
          <Tooltip title="查看子文件">
            <Button 
              size="small" 
              icon={<FolderOpenOutlined />}
              onClick={() => handleSelectParentFile(record)}
              type={selectedParentFile?.id === record.id ? 'primary' : 'default'}
            />
          </Tooltip>
          <Button 
            type="primary" 
            size="small" 
            icon={<PlusOutlined />}
            onClick={() => handleAddFile(record)}
            disabled={selectedFiles.find(f => f.id === record.id) !== undefined}
          >
            添加
          </Button>
        </Space>
      )
    }
  ]

  // 子文件表格列定义
  const childFileColumns = [
    {
      title: '文件名',
      dataIndex: 'original_filename',
      key: 'name',
      render: (text: string) => renderNameCell(text)
    },
    {
      title: '时长',
      dataIndex: 'duration',
      key: 'duration',
      width: 80,
      render: (duration: number) => duration ? `${Math.floor(duration / 60)}:${(duration % 60).toFixed(0).padStart(2, '0')}` : '-'
    },
    {
      title: '大小',
      dataIndex: 'file_size',
      key: 'size',
      width: 90,
      render: (size: number) => `${(size / 1024 / 1024).toFixed(2)} MB`
    },
    {
      title: '操作',
      key: 'action',
      width: 90,
      render: (_: unknown, record: FileRecord) => (
        <Button 
          type="primary" 
          size="small" 
          icon={<PlusOutlined />}
          onClick={() => handleAddFile(record)}
          disabled={selectedFiles.find(f => f.id === record.id) !== undefined}
        >
          添加
        </Button>
      )
    }
  ]

  // 相关文件表格列定义：歌词/字幕/文本只能查看，不能加入合并
  const relatedFileColumns = [
    {
      title: '文件名',
      dataIndex: 'original_filename',
      key: 'name',
      render: (text: string) => renderNameCell(text)
    },
    {
      title: '时长',
      dataIndex: 'duration',
      key: 'duration',
      width: 80,
      render: (duration: number) => duration ? `${Math.floor(duration / 60)}:${(duration % 60).toFixed(0).padStart(2, '0')}` : '-'
    },
    {
      title: '大小',
      dataIndex: 'file_size',
      key: 'size',
      width: 90,
      render: (size: number) => `${(size / 1024 / 1024).toFixed(2)} MB`
    },
    {
      title: '操作',
      key: 'action',
      width: 90,
      render: (_: unknown, record: FileRecord) => {
        if (!isMergeableFile(record.original_filename)) {
          return (
            <Tooltip title="歌词/字幕/文本文件不能参与合并">
              <span className="text-xs text-gray-400">不可合并</span>
            </Tooltip>
          )
        }
        return (
          <Button 
            type="primary" 
            size="small" 
            icon={<PlusOutlined />}
            onClick={() => handleAddFile(record)}
            disabled={selectedFiles.find(f => f.id === record.id) !== undefined}
          >
            添加
          </Button>
        )
      }
    }
  ]

  const selectedColumns = [
    {
      title: (
        <Tooltip title="拖动行可调整顺序">
          <span>顺序</span>
        </Tooltip>
      ),
      dataIndex: 'order',
      key: 'order',
      width: 72,
      render: (order: number) => (
        <span className="inline-flex items-center gap-1 text-gray-500">
          <HolderOutlined />
          {order + 1}
        </span>
      )
    },
    {
      title: '文件名',
      dataIndex: 'original_filename',
      key: 'name',
      render: (text: string) => (
        <Tooltip title={text}>
          <Tag
            color={getFileType(text) === 'audio' ? 'blue' : 'green'}
            style={{
              marginInlineEnd: 0,
              maxWidth: '100%',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {text}
          </Tag>
        </Tooltip>
      )
    },
    {
      title: '时长',
      dataIndex: 'duration',
      key: 'duration',
      width: 80,
      render: (duration: number) => duration ? `${Math.floor(duration / 60)}:${(duration % 60).toFixed(0).padStart(2, '0')}` : '-'
    },
    {
      title: '操作',
      key: 'action',
      width: 70,
      render: (_: unknown, _record: SelectedFile, index: number) => (
        <Tooltip title="移除">
          <Button 
            size="small" 
            danger
            icon={<DeleteOutlined />}
            onClick={() => handleRemoveFile(index)}
          />
        </Tooltip>
      )
    }
  ]

  // 获取可用的输出格式
  const getAvailableFormats = () => {
    if (selectedFiles.length === 0) return []
    const firstFile = selectedFiles[0]
    const type = getFileType(firstFile.original_filename)
    return type === 'audio' ? supportedFormats.audio : supportedFormats.video
  }

  return (
    <div className="p-6">
      <h1 className="text-2xl font-bold mb-6">媒体文件合并</h1>
      
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* 左侧：文件列表 */}
        <div className="space-y-4">
          <Card
            title="可选文件（原始文件）"
            className="flex flex-col"
            style={{ minHeight: 300 }}
          >
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <Input.Search
                placeholder="按文件名搜索"
                allowClear
                value={searchInput}
                onChange={e => setSearchInput(e.target.value)}
                onSearch={v => setSearchKeyword(v)}
                style={{ width: 200 }}
                enterButton={<Button type="primary" icon={<SearchOutlined />}>搜索</Button>}
              />
              <Select
                value={mediaTypeFilter}
                onChange={v => setMediaTypeFilter(v)}
                style={{ width: 100 }}
                options={[
                  { value: 'audio', label: '仅音频' },
                  { value: 'video', label: '仅视频' },
                ]}
              />
            </div>
            <div className="flex-1 min-h-0 overflow-hidden">
              <Table
                dataSource={files}
                columns={fileColumns}
                rowKey="id"
                size="small"
                tableLayout="fixed"
                loading={filesLoading}
                scroll={{ y: 200 }}
                pagination={{
                  current: filesPage,
                  pageSize: MERGE_PAGE_SIZE,
                  total: filesTotal,
                  showSizeChanger: false,
                  showTotal: (t) => `共 ${t} 条`,
                  onChange: (p) => fetchFiles(p),
                }}
                onRow={(record) => ({
                  onClick: () => handleSelectParentFile(record),
                  className: selectedParentFile?.id === record.id ? 'bg-blue-50' : 'cursor-pointer',
                })}
              />
            </div>
          </Card>

          {/* 子文件列表 */}
          {selectedParentFile && (
            <Card
              title={
                <Space>
                  <RightOutlined />
                  <span>子文件 ({childFiles.length})</span>
                  <Tooltip title={selectedParentFile.original_filename}>
                    <Tag
                      color="blue"
                      style={{
                        marginInlineEnd: 0,
                        maxWidth: 240,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {selectedParentFile.original_filename}
                    </Tag>
                  </Tooltip>
                </Space>
              }
              className="flex flex-col"
              style={{ minHeight: 200 }}
              extra={
                <Button size="small" onClick={() => { setSelectedParentFile(null); setChildFiles([]); setRelatedFiles([]) }}>
                  关闭
                </Button>
              }
            >
              <div className="flex-1 min-h-0 overflow-hidden">
                <Table
                  dataSource={childFiles}
                  columns={childFileColumns}
                  rowKey="id"
                  size="small"
                  tableLayout="fixed"
                  loading={childFilesLoading}
                  scroll={{ y: 120 }}
                  pagination={false}
                  locale={{ emptyText: '该文件没有子文件' }}
                />
              </div>
            </Card>
          )}

          {/* 相关文件列表（同源派生：提取音频、歌词、字幕、译文等） */}
          {selectedParentFile && (
            <Card
              title={
                <Space>
                  <RightOutlined />
                  <span>相关文件 ({relatedFiles.length})</span>
                </Space>
              }
              className="flex flex-col"
              style={{ minHeight: 180 }}
            >
              <div className="flex-1 min-h-0 overflow-hidden">
                <Table
                  dataSource={relatedFiles}
                  columns={relatedFileColumns}
                  rowKey="id"
                  size="small"
                  tableLayout="fixed"
                  loading={relatedFilesLoading}
                  scroll={{ y: 120 }}
                  pagination={false}
                  locale={{ emptyText: '该文件没有相关文件' }}
                />
              </div>
            </Card>
          )}
        </div>

        {/* 右侧：已选文件和合并控制 */}
        <div className="space-y-4">
          <Card 
            title={`已选文件 (${selectedFiles.length})`}
            className="h-[400px] flex flex-col"
            extra={
              <Button danger size="small" onClick={handleClear} disabled={selectedFiles.length === 0}>
                清空
              </Button>
            }
          >
            <Table
              dataSource={selectedFiles}
              columns={selectedColumns}
              rowKey="id"
              size="small"
              tableLayout="fixed"
              scroll={{ y: 250 }}
              pagination={false}
              locale={{ emptyText: '请从左侧添加文件' }}
              // 原生 HTML5 拖拽排序：拖动行到目标行位置插入，顺序即合并顺序
              onRow={(_record, index) => {
                const rowIndex = index ?? -1
                return {
                  draggable: true,
                  style: {
                    cursor: 'move',
                    opacity: dragIndex === rowIndex ? 0.4 : 1,
                  },
                  onDragStart: () => setDragIndex(rowIndex),
                  onDragOver: (e) => e.preventDefault(),
                  onDrop: (e) => {
                    e.preventDefault()
                    if (dragIndex !== null) handleReorderFiles(dragIndex, rowIndex)
                    setDragIndex(null)
                  },
                  onDragEnd: () => setDragIndex(null),
                }
              }}
            />
          </Card>

          {/* 合并选项 */}
          <Card title="合并选项" className="h-[180px]">
            <div className="space-y-3">
              <div className="flex items-center gap-4">
                <span>输出格式:</span>
                <Select
                  style={{ width: 150 }}
                  placeholder="默认（与输入相同）"
                  value={outputFormat}
                  onChange={setOutputFormat}
                  allowClear
                >
                  {getAvailableFormats().map(format => (
                    <Option key={format} value={format.replace('.', '')}>
                      {format.toUpperCase()}
                    </Option>
                  ))}
                </Select>
                
                <span>文件名:</span>
                <Input
                  style={{ width: 150 }}
                  placeholder="merged"
                  value={outputFilename}
                  onChange={e => setOutputFilename(e.target.value)}
                />
              </div>
              
              <div className="flex items-center gap-4">
                <Checkbox checked={reencode} onChange={e => setReencode(e.target.checked)}>
                  重新编码（处理不同格式/分辨率）
                </Checkbox>
                <Checkbox checked={preserveQuality} onChange={e => setPreserveQuality(e.target.checked)}>
                  保持原始质量
                </Checkbox>
              </div>
            </div>
          </Card>

          {/* 合并控制 */}
          <Card>
            <div className="space-y-4">
              {mergeTask && (
                <div>
                  <div className="flex justify-between mb-2">
                    <span>{mergeTask.message}</span>
                    <span>{mergeTask.progress}%</span>
                  </div>
                  <Progress 
                    percent={mergeTask.progress} 
                    status={mergeTask.status === 'failed' ? 'exception' : mergeTask.status === 'completed' ? 'success' : 'active'}
                  />
                </div>
              )}

              {/* 合并成功：显示结果并链接到合并后的文件 */}
              {mergeTask?.status === 'completed' && (mergeTask.outputFileId ?? mergeTask.output_file_id) && (
                <div className="rounded border border-green-200 bg-green-50 px-3 py-2">
                  <span className="text-green-800 font-medium">合并结果：</span>
                  <Button
                    type="link"
                    icon={<FileOutlined />}
                    className="p-0 h-auto text-green-700 font-medium"
                    onClick={() => navigate(`/files/${mergeTask.outputFileId ?? mergeTask.output_file_id}`)}
                  >
                    查看合并后的文件
                  </Button>
                </div>
              )}
              
              <div className="flex gap-4">
                <Button
                  type="primary"
                  size="large"
                  icon={<PlayCircleOutlined />}
                  onClick={handleStartMerge}
                  loading={loading}
                  disabled={isMerging || selectedFiles.length < 2}
                  className="flex-1"
                >
                  开始合并
                </Button>
                
                {isMerging && (
                  <Button
                    danger
                    size="large"
                    icon={<StopOutlined />}
                    onClick={handleCancelMerge}
                  >
                    取消
                  </Button>
                )}
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  )
}
