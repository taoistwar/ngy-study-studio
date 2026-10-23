"""
Help system API routes.

Provides endpoints for accessing help documentation, glossary, and FAQ.
"""

import json
import logging
import os
import re
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel

logger = logging.getLogger(__name__)

# Help docs directory
DOCS_DIR = Path(__file__).parent.parent.parent / "docs"

router = APIRouter(prefix="/api/help", tags=["help"])


# ============== Pydantic Models ==============


class DocItem(BaseModel):
    id: str
    title: str
    path: str
    category: Optional[str] = None
    description: Optional[str] = None


class DocList(BaseModel):
    items: List[DocItem]
    categories: dict


class DocContent(BaseModel):
    id: str
    title: str
    content: str
    path: str
    category: Optional[str] = None
    prev: Optional[DocItem] = None
    next: Optional[DocItem] = None


class GlossaryItem(BaseModel):
    term: str
    definition: str
    category: Optional[str] = None


class FAQItem(BaseModel):
    question: str
    answer: str
    category: Optional[str] = None


class SearchResult(BaseModel):
    items: List[DocItem]
    query: str
    total: int


# ============== Helper Functions ==============


def extract_title(content: str) -> str:
    """Extract title from markdown content (first # heading)."""
    match = re.search(r"^#\s+(.+)$", content, re.MULTILINE)
    if match:
        return match.group(1).strip()
    return "Untitled"


def extract_description(content: str, max_length: int = 150) -> str:
    """Extract description from markdown content (first paragraph after title)."""
    # Remove the title
    content = re.sub(r"^#\s+.+$", "", content, count=1, flags=re.MULTILINE)
    # Remove other headings
    content = re.sub(r"^#+\s+.+$", "", content, flags=re.MULTILINE)
    # Remove empty lines
    content = re.sub(r"\n+", " ", content).strip()
    # Truncate
    if len(content) > max_length:
        content = content[:max_length] + "..."
    return content


def get_doc_files() -> List[tuple]:
    """Get all markdown files in docs directory with their categories."""
    files = []

    # Define categories and their order
    categories = {
        "": ("首页", 0),
        "getting-started": ("入门指南", 1),
        "tutorials": ("功能教程", 2),
        "guides": ("使用指南", 3),
        "troubleshooting": ("故障排除", 4),
    }

    for root, dirs, filenames in os.walk(DOCS_DIR):
        for filename in filenames:
            if filename.endswith(".md"):
                filepath = Path(root) / filename
                rel_path = filepath.relative_to(DOCS_DIR)
                parts = rel_path.parts

                # Determine category
                if len(parts) > 1:
                    category = parts[0]
                else:
                    category = ""

                # Create doc id from path
                doc_id = str(rel_path.with_suffix("")).replace(os.sep, "/")

                files.append((filepath, doc_id, category))

    return files


def get_doc_navigation(doc_id: str) -> tuple:
    """Get previous and next document items."""
    files = get_doc_files()
    doc_ids = [f[1] for f in files]

    try:
        idx = doc_ids.index(doc_id)
    except ValueError:
        return None, None

    prev_item = None
    next_item = None

    if idx > 0:
        prev_file = files[idx - 1]
        try:
            with open(prev_file[0], "r", encoding="utf-8") as f:
                content = f.read()
            prev_item = DocItem(
                id=prev_file[1],
                title=extract_title(content),
                path=prev_file[1],
                category=prev_file[2],
            )
        except:
            pass

    if idx < len(files) - 1:
        next_file = files[idx + 1]
        try:
            with open(next_file[0], "r", encoding="utf-8") as f:
                content = f.read()
            next_item = DocItem(
                id=next_file[1],
                title=extract_title(content),
                path=next_file[1],
                category=next_file[2],
            )
        except:
            pass

    return prev_item, next_item


def parse_glossary(content: str) -> List[GlossaryItem]:
    """Parse glossary markdown content into structured data."""
    items = []
    current_category = None

    lines = content.split("\n")
    i = 0
    while i < len(lines):
        line = lines[i].strip()

        # Check for category heading (## Category Name)
        if line.startswith("## "):
            current_category = line[3:].strip()
            i += 1
            continue

        # Check for term heading (### Term Name)
        if line.startswith("### "):
            term = line[4:].strip()
            definition_lines = []
            i += 1

            # Collect definition until next heading
            while i < len(lines):
                def_line = lines[i].strip()
                if def_line.startswith("#") or (def_line == "" and definition_lines):
                    break
                if def_line:
                    definition_lines.append(def_line)
                i += 1

            definition = " ".join(definition_lines)
            if term and definition:
                items.append(GlossaryItem(
                    term=term,
                    definition=definition,
                    category=current_category,
                ))
            continue

        i += 1

    return items


def parse_faq(content: str) -> List[FAQItem]:
    """Parse FAQ markdown content into structured data."""
    items = []
    current_category = None

    lines = content.split("\n")
    i = 0
    while i < len(lines):
        line = lines[i].strip()

        # Check for category heading (## Category Name)
        if line.startswith("## "):
            current_category = line[3:].strip()
            i += 1
            continue

        # Check for question heading (### Q: Question)
        if line.startswith("### Q:"):
            question = line[7:].strip()
            answer_lines = []
            i += 1

            # Collect answer until next heading
            while i < len(lines):
                ans_line = lines[i].strip()
                if ans_line.startswith("### Q:") or (ans_line.startswith("## ") and answer_lines):
                    break
                if ans_line:
                    answer_lines.append(ans_line)
                i += 1

            answer = " ".join(answer_lines)
            if question and answer:
                items.append(FAQItem(
                    question=question,
                    answer=answer,
                    category=current_category,
                ))
            continue

        i += 1

    return items


# ============== Routes ==============


@router.get("/docs", response_model=DocList)
async def list_docs():
    """Get list of all help documents."""
    files = get_doc_files()
    items = []
    categories = {}

    for filepath, doc_id, category in files:
        try:
            with open(filepath, "r", encoding="utf-8") as f:
                content = f.read()

            item = DocItem(
                id=doc_id,
                title=extract_title(content),
                path=doc_id,
                category=category if category else None,
                description=extract_description(content),
            )
            items.append(item)

            # Track categories
            if category and category not in categories:
                categories[category] = extract_title(content)
        except Exception:
            logger.exception("读取帮助文档失败: %s", filepath)

    return DocList(items=items, categories=categories)


@router.get("/docs/{doc_id:path}", response_model=DocContent)
async def get_doc(doc_id: str):
    """Get specific document content."""
    # Security: prevent path traversal
    doc_id = doc_id.replace("..", "")
    filepath = DOCS_DIR / f"{doc_id}.md"

    if not filepath.exists():
        # Try with index.md for directory paths
        filepath = DOCS_DIR / doc_id / "index.md"
        if not filepath.exists():
            raise HTTPException(status_code=404, detail="文档不存在")

    try:
        with open(filepath, "r", encoding="utf-8") as f:
            content = f.read()
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"读取文档失败: {str(e)}")

    # Get category
    parts = doc_id.split("/")
    category = parts[0] if len(parts) > 1 else None

    # Get navigation
    prev_item, next_item = get_doc_navigation(doc_id)

    return DocContent(
        id=doc_id,
        title=extract_title(content),
        content=content,
        path=doc_id,
        category=category,
        prev=prev_item,
        next=next_item,
    )


@router.get("/search", response_model=SearchResult)
async def search_docs(q: str = Query(..., min_length=1, description="Search query")):
    """Search help documents."""
    files = get_doc_files()
    query = q.lower()
    items = []

    for filepath, doc_id, category in files:
        try:
            with open(filepath, "r", encoding="utf-8") as f:
                content = f.read()

            # Search in title and content
            title = extract_title(content)
            if query in title.lower() or query in content.lower():
                items.append(DocItem(
                    id=doc_id,
                    title=title,
                    path=doc_id,
                    category=category if category else None,
                    description=extract_description(content),
                ))
        except Exception:
            pass

    return SearchResult(
        items=items,
        query=q,
        total=len(items),
    )


@router.get("/glossary")
async def get_glossary():
    """Get glossary terms and definitions."""
    filepath = DOCS_DIR / "glossary.md"

    if not filepath.exists():
        return {"items": [], "categories": []}

    try:
        with open(filepath, "r", encoding="utf-8") as f:
            content = f.read()

        items = parse_glossary(content)

        # Get unique categories
        categories = list(set(item.category for item in items if item.category))

        return {
            "items": [item.model_dump() for item in items],
            "categories": categories,
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"读取术语表失败: {str(e)}")


@router.get("/faq")
async def get_faq():
    """Get frequently asked questions."""
    filepath = DOCS_DIR / "faq.md"

    if not filepath.exists():
        return {"items": [], "categories": []}

    try:
        with open(filepath, "r", encoding="utf-8") as f:
            content = f.read()

        items = parse_faq(content)

        # Get unique categories
        categories = list(set(item.category for item in items if item.category))

        return {
            "items": [item.model_dump() for item in items],
            "categories": categories,
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"读取常见问题失败: {str(e)}")


@router.get("/tree")
async def get_doc_tree():
    """Get document tree structure for navigation."""
    tree = {
        "id": "root",
        "title": "帮助中心",
        "children": [],
    }

    # Define order and structure
    structure = {
        "index": {"title": "首页", "order": 0},
        "getting-started": {"title": "入门指南", "order": 1},
        "tutorials": {"title": "功能教程", "order": 2},
        "guides": {"title": "使用指南", "order": 3},
        "troubleshooting": {"title": "故障排除", "order": 4},
        "glossary": {"title": "术语表", "order": 5},
        "faq": {"title": "常见问题", "order": 6},
    }

    files = get_doc_files()

    # Group by category
    categories = {}
    for filepath, doc_id, category in files:
        if category:
            if category not in categories:
                categories[category] = []
            try:
                with open(filepath, "r", encoding="utf-8") as f:
                    content = f.read()
                categories[category].append({
                    "id": doc_id,
                    "title": extract_title(content),
                })
            except:
                pass
        else:
            # Root level file
            try:
                with open(filepath, "r", encoding="utf-8") as f:
                    content = f.read()
                tree["children"].append({
                    "id": doc_id,
                    "title": extract_title(content),
                    "order": structure.get(doc_id.replace("/", "-"), {}).get("order", 99),
                })
            except:
                pass

    # Add categories with their files
    for cat, files_list in categories.items():
        cat_info = structure.get(cat, {"title": cat, "order": 99})
        tree["children"].append({
            "id": cat,
            "title": cat_info["title"],
            "order": cat_info["order"],
            "children": files_list,
        })

    # Sort by order
    tree["children"].sort(key=lambda x: x.get("order", 99))

    return tree
