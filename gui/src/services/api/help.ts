/**
 * 帮助文档、术语表、FAQ。
 */

import type { Record } from "@/types";

import { api } from "./client";

// ==================== 帮助系统 API ====================

export interface HelpDocItem {
  id: string;
  title: string;
  path: string;
  category?: string;
  description?: string;
}

export interface HelpDocContent {
  id: string;
  title: string;
  content: string;
  path: string;
  category?: string;
  prev?: HelpDocItem;
  next?: HelpDocItem;
}

export interface HelpDocList {
  items: HelpDocItem[];
  categories: Record<string, string>;
}

export interface HelpSearchResult {
  items: HelpDocItem[];
  query: string;
  total: number;
}

export interface GlossaryItem {
  term: string;
  definition: string;
  category?: string;
}

export interface FAQItem {
  question: string;
  answer: string;
  category?: string;
}

export interface DocTreeNode {
  id: string;
  title: string;
  order?: number;
  children?: DocTreeNode[];
}

export const helpApi = {
  // 获取文档列表
  getDocs: async (): Promise<HelpDocList> => {
    const response = await api.get(`/help/docs`);
    return response.data;
  },

  // 获取文档内容
  getDoc: async (docId: string): Promise<HelpDocContent> => {
    const response = await api.get(`/help/docs/${docId}`);
    return response.data;
  },

  // 搜索文档
  search: async (query: string): Promise<HelpSearchResult> => {
    const response = await api.get(`/help/search`, { params: { q: query } });
    return response.data;
  },

  // 获取术语表
  getGlossary: async (): Promise<{ items: GlossaryItem[]; categories: string[] }> => {
    const response = await api.get(`/help/glossary`);
    return response.data;
  },

  // 获取常见问题
  getFAQ: async (): Promise<{ items: FAQItem[]; categories: string[] }> => {
    const response = await api.get(`/help/faq`);
    return response.data;
  },

  // 获取文档树
  getDocTree: async (): Promise<DocTreeNode> => {
    const response = await api.get(`/help/tree`);
    return response.data;
  },
};
