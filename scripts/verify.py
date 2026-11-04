#!/usr/bin/env python3
"""关键路径快速验证：后端可导入 + 临时库核心链路 + pytest 单测 + 前端 typecheck/lint/打包。

用法：
    uv run python scripts/verify.py              # 全量（含 vite 打包）
    uv run python scripts/verify.py --no-build   # 跳过打包，只做类型检查与 lint

失败时返回非 0，并列出失败的步骤。脚本只使用临时目录，不碰 data/ 正式库。
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import tempfile
import time
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GUI = ROOT / "gui"

# 关键 API 前缀：少一个就说明 router 没注册上
REQUIRED_API_PREFIXES = {
    "files",
    "asr",
    "tts",
    "courses",
    "offline-tasks",
    "interpretation",
    "llm",
    "merge",
}


def run_step(name: str, cmd: list[str], cwd: Path = ROOT) -> bool:
    """执行一步验证，回显耗时与结果。"""
    print(f"\n>>> {name}")
    started = time.perf_counter()
    try:
        code = subprocess.run(cmd, cwd=cwd).returncode
    except FileNotFoundError as exc:
        print(f"    跳过：{exc}")
        return False
    elapsed = time.perf_counter() - started
    status = "通过" if code == 0 else f"失败（exit={code}）"
    print(f"    {status}，{elapsed:.1f}s")
    return code == 0


def check_backend_import() -> None:
    """应用可导入，且关键 router 都挂上了。"""
    sys.path.insert(0, str(ROOT))
    import main  # noqa: PLC0415 — 延迟导入，避免拖慢 --help

    prefixes = {
        route.path.split("/")[2]
        for route in main.app.routes
        if getattr(route, "path", "").startswith("/api/") and len(route.path.split("/")) > 2
    }
    missing = REQUIRED_API_PREFIXES - prefixes
    if missing:
        raise AssertionError(f"以下 API 前缀未注册：{sorted(missing)}")
    print(f"    应用可导入，{len(main.app.routes)} 条路由，关键前缀齐全")


def check_db_core_path() -> None:
    """临时库上跑一遍「目录 → 文件 → 课程/章节/课节 → 删除」。"""
    sys.path.insert(0, str(ROOT))
    from api.db import file_manager as fm  # noqa: PLC0415

    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        db = fm.DatabaseManager(tmp / "verify.db")

        wav_path = tmp / "verify.wav"
        with wave.open(str(wav_path), "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(16000)
            wav.writeframes(b"\x00\x00" * 1600)

        folder = db.create_folder("验证目录")
        file_record = db.add_file(str(wav_path), folder_id=folder.id)
        try:
            if not file_record.duration:
                raise AssertionError("音频入库未解析出时长")

            course = db.add_course("验证课程", language="zh")
            chapter = db.add_course_chapter(course.id, "验证章节")
            lesson = db.add_course_lesson(course.id, chapter.id, "验证课节", "", [file_record.id])

            tree = db.get_course_chapter_tree(course.id)
            if not tree or tree[0].get("lesson_count") != 1:
                raise AssertionError("章节树里的课节计数不对")

            if db.get_course_lesson(lesson.id) is None:
                raise AssertionError("课节写入后读不回来")

            # 语言版本是字幕/配音链路的基础，写一条再读
            db.upsert_lesson_version(lesson.id, "zh", subtitle_file_ids=[file_record.id])
            versions = db.list_lesson_versions_for([lesson.id]).get(lesson.id, [])
            if not any(version.language == "zh" for version in versions):
                raise AssertionError("语言版本写入后读不回来")

            db.delete_course(course.id)
            if db.count_courses() != 0:
                raise AssertionError("课程删除失败")
        finally:
            db.delete_file(file_record.id)
            db.delete_folder(folder.id)

        print("    建库 + 目录/文件/课程/章节/课节/语言版本 + 删除 全部通过")


def main() -> int:
    parser = argparse.ArgumentParser(description="关键路径快速验证")
    parser.add_argument("--no-build", action="store_true", help="跳过 vite 打包")
    args = parser.parse_args()

    npm = shutil.which("npm")
    if npm is None:
        print("找不到 npm，无法验证前端", file=sys.stderr)
        return 1

    results: list[tuple[str, bool]] = []

    print("== 后端 ==")
    for name, func in (
        ("应用导入与路由注册", check_backend_import),
        ("临时库核心链路", check_db_core_path),
    ):
        started = time.perf_counter()
        try:
            func()
            ok = True
        except Exception as exc:  # noqa: BLE001 — 验证脚本要把失败原因全部打出来
            print(f"    失败：{type(exc).__name__}: {exc}")
            ok = False
        print(f"    {name}：{'通过' if ok else '失败'}，{time.perf_counter() - started:.1f}s")
        results.append((name, ok))

    results.append(
        (
            "单元测试",
            run_step("单元测试（pytest）", [sys.executable, "-m", "pytest", "-q"], ROOT),
        )
    )

    print("\n== 前端 ==")
    results.append(("类型检查", run_step("类型检查（tsc）", [npm, "run", "-s", "typecheck"], GUI)))
    results.append(("ESLint", run_step("ESLint", [npm, "run", "-s", "lint"], GUI)))
    if args.no_build:
        print("\n跳过打包（--no-build）")
    else:
        results.append(("打包", run_step("打包（vite + electron tsc）", [npm, "run", "-s", "bundle"], GUI)))

    failed = [name for name, ok in results if not ok]
    print("\n== 汇总 ==")
    for name, ok in results:
        print(f"  [{'ok' if ok else '失败'}] {name}")
    if failed:
        print(f"\n失败 {len(failed)} 项：{'、'.join(failed)}")
        return 1
    print("\n全部通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
