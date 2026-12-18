#!/usr/bin/env python3
"""
Standard Colab + Google Drive dual-channel notebook generator for gemini-architect v2.1.

Generates a clean, nbformat-4.5-compliant .ipynb with:
  Cell 0: Markdown header & one-click run guide
  Cell 1: GPU check, pip install, graceful Google Drive mount (falls back cleanly if skipped)
  Cell 2: User task script wrapped with ERROR.json diagnostics & CUDA memory cleanup
  Cell 3: Artifact manifest (DONE.json with SHA256), ZIP packaging, atomic Drive write + browser download fallback

Zero third-party dependencies (Python 3 standard library only).
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def to_source_lines(text: str) -> list[str]:
    """Convert a string into standard nbformat line-preserving source list."""
    if not text:
        return []
    lines = text.splitlines(keepends=True)
    return lines


def build_notebook(
    job_id: str,
    title: str,
    gpu: str,
    pip_packages: str,
    task_code: str,
    drive_root: str = "Antigravity_Colab",
    browser_download: bool = True,
    auto_unassign: bool = False,
    description: str = "",
) -> dict:
    gpu_upper = gpu.upper()
    require_gpu = gpu_upper != "CPU"

    md_lines = [
        f"# {title}\n",
        "\n",
        f"- **Job ID**: `{job_id}`\n",
        f"- **推荐运行时**: `{'GPU (' + gpu_upper + ')' if require_gpu else 'CPU'}`\n",
        f"- **云盘回传路径**: `MyDrive/{drive_root}/{job_id}/out/`（若挂载 Drive 自动同步）\n",
        f"- **浏览器下载兜底**: `{'已开启' if browser_download else '已关闭'}`\n",
        f"- **跑完自动释放运行时（防白烧计算单元）**: `{'已开启' if auto_unassign else '已关闭'}`\n",
    ]
    if description.strip():
        md_lines.extend(["\n", description.strip() + "\n"])
    md_lines.extend(
        [
            "\n",
            "**一键运行**：顶部菜单 `代码执行程序 → 更改运行时类型` 确认硬件后，按 `Ctrl+F9` 全部运行即可。\n",
        ]
    )

    pip_block = ""
    if pip_packages.strip():
        pip_block = f"!pip install -q --upgrade {pip_packages.strip()}\n"

    cell1_code = f"""# Cell 1: 环境校验、依赖安装与自适应 Google Drive 挂载
import os, sys, json, shutil, platform
from datetime import datetime, timezone

JOB_ID = {job_id!r}
DRIVE_ROOT = {drive_root!r}
REQUIRE_GPU = {require_gpu!r}
TARGET_GPU = {gpu_upper!r}
BROWSER_DOWNLOAD = {browser_download!r}
AUTO_UNASSIGN = {auto_unassign!r}

WORK_DIR = f"/content/work_{{JOB_ID}}"
OUT_DIR = os.path.join(WORK_DIR, "out")
shutil.rmtree(WORK_DIR, ignore_errors=True)
os.makedirs(OUT_DIR, exist_ok=True)

{pip_block}GPU_NAME = "CPU"
GPU_VRAM_GB = 0.0
if REQUIRE_GPU:
    try:
        import torch
        if not torch.cuda.is_available():
            raise RuntimeError(
                "未检测到 CUDA GPU！请在顶部菜单选择 [代码执行程序 -> 更改运行时类型 -> {gpu_upper} GPU] 后重新运行。"
            )
        GPU_NAME = torch.cuda.get_device_name(0)
        GPU_VRAM_GB = round(torch.cuda.get_device_properties(0).total_memory / (1024 ** 3), 1)
        print(f"[GPU] Ready: {{GPU_NAME}} ({{GPU_VRAM_GB}} GB VRAM) | Target={{TARGET_GPU}} | CUDA {{torch.version.cuda}}")
        if TARGET_GPU == "A100" and "A100" not in GPU_NAME.upper():
            print(f"[GPU] 提示：当前分配到的是 {{GPU_NAME}} 而非 A100，脚本将按实际显存 {{GPU_VRAM_GB}} GB 自适应继续运行。")
    except ImportError:
        import subprocess
        res = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], capture_output=True, text=True)
        if res.returncode != 0 or not res.stdout.strip():
            raise RuntimeError("未检测到 GPU（nvidia-smi 不可用），请先切换 GPU 运行时。")
        parts = [p.strip() for p in res.stdout.strip().splitlines()[0].split(",")]
        GPU_NAME = parts[0]
        GPU_VRAM_GB = round(float(parts[1]) / 1024.0, 1) if len(parts) > 1 else 0.0
        print(f"[GPU] Ready: {{GPU_NAME}} ({{GPU_VRAM_GB}} GB VRAM)")
else:
    print("[Runtime] CPU mode selected.")

# 温和挂载 Google Drive：授权成功则双通道同步，拒绝/跳过则自动降级为本地 + 浏览器下载
DRIVE_MOUNTED = False
DRIVE_OUT_DIR = None
try:
    from google.colab import drive
    drive.mount("/content/drive", force_remount=False)
    DRIVE_OUT_DIR = os.path.join("/content/drive/MyDrive", DRIVE_ROOT, JOB_ID, "out")
    os.makedirs(DRIVE_OUT_DIR, exist_ok=True)
    DRIVE_MOUNTED = True
    print(f"[Drive] Mounted -> {{DRIVE_OUT_DIR}}")
except Exception as e:
    print(f"[Drive] 挂载跳过或不可用，将自动走浏览器下载兜底: {{e}}")

os.environ["AGY_JOB_ID"] = JOB_ID
os.environ["AGY_WORK_DIR"] = WORK_DIR
os.environ["AGY_OUT_DIR"] = OUT_DIR
if DRIVE_OUT_DIR:
    os.environ["AGY_DRIVE_OUT_DIR"] = DRIVE_OUT_DIR

# 异常自动诊断钩子：Cell 2 保持零缩进原样执行，不破坏任何多行字符串或语法；报错自动写 ERROR.json 并同步云盘
import traceback as _agy_tb

TASK_OK = False
ERROR_PATH = os.path.join(WORK_DIR, "ERROR.json")

def _agy_record_error(exc_type, exc_value, exc_tb):
    err_payload = {{
        "job_id": JOB_ID,
        "status": "error",
        "gpu": GPU_NAME,
        "gpu_vram_gb": GPU_VRAM_GB,
        "error_type": getattr(exc_type, "__name__", str(exc_type)),
        "message": str(exc_value),
        "traceback": "".join(_agy_tb.format_exception(exc_type, exc_value, exc_tb)),
        "failed_at_utc": datetime.now(timezone.utc).isoformat(),
    }}
    with open(ERROR_PATH, "w", encoding="utf-8") as _ef:
        json.dump(err_payload, _ef, ensure_ascii=False, indent=2)
    if DRIVE_MOUNTED and DRIVE_OUT_DIR:
        shutil.copy2(ERROR_PATH, os.path.join(DRIVE_OUT_DIR, "ERROR.json"))
        print(f"[Error] 已写入云盘诊断文件: {{os.path.join(DRIVE_OUT_DIR, 'ERROR.json')}}")

try:
    _agy_ip = get_ipython()
    if _agy_ip is not None:
        def _agy_ip_exc_handler(shell, etype, evalue, tb, tb_offset=None):
            _agy_record_error(etype, evalue, tb)
            shell.showtraceback((etype, evalue, tb), tb_offset=tb_offset)
        _agy_ip.set_custom_exc((Exception,), _agy_ip_exc_handler)
except NameError:
    _orig_excepthook = sys.excepthook
    def _agy_sys_excepthook(etype, evalue, tb):
        _agy_record_error(etype, evalue, tb)
        _orig_excepthook(etype, evalue, tb)
    sys.excepthook = _agy_sys_excepthook

print(f"[Setup] WORK_DIR={{WORK_DIR}} | OUT_DIR={{OUT_DIR}}")
"""

    clean_task = task_code.rstrip()
    if not clean_task.strip():
        clean_task = "raise NotImplementedError('No task code provided.')"

    cell2_code = f"""# Cell 2: 核心算力任务（零缩进原样保留，报错由 Cell 1 钩子自动记录 ERROR.json）
{clean_task}

# --- Auto CUDA cleanup & completion marker ---
import gc as _agy_gc
_agy_gc.collect()
try:
    import torch as _agy_torch
    if _agy_torch.cuda.is_available():
        _agy_torch.cuda.empty_cache()
except Exception:
    pass
TASK_OK = True
print("[Task] Core task finished successfully.")
"""

    cell3_code = """# Cell 3: 生成产物清单 DONE.json、打包 ZIP 并执行双通道原子回传
import hashlib

if not TASK_OK or os.path.exists(ERROR_PATH):
    raise RuntimeError("任务阶段未完成或已报错，中止打包回传。请检查上方报错或 ERROR.json。")

files_manifest = []
total_bytes = 0
for root, _, filenames in os.walk(OUT_DIR):
    for fn in sorted(filenames):
        full_p = os.path.join(root, fn)
        rel_p = os.path.relpath(full_p, OUT_DIR).replace("\\\\", "/")
        h = hashlib.sha256()
        with open(full_p, "rb") as rf:
            for chunk in iter(lambda: rf.read(1024 * 1024), b""):
                h.update(chunk)
        sz = os.path.getsize(full_p)
        total_bytes += sz
        files_manifest.append({"path": rel_p, "bytes": sz, "sha256": h.hexdigest()})

if not files_manifest:
    raise RuntimeError(f"OUT_DIR ({OUT_DIR}) 中未发现任何产物文件，请检查核心脚本输出路径。")

zip_base = os.path.join(WORK_DIR, f"{JOB_ID}_outputs")
zip_path = shutil.make_archive(zip_base, "zip", OUT_DIR)
zip_name = os.path.basename(zip_path)
zip_bytes = os.path.getsize(zip_path)

done_payload = {
    "job_id": JOB_ID,
    "status": "ok",
    "gpu": GPU_NAME,
    "finished_at_utc": datetime.now(timezone.utc).isoformat(),
    "file_count": len(files_manifest),
    "total_output_bytes": total_bytes,
    "zip_name": zip_name,
    "zip_bytes": zip_bytes,
    "files": files_manifest,
}
done_local = os.path.join(WORK_DIR, "DONE.json")
with open(done_local, "w", encoding="utf-8") as f:
    json.dump(done_payload, f, ensure_ascii=False, indent=2)

print(f"[Pack] {zip_name} ({zip_bytes / 1024 / 1024:.2f} MB, {len(files_manifest)} files)")

# 原子顺序：先拷贝 ZIP，再写 DONE.json，确保主控看到 DONE.json 时产物已 100% 就绪
if DRIVE_MOUNTED and DRIVE_OUT_DIR:
    drive_zip = os.path.join(DRIVE_OUT_DIR, zip_name)
    drive_done = os.path.join(DRIVE_OUT_DIR, "DONE.json")
    shutil.copy2(zip_path, drive_zip)
    shutil.copy2(done_local, drive_done)
    print(f"[Drive] 产物与 DONE.json 已原子同步至: {DRIVE_OUT_DIR}")

if BROWSER_DOWNLOAD:
    try:
        from google.colab import files
        files.download(zip_path)
        print(f"[Download] 已触发浏览器下载: {zip_name}")
    except Exception as e:
        print(f"[Download] 浏览器自动下载未触发（可直接从 Drive 或左侧文件栏下载）: {e}")

# 跑完自动释放高价 GPU 运行时（仅在已安全同步到 Drive 且未走浏览器下载时自动断开，防止 A100 挂机白烧计算单元）
if AUTO_UNASSIGN and DRIVE_MOUNTED and not BROWSER_DOWNLOAD:
    import time
    print("[Runtime] 产物已安全落盘云盘，5 秒后自动释放 GPU 运行时以节省计算单元...")
    time.sleep(5)
    try:
        from google.colab import runtime
        runtime.unassign()
    except Exception as e:
        print(f"[Runtime] 自动释放运行时跳过: {e}")
"""

    metadata: dict = {
        "colab": {
            "provenance": [],
            "name": f"{job_id}.ipynb",
        },
        "kernelspec": {
            "name": "python3",
            "display_name": "Python 3",
        },
        "language_info": {
            "name": "python",
        },
    }
    if require_gpu:
        metadata["accelerator"] = "GPU"
        metadata["colab"]["gpuType"] = gpu_upper

    return {
        "nbformat": 4,
        "nbformat_minor": 5,
        "metadata": metadata,
        "cells": [
            {
                "cell_type": "markdown",
                "id": "cell-header",
                "metadata": {},
                "source": md_lines,
            },
            {
                "cell_type": "code",
                "id": "cell-setup",
                "execution_count": None,
                "metadata": {},
                "outputs": [],
                "source": to_source_lines(cell1_code),
            },
            {
                "cell_type": "code",
                "id": "cell-task",
                "execution_count": None,
                "metadata": {},
                "outputs": [],
                "source": to_source_lines(cell2_code),
            },
            {
                "cell_type": "code",
                "id": "cell-pack",
                "execution_count": None,
                "metadata": {},
                "outputs": [],
                "source": to_source_lines(cell3_code),
            },
        ],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Generate a standardized Colab + Google Drive dual-channel .ipynb."
    )
    parser.add_argument("--job-id", required=True, help="Unique job identifier (alphanumeric, _ or -)")
    parser.add_argument("--title", required=True, help="Human-readable notebook title")
    parser.add_argument("--gpu", default="A100", choices=["A100", "L4", "T4", "V100", "CPU"], help="Target Colab accelerator (default: A100)")
    parser.add_argument("--pip", default="", help="Space-separated pip packages to install")
    parser.add_argument("--description", default="", help="Optional markdown summary shown in Cell 0")
    parser.add_argument("--drive-root", default="Antigravity_Colab", help="Root folder under MyDrive")
    parser.add_argument("--no-browser-download", action="store_true", help="Disable google.colab.files.download fallback")
    parser.add_argument("--auto-unassign", action="store_true", help="Auto-unassign Colab runtime after atomic Drive sync (only when --no-browser-download is set)")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--script", help="Path to a Python script whose body writes artifacts to OUT_DIR")
    group.add_argument("--code", help="Inline Python snippet for small tasks")
    parser.add_argument("--output", required=True, help="Output .ipynb file path")

    args = parser.parse_args(argv)

    if args.script:
        script_path = Path(args.script)
        if not script_path.is_file():
            print(f"ERROR: script not found: {script_path}", file=sys.stderr)
            return 2
        task_code = script_path.read_text(encoding="utf-8")
    else:
        task_code = args.code

    nb = build_notebook(
        job_id=args.job_id,
        title=args.title,
        gpu=args.gpu,
        pip_packages=args.pip,
        task_code=task_code,
        drive_root=args.drive_root,
        browser_download=not args.no_browser_download,
        auto_unassign=args.auto_unassign,
        description=args.description,
    )

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(nb, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Generated Colab notebook: {out_path} ({len(nb['cells'])} cells, gpu={args.gpu})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
