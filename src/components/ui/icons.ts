/**
 * icons.ts — 语义图标表（规范见 docs/architecture/design-spec.md §3）
 *
 * 页面和 components/ui 底座都只从这里取图标，不直接 import 'lucide-react'（守门测试会拦）。
 * 一个含义只对应一个图标：要表达下面已有的含义，就用表里那个；表里没有的新含义，
 * 先在对应分组里加一行注明含义，再用。不要为同一个含义再加一个长得像的（PencilLine、
 * Link、Settings2、Sparkle、CircleAlert 之类已合并掉的同义图标，守门测试会拦）。
 *
 * 线宽不在这里管：App.css 的 `svg.lucide` 规则按尺寸给（10–12px 1px，14px 起 1.25px）。
 */

export type { LucideIcon, LucideProps } from 'lucide-react';

export {
  // ── 通用操作 ──────────────────────────────────────────────
  X, //                 关闭、清除、移除一项
  Plus, //              新建、添加
  Minus, //             减少、半选
  Trash2, //            删除
  Pencil, //            编辑、改名
  Copy, //              复制
  Check, //             确认、已选、已完成
  CheckCheck, //        全部标为已读
  Search, //            搜索
  SearchX, //           搜索无结果
  Ellipsis, //          更多（⋯ 菜单）
  ExternalLink, //      在浏览器里打开
  Share2, //            分享、导出给别人
  Download, //          下载、导出到本地
  Upload, //            上传、从本地选文件
  FileUp, //            导入文件
  RefreshCw, //         刷新、重新拉取
  RotateCcw, //         撤销、恢复
  RotateCw, //          重做、向右旋转
  History, //           往期、历史版本
  Eye, //               显示、标为已看
  EyeOff, //            隐藏、标为未看
  Pin, //               固定（实心 = 已固定）
  PinOff, //            取消固定
  Maximize2, //         展开到整屏
  LocateFixed, //       定位到当前
  Languages, //         切换语言
  LogOut, //            退出
  Unlink, //            解除链接
  Eraser, //            清除格式
  Bookmark, //          收录

  // ── 方向与展开 ─────────────────────────────────────────────
  ChevronDown, //       展开、下拉
  ChevronUp, //         收起
  ChevronLeft, //       上一个、返回
  ChevronRight, //      下一个、进入、树节点展开
  ChevronsLeft, //      折叠到最左
  ChevronsUpDown, //    可上下切换的选择器
  ArrowUp, //           上移、发送
  ArrowDown, //         下移、到底部
  ArrowRight, //        前往
  ArrowUpRight, //      跳到别处
  ArrowUpDown, //       排序
  ArrowUpToLine, //     插到上方
  ArrowDownToLine, //   插到下方
  ArrowLeftToLine, //   插到左边
  ArrowRightToLine, //  插到右边
  GripVertical, //      拖动手柄（竖）
  GripHorizontal, //    拖动手柄（横）
  PanelLeftClose, //    收起侧栏 / 文件树
  PanelLeft, //         开合左边的缩略图
  MoveHorizontal, //    适应宽度
  PanelLeftOpen, //     展开侧栏 / 文件树

  // ── 状态 ───────────────────────────────────────────────────
  LoaderCircle, //      加载中（配 animate-spin）
  TriangleAlert, //     警告、出错
  Lock, //              只读
  ShieldCheck, //       模块权限（允许读写数据、请助手做事）
  CircleDot, //         状态筛选、实况照片
  CircleHelp, //        助手在向你提问
  Info, //              一般提示（提示条）
  Clock, //             时间、最近
  AlarmClock, //        定时
  CalendarDays, //      日期

  // ── 导航与空间 ─────────────────────────────────────────────
  House, //             首页
  LayoutGrid, //        概览、卡片视图
  List, //              列表视图、无序列表
  Library, //           资料
  Inbox, //             待整理
  Rss, //               订阅
  Map, //               地图
  Folder, //            文件夹、主题
  FolderPlus, //        新建文件夹 / 主题
  FolderInput, //       移到文件夹
  FolderOpen, //        空主题、拖放落点（打开的文件夹）
  Hash, //              主题标签
  Settings, //          应用设置（只用在 14px 及以上）
  SlidersHorizontal, // 显示 / 阅读设置、管理（只用在 12px 及以上）
  ListFilter, //        筛选

  // ── 内容类型 ───────────────────────────────────────────────
  FileText, //          文档、页面
  FilePlus, //          新建页面
  File, //              本地文件、PDF
  FileCode, //          源文件
  Book as BookIcon, //  书（EPUB）；与组件名易撞，统一带 Icon 后缀
  BookOpen, //          原文、阅读
  BookText, //          主题说明
  BookPlus, //          导入成资料
  Globe, //             网页
  Link2, //             链接、网址
  Image as ImageIcon, // 图片；与 DOM 的 Image 撞名，统一带 Icon 后缀
  ImageOff, //          图片加载失败
  Images, //            照片集（只用在 12px 及以上）
  Video, //             视频
  AudioLines, //        音频（只用在 12px 及以上）
  Play, //              播放（播放器里实心）
  Pause, //             暂停
  Square, //            停止（实心）
  Paperclip, //         附件
  Lightbulb, //         概念、提示
  Users, //             实体（人物、组织）
  User, //              我、用户
  TextQuote, //         摘录、引用原文
  Quote, //             引用块
  Highlighter, //       高亮（阅读页划线）
  MessageSquare, //     笔记（阅读页里写在原文旁的想法；空心气泡，12px 也不糊）
  Blocks, //            模块（只用在 12px 及以上）
  Boxes, //             组件库（只用在 12px 及以上）
  Waypoints, //         线索、关系（只用在 12px 及以上）
  Brain, //             知识（只用在 12px 及以上）
  Sparkles, //          AI、让助手做（只用在 12px 及以上）
  SquarePen, //         新对话
  SquareTerminal, //    命令行工具调用
  Wrench, //            工具调用
  GraduationCap, //     学习计划（助手技能）
  ClipboardCheck, //    单元测评：出题、批改（助手技能）

  // ── 编辑器 ─────────────────────────────────────────────────
  Type, //              正文段落类型
  Pilcrow, //           段落
  Heading1,
  Heading2,
  Heading3,
  Bold,
  Italic,
  Strikethrough,
  Code, //              代码、看源码
  ListOrdered, //       有序列表
  ListTodo, //          待办列表
  Table as TableIcon, // 表格；与编辑器的 Table 撞名，统一带 Icon 后缀
  Sigma, //             公式
  AlignLeft,
  AlignCenter,
  AlignRight,
} from 'lucide-react';

/**
 * 小尺寸禁用：线条多、缩到 10px 会糊成一团的图标。守门测试读这张单子，
 * 拦住它们配 size-2.5 / size={10}。改单子要同步 design-spec §3。
 */
export const NO_TINY_ICONS = [
  'Settings', 'SlidersHorizontal', 'Sparkles', 'Brain', 'Waypoints', 'Blocks', 'Boxes', 'Images', 'AudioLines',
] as const;
