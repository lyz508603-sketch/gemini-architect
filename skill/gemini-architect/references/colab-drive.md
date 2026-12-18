# Colab GPU + Google Drive 双通道算力外包闭环（v3.0）

本文档是 `gemini-architect` 技能的**重算力/音频/批量模型推理外包子规程**。当任务命中 Colab 分流条件时按本手册执行，做到「**开着 TUN 全自动云盘闭环，不开 TUN 零摩擦自动降级**」，绝不卡死流程，也不反复催促用户切换代理。

---

## 1. 适用边界（什么时候走 Colab，不和 Gemini / Flow 抢活）

| 任务类型 | 路由去向 | 原因 |
| :--- | :--- | :--- |
| 轻量小活 / 核心架构 / 关键逻辑 / 疑难排障与集成验收 | **主控亲自完成** | 上下文完整、工具链实时联动、质量最稳 |
| 边界清晰的大体量独立模块铺码 / 批量数据、测试与文档生成 | **`flash_lite` + 网页端 Gemini MCP** | 3 路并发提速、释放主控算力 |
| **通用视觉设计资产（插画 / 海报 / 场景 / 角色物体 / 高质感图标 / 拟物贴图）** | **`browser` 多窗口 Google Flow（默认直走）** | 出图质量高、2K 绿幕精抠、免配环境（纯几何/扁平 UI 控件留给 CSS/SVG 秒画） |
| **批量音频/配乐（MusicGen / TTS / 音效合成）** | **Colab GPU + Drive** | 开源音频模型需 T4/L4/A100 GPU |
| **指定开源权重微调/推理（SDXL / Flux / 自定义 LoRA）或大批量精抠（rembg / SAM2）** | **Colab GPU + Drive** | 需指定本地开源权重或百张级 GPU 批处理 |
| **模型微调 / 视频抽帧超分 / 重算力数据批处理** | **Colab GPU + Drive** | 本地算力不足或耗时长 |

> **并发红利**：Colab GPU 跑任务（通常 2~10 分钟）期间，主控不要干等，可并行派出 `flash_lite` 写配套业务代码，或派 `browser` 跑 Google Flow 美术资源。

---

## 2. 通道自动探测（1 步分流，绝不卡死）

准备外包 Colab 任务时，**禁止先跑 `gdrive readonly quota`**（共享 OAuth 项目配额较紧，易触发偶发 403 `RATE_LIMIT_EXCEEDED`）。统一执行轻量探活：

```powershell
gdrive readonly search --name-exact "Antigravity_Colab"
```

根据返回结果自动路由：

- **遇到 `RATE_LIMIT_EXCEEDED`（403）**：说明网络是通的，只是官方共享客户端瞬时限流；等待 3~5 秒重试 **1 次**，若仍限流再降级到通道 B。
- **返回成功（命中文件夹 ID 或空结果）** → **进入【通道 A：全自动云盘直连】**。
- **遇到 `502 Backend error` / `i/o timeout` / `needs authentication` / 用户拒绝写权限** → **立刻静默进入【通道 B：免 TUN 双保险兜底】**（用一句话说明已自动降级为免代理本地通道即可，**严禁反复要求用户开 TUN**）。

---

## 3. 统一目录与契约规范

- **云盘根目录**：`MyDrive/Antigravity_Colab/<job_id>/`
  - `<job_id>.ipynb`：上传的 Colab Notebook（**必须**指定 `--mime-type "application/vnd.google.colaboratory"`，否则 Drive 当普通 JSON 看，无法用 Colab 直接打开）。
  - `out/<job_id>_outputs.zip`：全部生成产物的打包文件。
  - `out/DONE.json`：**原子提交哨兵**（Notebook 严格在 ZIP 完整复制进 Drive 之后才写入 `DONE.json`，包含文件清单、字节大小、SHA256）。
  - `out/ERROR.json`：**失败诊断哨兵**（若核心脚本抛异常，自动写出异常类型与 traceback，主控拉回即可定位修复）。
- **本地工作目录**：`<workspace>/_colab_jobs/<job_id>/`（或当前项目下的临时目录），存放核心逻辑脚本 `task.py`、生成的 `<job_id>.ipynb` 以及拉回解压后的 `outputs/`。

---

## 4. 标准 Notebook 生成（严禁手搓脆弱 JSON）

不要手写大段 `.ipynb` JSON 字符串（极易转义出错或漏掉显存清理/哨兵逻辑）。始终先写一份干净的纯 Python 业务脚本 `task.py`（直接读取内置全局变量 `OUT_DIR`、`WORK_DIR`、`JOB_ID`，把产物写入 `OUT_DIR`），然后用自带脚手架一键封包：

```powershell
python <skill_dir>\scripts\make_colab_notebook.py `
  --job-id "<job_id>" `
  --title "<中文任务标题>" `
  --gpu A100 `
  --pip "diffusers transformers accelerate safetensors pillow rembg onnxruntime" `
  --script "<path\to\task.py>" `
  --output "<path\to\job.ipynb>"
```

### GPU 选型与防白烧计算单元策略
- **重任务默认抢 `A100`**：模型微调、大批量视频/图像后处理、MusicGen-medium/large 或高质量开源权重推理，默认 `--gpu A100`（脚手架内置 `GPU_VRAM_GB` 探测，即使临时没抢到 A100 被降级为 L4/T4 也能按实际显存自适应运行不崩溃）。
- **轻量 GPU 任务可选 `L4` / `T4`**：几段短音频或小批量抠图可用 `--gpu L4` 或 `T4` 省计算单元；若用户追求极速可直接上 `A100`。
- **通道 A 自动释放运行时**：使用全自动云盘通道时，建议加上 `--no-browser-download --auto-unassign`——Notebook 在确认 ZIP 和 `DONE.json` 原子写入 Drive 5 秒后自动调用 `runtime.unassign()` 释放 A100，**彻底杜绝跑完挂机白烧计算单元**！

脚手架会自动生成 4 个标准化 Cell：
1. **Markdown 说明**：任务说明、推荐 GPU（`T4` / `L4` / `A100` / `CPU`）与 `Ctrl+F9` 一键运行提示。
2. **环境校验 + 依赖安装 + 温和 Drive 挂载**：校验 CUDA（要求 GPU 但未开 GPU 时清晰报错，防止 CPU 空转）、安装 pip 依赖、`try/except` 挂载 Google Drive（用户跳过挂载或未授权时自动降级本地输出，不中断任务）。
3. **核心任务脚本 + 异常捕获 + 显存回收**：执行 `task.py`，报错时自动输出 `ERROR.json`（并尽量同步到 Drive），结束后执行 `gc.collect()` 与 `torch.cuda.empty_cache()`。
4. **打包 + 原子回传**：扫描 `OUT_DIR` 生成清单，打包 `<job_id>_outputs.zip`；若 Drive 已挂载，**先拷 ZIP 再写 `DONE.json`**；同时默认执行 `google.colab.files.download` 作为浏览器双保险（通道 A 下如不需要浏览器弹出下载，可传 `--no-browser-download`）。

---

## 5. 执行流程

### 通道 A：全自动云盘直连（`gdrive` 可用时）

1. **准备云盘目录**（严格遵循官方 `gdrive` 技能权限规则：首次 `mutate` 遇到权限策略拦截时，先用 `ask_custom_permission` 申请对应 grant，切勿绕过）：
   - 若 `Antigravity_Colab` 不存在：`gdrive mutate mkdir "Antigravity_Colab"`，记录 `ROOT_ID`。
   - 创建本次任务子目录：`gdrive mutate mkdir "<job_id>" --parent <ROOT_ID>`，记录 `JOB_FOLDER_ID`。
2. **上传为原生 Colab Notebook**：
   ```powershell
   gdrive mutate upload "<local_ipynb>" --mime-type "application/vnd.google.colaboratory" --parent <JOB_FOLDER_ID>
   ```
   记录返回的 `FILE_ID`，拼出直达链接：
   `https://colab.research.google.com/drive/<FILE_ID>`
   （若需迭代修改同一个 Notebook，使用 `gdrive mutate update <FILE_ID> "<local_ipynb>" --mime-type "application/vnd.google.colaboratory"` 原地更新，链接不变！）
3. **触发云端 GPU 运行**：
   - 将直达链接提供给用户（点击打开 → 确认右上角 GPU 运行时 → `Ctrl+F9` 全部运行）；或在用户明确授权使用浏览器自动化时，派 `browser` 子代理打开直达链接协助运行（若遇 Google 登录/Drive 授权弹窗，必须暂停交由用户亲自点选确认）。
4. **低频验收与拉回落盘**（**严禁高频轮询 `gdrive`**，避免触发共享配额限流）：
   - 等用户告知跑完，或间隔 **45~60 秒**查一次子目录：
     ```powershell
     gdrive readonly search --parent-id <JOB_FOLDER_ID> --name-exact "out"
     ```
     拿到 `OUT_FOLDER_ID` 后列目录：
     ```powershell
     gdrive readonly ls <OUT_FOLDER_ID> --max 20
     ```
   - 若出现 `ERROR.json`：先 `gdrive readonly download <ERROR_ID> --out <local>/ERROR.json` 读取报错，修复 `task.py` → 重新生成 `.ipynb` → `gdrive mutate update` 原地更新后重跑。
   - 若出现 `DONE.json` 与 `<job_id>_outputs.zip`：
     1. 下载 `DONE.json` 和 ZIP 到本地；
     2. 校验 ZIP 解压后的文件数、非空与 SHA256；
     3. 装配到目标项目目录并汇报结果。

### 通道 B：免 TUN 双保险兜底（`gdrive` 不可用/502 时）

1. 同样使用 `make_colab_notebook.py` 生成标准 `.ipynb` 到本地（**保留默认的浏览器自动下载开关**，不要加 `--no-browser-download`）。
2. 给用户清晰的一句话指引：
   - 直接给出本地 `.ipynb` 点击链接，提示拖入 `https://colab.research.google.com`（选择对应 GPU 后按 `Ctrl+F9`）。
   - Notebook 跑完会自动触发浏览器下载 `<job_id>_outputs.zip`（若用户在 Colab 里点了挂载 Drive，同时也会自动在云盘 `MyDrive/Antigravity_Colab/<job_id>/out/` 留一份备份）。
3. 用户把下载好的 ZIP 丢进工作区（或告知下载路径）后，主控立刻本地解压、校验 `DONE.json` 清单并自动装配进项目。

---

## 6. 安全与运维铁律

- **绝不把 API Key / 隐私凭据硬编码进 `.ipynb`**：Notebook 会上传到云盘；如任务需要 HuggingFace Token 等，改用 Colab `userdata.get('HF_TOKEN')` 或运行时提示输入。
- **绝不擅自删除云盘文件**：禁止调用 `gdrive mutate trash` / `empty-trash` / `share --type anyone`，除非用户明确提出。
- **控制单次 Notebook 运行时长与显存**：多阶段任务（如先 SDXL 生图再 MusicGen 配乐）必须在阶段间显式 `del pipe; gc.collect(); torch.cuda.empty_cache()`，避免 T4 15GB 显存 OOM。
