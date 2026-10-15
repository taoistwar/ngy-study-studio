import { useState, useEffect, useMemo } from "react";
import {
  Card,
  Input,
  Typography,
  List,
  Breadcrumb,
  Button,
  Space,
  Empty,
  Spin,
  Divider,
  Tabs,
  Collapse,
  Tag,
  message,
} from "antd";
import {
  SearchOutlined,
  HomeOutlined,
  BookOutlined,
  QuestionCircleOutlined,
  OrderedListOutlined,
  LeftOutlined,
  RightOutlined,
  FileTextOutlined,
  FolderOutlined,
} from "@ant-design/icons";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { helpApi, type HelpDocItem, type HelpDocContent, type GlossaryItem, type FAQItem, type DocTreeNode } from "@/services/api";

const { Title, Text, Paragraph } = Typography;
const { Search } = Input;
const { Panel } = Collapse;

// Custom link renderer to convert markdown links to frontend routes
const LinkRenderer = ({ href, children }: { href?: string; children?: React.ReactNode }) => {
  if (!href) return <>{children}</>;
  
  // Convert markdown path to frontend hash route
  const convertToHashRoute = (path: string): string => {
    // Already a hash route or external link
    if (path.startsWith('#') || path.startsWith('http://') || path.startsWith('https://')) {
      return path;
    }
    
    // Remove .md extension and convert to hash route
    const cleanPath = path.replace(/\.md$/, '');
    return `#/help/${cleanPath}`;
  };
  
  const convertedHref = convertToHashRoute(href);
  
  return (
    <a 
      href={convertedHref} 
      onClick={(e) => {
        // Only handle internal hash routes
        if (convertedHref.startsWith('#/help/')) {
          e.preventDefault();
          // Extract doc ID from the path and load it
          const docId = convertedHref.replace('#/help/', '');
          // Trigger document loading via custom event
          window.dispatchEvent(new CustomEvent('loadHelpDoc', { detail: docId }));
        }
      }}
    >
      {children}
    </a>
  );
};

export default function HelpCenter() {
  const [loading, setLoading] = useState(false);
  const [docTree, setDocTree] = useState<DocTreeNode | null>(null);
  const [currentDoc, setCurrentDoc] = useState<HelpDocContent | null>(null);
  const [searchResults, setSearchResults] = useState<HelpDocItem[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearching, setIsSearching] = useState(false);
  const [glossaryItems, setGlossaryItems] = useState<GlossaryItem[]>([]);
  const [faqItems, setFaqItems] = useState<FAQItem[]>([]);
  const [activeTab, setActiveTab] = useState("docs");

  // Load document tree on mount
  useEffect(() => {
    loadDocTree();
    loadGlossary();
    loadFAQ();
    
    // Listen for document load events from markdown links
    const handleLoadDoc = (event: Event) => {
      const customEvent = event as CustomEvent<string>;
      handleDocClick(customEvent.detail);
    };
    
    window.addEventListener('loadHelpDoc', handleLoadDoc);
    return () => window.removeEventListener('loadHelpDoc', handleLoadDoc);
  }, []);

  const loadDocTree = async () => {
    try {
      const tree = await helpApi.getDocTree();
      setDocTree(tree);
    } catch (error) {
      console.error("Failed to load doc tree:", error);
    }
  };

  const loadGlossary = async () => {
    try {
      const result = await helpApi.getGlossary();
      setGlossaryItems(result.items);
    } catch (error) {
      console.error("Failed to load glossary:", error);
    }
  };

  const loadFAQ = async () => {
    try {
      const result = await helpApi.getFAQ();
      setFaqItems(result.items);
    } catch (error) {
      console.error("Failed to load FAQ:", error);
    }
  };

  const handleDocClick = async (docId: string) => {
    setLoading(true);
    try {
      const doc = await helpApi.getDoc(docId);
      setCurrentDoc(doc);
      setSearchResults([]);
      setSearchQuery("");
      setActiveTab("docs");
    } catch (error) {
      message.error("加载文档失败");
    } finally {
      setLoading(false);
    }
  };

  const handleSearch = async (query: string) => {
    if (!query.trim()) {
      setSearchResults([]);
      return;
    }

    setIsSearching(true);
    try {
      const result = await helpApi.search(query);
      setSearchResults(result.items);
      setSearchQuery(query);
    } catch (error) {
      message.error("搜索失败");
    } finally {
      setIsSearching(false);
    }
  };

  const handleBackToList = () => {
    setCurrentDoc(null);
    setSearchResults([]);
    setSearchQuery("");
  };

  // Render document tree navigation
  const renderDocTree = (node: DocTreeNode, level: number = 0): React.ReactNode => {
    if (!node.children || node.children.length === 0) {
      return (
        <Button
          type="text"
          icon={level === 0 ? <FileTextOutlined /> : null}
          onClick={() => handleDocClick(node.id)}
          className={`w-full text-left ${level > 0 ? "pl-8" : ""}`}
        >
          {node.title}
        </Button>
      );
    }

    return (
      <div key={node.id}>
        {node.id !== "root" && (
          <div className="flex items-center py-1 px-2 text-gray-600">
            <FolderOutlined className="mr-2" />
            <Text strong>{node.title}</Text>
          </div>
        )}
        <div className={node.id !== "root" ? "ml-4" : ""}>
          {node.children
            .sort((a, b) => (a.order || 0) - (b.order || 0))
            .map((child) => renderDocTree(child, level + 1))}
        </div>
      </div>
    );
  };

  // Render search results
  const renderSearchResults = () => {
    if (searchResults.length === 0) {
      return (
        <Empty
          description={searchQuery ? `未找到与 "${searchQuery}" 相关的内容` : "输入关键词搜索文档"}
          image={Empty.PRESENTED_IMAGE_SIMPLE}
        />
      );
    }

    return (
      <List
        dataSource={searchResults}
        renderItem={(item) => (
          <List.Item
            className="cursor-pointer hover:bg-gray-50"
            onClick={() => handleDocClick(item.id)}
          >
            <List.Item.Meta
              title={item.title}
              description={item.description || item.category}
            />
          </List.Item>
        )}
      />
    );
  };

  // Render document content
  const renderDocContent = () => {
    if (!currentDoc) return null;

    return (
      <div className="max-w-4xl mx-auto">
        {/* Breadcrumb */}
        <Breadcrumb
          items={[
            { title: <a onClick={handleBackToList}>帮助中心</a> },
            ...(currentDoc.category
              ? [{ title: currentDoc.category }]
              : []),
            { title: currentDoc.title },
          ]}
          className="mb-4"
        />

        {/* Navigation */}
        <div className="flex justify-between mb-4">
          {currentDoc.prev ? (
            <Button
              icon={<LeftOutlined />}
              onClick={() => handleDocClick(currentDoc.prev!.id)}
            >
              {currentDoc.prev.title}
            </Button>
          ) : (
            <div />
          )}
          {currentDoc.next ? (
            <Button onClick={() => handleDocClick(currentDoc.next!.id)}>
              {currentDoc.next.title}
              <RightOutlined />
            </Button>
          ) : (
            <div />
          )}
        </div>

        {/* Content */}
        <Card>
          <div className="prose prose-slate max-w-none">
            <ReactMarkdown 
              remarkPlugins={[remarkGfm]}
              components={{
                a: LinkRenderer,
              }}
            >
              {currentDoc.content}
            </ReactMarkdown>
          </div>
        </Card>

        {/* Bottom Navigation */}
        <Divider />
        <div className="flex justify-between">
          {currentDoc.prev ? (
            <Button
              icon={<LeftOutlined />}
              onClick={() => handleDocClick(currentDoc.prev!.id)}
            >
              {currentDoc.prev.title}
            </Button>
          ) : (
            <div />
          )}
          {currentDoc.next ? (
            <Button onClick={() => handleDocClick(currentDoc.next!.id)}>
              {currentDoc.next.title}
              <RightOutlined />
            </Button>
          ) : (
            <div />
          )}
        </div>
      </div>
    );
  };

  // Render glossary
  const renderGlossary = () => {
    const categories = [...new Set(glossaryItems.map((item) => item.category).filter(Boolean))] as string[];

    if (categories.length > 0) {
      return (
        <Collapse defaultActiveKey={categories}>
          {categories.map((category) => (
            <Panel header={category} key={category!}>
              <List
                dataSource={glossaryItems.filter((item) => item.category === category)}
                renderItem={(item) => (
                  <List.Item>
                    <List.Item.Meta
                      title={<Text strong>{item.term}</Text>}
                      description={item.definition}
                    />
                  </List.Item>
                )}
              />
            </Panel>
          ))}
        </Collapse>
      );
    }

    return (
      <List
        dataSource={glossaryItems}
        renderItem={(item) => (
          <List.Item>
            <List.Item.Meta
              title={<Text strong>{item.term}</Text>}
              description={item.definition}
            />
          </List.Item>
        )}
      />
    );
  };

  // Render FAQ
  const renderFAQ = () => {
    const categories = [...new Set(faqItems.map((item) => item.category).filter(Boolean))] as string[];

    if (categories.length > 0) {
      return (
        <Collapse accordion>
          {categories.map((category) => (
            <Panel header={category} key={category!}>
              <Collapse accordion>
                {faqItems
                  .filter((item) => item.category === category)
                  .map((item, idx) => (
                    <Panel header={item.question} key={idx}>
                      <Paragraph>{item.answer}</Paragraph>
                    </Panel>
                  ))}
              </Collapse>
            </Panel>
          ))}
        </Collapse>
      );
    }

    return (
      <Collapse accordion>
        {faqItems.map((item, idx) => (
          <Panel header={item.question} key={idx}>
            <Paragraph>{item.answer}</Paragraph>
          </Panel>
        ))}
      </Collapse>
    );
  };

  // Show document content if selected
  if (currentDoc) {
    return (
      <div className="p-4">
        <Spin spinning={loading}>{renderDocContent()}</Spin>
      </div>
    );
  }

  return (
    <div className="p-4">
      <div className="max-w-4xl mx-auto">
        {/* Header */}
        <div className="text-center mb-6">
          <Title level={2}>
            <BookOutlined className="mr-2" />
            帮助中心
          </Title>
          <Paragraph type="secondary">
            查看使用指南、教程和常见问题解答
          </Paragraph>

          {/* Search */}
          <Search
            placeholder="搜索帮助文档..."
            allowClear
            enterButton={<SearchOutlined />}
            size="large"
            onSearch={handleSearch}
            loading={isSearching}
            className="max-w-md mx-auto mt-4"
          />
        </div>

        {/* Search Results */}
        {searchQuery && (
          <Card className="mb-4">
            <div className="flex justify-between items-center mb-4">
              <Text>
                搜索 "{searchQuery}" 找到 {searchResults.length} 个结果
              </Text>
              <Button onClick={() => setSearchQuery("")}>清除搜索</Button>
            </div>
            {renderSearchResults()}
          </Card>
        )}

        {/* Main Content */}
        {!searchQuery && (
          <Tabs
            activeKey={activeTab}
            onChange={setActiveTab}
            items={[
              {
                key: "docs",
                label: (
                  <span>
                    <FileTextOutlined />
                    文档
                  </span>
                ),
                children: (
                  <Card>
                    {docTree ? (
                      <div className="space-y-2">{renderDocTree(docTree)}</div>
                    ) : (
                      <Spin />
                    )}
                  </Card>
                ),
              },
              {
                key: "glossary",
                label: (
                  <span>
                    <OrderedListOutlined />
                    术语表
                  </span>
                ),
                children: <Card>{glossaryItems.length > 0 ? renderGlossary() : <Spin />}</Card>,
              },
              {
                key: "faq",
                label: (
                  <span>
                    <QuestionCircleOutlined />
                    常见问题
                  </span>
                ),
                children: <Card>{faqItems.length > 0 ? renderFAQ() : <Spin />}</Card>,
              },
            ]}
          />
        )}
      </div>
    </div>
  );
}