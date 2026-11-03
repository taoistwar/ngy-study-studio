"""文件夹 CRUD，以及文件的移动/挂到父文件下。"""

from typing import Optional

from fastapi import APIRouter, HTTPException, Query

from api.db.file_manager import get_db

from .models import (
    FolderCreateRequest,
    FolderMoveParentRequest,
    FolderMoveRequest,
    FolderUpdateRequest,
    SetParentRequest,
)

router = APIRouter()


@router.get("/folders/tree")
async def get_folder_tree():
    """Get all folders as a tree structure."""
    db = get_db()
    folders = db.list_all_folders()

    # Build tree structure
    folder_map = {}
    root_folders = []

    for folder in folders:
        folder_data = {
            "id": folder.id,
            "name": folder.name,
            "parent_id": folder.parent_id,
            "created_at": folder.created_at,
            "children": [],
        }
        folder_map[folder.id] = folder_data

    for folder in folders:
        if folder.parent_id is None:
            root_folders.append(folder_map[folder.id])
        else:
            parent = folder_map.get(folder.parent_id)
            if parent:
                parent["children"].append(folder_map[folder.id])

    return {
        "folders": root_folders,
        "all_folders": [
            {"id": f.id, "name": f.name, "parent_id": f.parent_id, "created_at": f.created_at} for f in folders
        ],
    }


@router.get("/folders/list")
async def list_folders(parent_id: Optional[str] = Query(None, description="Parent folder ID (null for root)")):
    """List folders by parent ID."""
    db = get_db()

    # Handle special values
    actual_parent_id = None
    if parent_id and parent_id not in ("null", "root", ""):
        actual_parent_id = parent_id

    folders = db.list_folders(parent_id=actual_parent_id)

    return [{"id": f.id, "name": f.name, "parent_id": f.parent_id, "created_at": f.created_at} for f in folders]


@router.post("/folders")
async def create_folder(request: FolderCreateRequest):
    """Create a new folder. Supports nested paths like 'a/b/c' or 'a\\b\\c'.
    If the path already exists, returns the existing folder.
    """
    db = get_db()

    if not request.name or not request.name.strip():
        raise HTTPException(status_code=400, detail="文件夹名称不能为空")

    # Support nested paths - get or create the entire path
    folder = db.get_or_create_folder_path(request.name.strip(), parent_id=request.parent_id)

    return {"id": folder.id, "name": folder.name, "parent_id": folder.parent_id, "created_at": folder.created_at}


@router.get("/folders/{folder_id}")
async def get_folder(folder_id: str):
    """Get folder details."""
    db = get_db()
    folder = db.get_folder(folder_id)

    if not folder:
        raise HTTPException(status_code=404, detail="文件夹不存在")

    return {"id": folder.id, "name": folder.name, "parent_id": folder.parent_id, "created_at": folder.created_at}


@router.put("/folders/{folder_id}")
async def update_folder(folder_id: str, request: FolderUpdateRequest):
    """Update folder name."""
    db = get_db()

    folder = db.get_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="文件夹不存在")

    if not request.name or not request.name.strip():
        raise HTTPException(status_code=400, detail="文件夹名称不能为空")

    success = db.update_folder(folder_id, request.name.strip())

    if success:
        return {"success": True, "message": "更新成功"}
    else:
        raise HTTPException(status_code=500, detail="更新失败")


@router.delete("/folders/{folder_id}")
async def delete_folder(folder_id: str):
    """Delete a folder and all its contents (subfolders and files)."""
    db = get_db()

    folder = db.get_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="文件夹不存在")

    deleted_folders, deleted_files, deleted_history, deleted_children = db.delete_folder(folder_id)

    total_deleted = deleted_files + deleted_children

    return {
        "success": True,
        "message": f"已删除 {deleted_folders} 个文件夹，{total_deleted} 个文件",
        "deleted_folders": deleted_folders,
        "deleted_files": deleted_files,
        "deleted_children": deleted_children,
        "deleted_history": deleted_history,
    }


@router.put("/folders/{folder_id}/move")
async def move_folder(folder_id: str, request: FolderMoveParentRequest):
    """Move a folder to a new parent. parent_id=None means root. Cannot move into self or descendants."""
    db = get_db()

    folder = db.get_folder(folder_id)
    if not folder:
        raise HTTPException(status_code=404, detail="文件夹不存在")

    if request.parent_id is not None:
        parent = db.get_folder(request.parent_id)
        if not parent:
            raise HTTPException(status_code=404, detail="目标文件夹不存在")

    success = db.move_folder(folder_id, request.parent_id)

    if success:
        return {"success": True, "message": "移动成功"}
    raise HTTPException(status_code=400, detail="无法移动到此位置（不能移动到自身或子目录下）")


@router.post("/{file_id}/move")
async def move_file(file_id: str, request: FolderMoveRequest):
    """Move a file to a folder."""
    db = get_db()

    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    # Validate folder_id if provided
    if request.folder_id is not None:
        folder = db.get_folder(request.folder_id)
        if not folder:
            raise HTTPException(status_code=404, detail="目标文件夹不存在")

    success = db.move_file_to_folder(file_id, request.folder_id)

    if success:
        return {"success": True, "message": "移动成功"}
    else:
        raise HTTPException(status_code=500, detail="移动失败")


@router.post("/{file_id}/set-parent")
async def set_file_parent(file_id: str, request: SetParentRequest):
    """把文件挂到另一个文件下面（成为它的子文件），或解除子文件关系。

    子文件不会再出现在文件列表里，只在父文件的「子文件列表」中，随父文件一起删除。
    """
    db = get_db()

    file = db.get_file(file_id)
    if not file:
        raise HTTPException(status_code=404, detail="文件不存在")

    parent_id = (request.parent_id or "").strip() or None

    if parent_id is None:
        # 解除子文件关系，回到顶层文件列表
        if not db.set_file_parent(file_id, None, "raw"):
            raise HTTPException(status_code=500, detail="解除子文件失败")
        return {"success": True, "message": f"{file.original_filename} 已移出子文件", "parent_id": None}

    if parent_id == file_id:
        raise HTTPException(status_code=400, detail="不能把文件设置为自己的子文件")

    parent = db.get_file(parent_id)
    if not parent:
        raise HTTPException(status_code=404, detail="父文件不存在")

    # 顺着 ref_id 往上找，避免把文件挂到它自己的子文件下面形成环
    seen = set()
    cursor_id: Optional[str] = parent_id
    while cursor_id and cursor_id not in seen:
        if cursor_id == file_id:
            raise HTTPException(status_code=400, detail="不能把文件挂到它自己的子文件下面")
        seen.add(cursor_id)
        cursor_record = db.get_file(cursor_id)
        cursor_id = cursor_record.ref_id if cursor_record else None

    children = db.get_child_files(file_id)
    if not db.set_file_parent(file_id, parent_id, "child"):
        raise HTTPException(status_code=500, detail="设置为子文件失败")

    message = f"{file.original_filename} 已设为 {parent.original_filename} 的子文件"
    if children:
        message += f"（它自己的 {len(children)} 个子文件仍挂在它下面）"
    return {
        "success": True,
        "message": message,
        "parent_id": parent_id,
        "parent_filename": parent.original_filename,
    }
