"""数据层初始化与幂等迁移测试。

没有迁移框架，所有建表/加列都靠 ``_migrate_*`` 在启动时幂等执行；
这里用临时库反复初始化，确认重复启动不会报错也不会丢数据。
"""

import sqlite3

from api.db.file_manager.manager import DatabaseManager


def _columns(db_path, table: str) -> set:
    with sqlite3.connect(db_path) as conn:
        return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}


def _tables(db_path) -> set:
    with sqlite3.connect(db_path) as conn:
        rows = conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
        return {row[0] for row in rows}


def test_init_creates_course_schema(tmp_path):
    db_path = tmp_path / "study.db"
    DatabaseManager(db_path=db_path)

    tables = _tables(db_path)
    assert {"courses", "course_chapters", "course_lessons", "lesson_language_versions"} <= tables
    assert "language" in _columns(db_path, "courses")
    assert "folder_id" in _columns(db_path, "courses")
    assert "sort_order" in _columns(db_path, "course_chapters")
    assert "media_file_ids" in _columns(db_path, "course_lessons")


def test_reinit_keeps_data_and_columns(tmp_path):
    """模拟重启：同一个库再初始化一次，迁移不能破坏已有数据。"""
    db_path = tmp_path / "study.db"
    first = DatabaseManager(db_path=db_path)
    course = first.add_course(name="测试课程", introduction="简介", language="zh-cn")
    chapter = first.add_course_chapter(course_id=course.id, name="第一章")

    second = DatabaseManager(db_path=db_path)
    reloaded = second.get_course(course.id)
    assert reloaded is not None
    assert reloaded.name == "测试课程"
    assert reloaded.language == "zh-cn"

    chapters = second.list_course_chapters(course.id)
    assert [c.name for c in chapters] == ["第一章"]
    assert chapters[0].id == chapter.id


def test_reinit_twice_does_not_duplicate_tables(tmp_path):
    db_path = tmp_path / "study.db"
    DatabaseManager(db_path=db_path)
    before = _tables(db_path)
    DatabaseManager(db_path=db_path)
    assert _tables(db_path) == before


def test_chapter_sort_order_is_sequential(tmp_path):
    """新章节按兄弟节点顺序追加，重复初始化后仍然连续。"""
    db_path = tmp_path / "study.db"
    db = DatabaseManager(db_path=db_path)
    course = db.add_course(name="课程")
    for name in ("第一节", "第二节", "第三节"):
        db.add_course_chapter(course_id=course.id, name=name)

    DatabaseManager(db_path=db_path)
    chapters = db.list_course_chapters(course.id)
    assert [c.sort_order for c in chapters] == [0, 1, 2]
