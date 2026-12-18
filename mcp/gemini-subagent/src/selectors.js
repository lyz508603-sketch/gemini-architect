// 网页端 Gemini 任务端选择器配置（独立维护，优先语言无关属性，兼容中英文）
export const SELECTORS = {
  // 主输入框（rich-textarea 内的 contenteditable 或 textarea）
  promptInput: [
    'rich-textarea div[contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]',
    'textarea[aria-label*="Prompt"], textarea[aria-label*="输入"]',
  ],

  // 发送按钮
  sendButton: [
    'button[aria-label*="Send"], button[aria-label*="发送"]',
    'button.send-button',
  ],

  // 停止生成按钮（生成中出现，兼容中英文与图标按钮）
  stopButton: [
    'button[aria-label*="Stop"], button[aria-label*="停止"]',
    'button[mattooltip*="Stop"], button[mattooltip*="停止"]',
    'button.stop-button',
    'button:has(mat-icon[fonticon="stop"])',
    'button:has(mat-icon[data-mat-icon-name="stop"])',
  ],

  // 模型选择器按钮与菜单项
  modelSelectorButton: [
    'button[data-test-id="bard-mode-menu-button"]',
    'button[aria-label*="model"], button[aria-label*="模型"]',
    'bard-mode-switcher button',
  ],
  modelMenuItem: [
    '[role="menuitem"]',
    '[role="option"]',
    '.mat-mdc-menu-item',
  ],

  // 上传附件：输入框旁的 + 按钮、上传菜单项、隐藏 file input、上传完成标记
  uploadPlusButton: [
    'button[aria-label*="Add files"], button[aria-label*="Upload"], button[aria-label*="添加文件"], button[aria-label*="上传"]',
    'uploader button',
  ],
  uploadFileMenuItem: [
    '[role="menuitem"]:has-text("Upload file"), [role="menuitem"]:has-text("上传文件")',
    'button:has-text("Upload file"), button:has-text("上传文件")',
  ],
  fileInput: 'input[type="file"]',
  // 上传中进度条/spinner（存在时表示还在上传）
  uploadingIndicator: [
    'mat-progress-spinner',
    '[role="progressbar"]',
    '.uploading-indicator',
  ],

  // 最新回复容器与底部操作栏（优先整条回复的复制按钮，排除代码块内部复制按钮）
  responseContainer: [
    'model-response',
    '.model-response-text',
    'message-content',
  ],
  responseCopyButton: [
    'message-actions button[aria-label*="Copy"], message-actions button[aria-label*="复制"]',
    'model-response copy-button button',
    'button[data-test-id="copy-button"]',
  ],
  copyButton: [
    'button[aria-label*="Copy"], button[aria-label*="复制"]',
    'button[mattooltip*="Copy"], button[mattooltip*="复制"]',
  ],

  // 新建对话按钮
  newChatButton: [
    'button[aria-label*="New chat"], button[aria-label*="新对话"], a[aria-label*="New chat"], a[aria-label*="新对话"]',
    '[data-test-id="new-chat-button"]',
  ],

  // 新对话页「对话 / 任务」模式切换按钮（强制切入任务模式）
  taskModeButton: [
    'button[role="tab"]:text-is("任务")',
    'button[role="tab"]:text-is("Task")',
    'button[role="tab"]:text-is("Tasks")',
    '[role="tab"]:text-is("任务")',
    '[role="tab"]:text-is("Task")',
    '[role="tab"]:text-is("Tasks")',
    'button:text-is("任务")',
    'button:text-is("Task")',
    'button:text-is("Tasks")',
    '[role="radio"]:has-text("任务")',
    '[role="radio"]:has-text("Task")',
  ],

  // 登录页特征（用于检测掉登录态）
  loginIndicators: [
    'a[href*="accounts.google.com/ServiceLogin"]',
    'button:has-text("Sign in"), button:has-text("登录")',
  ],
};
