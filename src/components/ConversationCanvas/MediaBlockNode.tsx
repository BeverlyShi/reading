/**
 * MediaBlockNode.tsx — 卡片里的媒体方块（图片 / 音频 / 视频）
 *
 * 媒体方块 = 一个 atom 块级节点，attrs 里只有 mediaId / kind / ext / fileName，**不存路径、
 * 不存 asset URL**：路径是运行时按 app 数据目录算出来的（见 services/canvas/cardMedia.ts），
 * 写进 doc_json 就换台机器全断。渲染时现问一次、缓存在服务层。
 *
 * 插入是异步的：选中菜单项 → 弹系统文件选择器 → 拷贝 + 哈希（Rust）→ 才知道 mediaId。
 * 所以 insertMediaBlock 命令本身立刻返回 true，真正的插入落在 promise 里，位置用当场记下的
 * 快照 pos（用户在等文件选择器时还能继续打字，pos 可能已经越过文档尾，插入前要夹一下）。
 *
 * 音视频的原生控件要能点、能拖进度条，所以媒体容器带 nodrag nowheel——否则按住进度条会变成
 * 拖走整张卡、滚轮会变成画布缩放。
 */
import { useEffect, useState } from 'react';
import {
  Node, mergeAttributes, NodeViewWrapper, ReactNodeViewRenderer,
  type CommandProps, type Editor, type NodeViewProps, type Range, type RawCommands,
} from '@tiptap/react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { cardMediaSrc, pickAndImportCardMedia, type CardMediaKind } from '@/services/canvas/cardMedia';

export const MEDIA_BLOCK_NAME = 'mediaBlock';

/**
 * 命令签名。常规做法是 `declare module '@tiptap/core'` 扩 Commands，但本仓库只显式装了
 * @tiptap/react（core 是它的传递依赖，模块名在 src 里根本解析不到，augmentation 会报
 * TS2664），所以改成「注册时转一次类型 + 调用走这个薄封装」，把不安全的那一下收在本文件里。
 */
type MediaBlockCommands = {
  /** 弹文件选择器 → 导入 → 在光标处插一个媒体方块。range 给的是触发 `/` 的那段查询文本。 */
  insertMediaBlock: (kind: CardMediaKind, range?: Range) => boolean;
};

/** 注册时的形状：每个命令是「取参数 → 还一个 Command」的两段式（同 TipTap 的 RawCommands）。 */
type MediaBlockRawCommands = {
  insertMediaBlock: (kind: CardMediaKind, range?: Range) => (props: CommandProps) => boolean;
};

/** `/` 菜单的三个媒体项都走它（见 SlashMenu.tsx）。 */
export function insertMediaBlock(editor: Editor, kind: CardMediaKind, range?: Range): boolean {
  return (editor.commands as unknown as MediaBlockCommands).insertMediaBlock(kind, range);
}

/** attrs 可能来自旧文档 / 坏 JSON，读的时候一律兜一层（同画布层「坏值当没有」纪律）。 */
function readKind(value: unknown): CardMediaKind {
  return value === 'audio' || value === 'video' ? value : 'image';
}

/** 插入位置夹在文档范围内：等文件选择器的这几秒里用户可能已经把文档改短了。 */
export function clampInsertPos(pos: number, docSize: number): number {
  return Math.max(0, Math.min(pos, docSize));
}

function MediaBlockView({ node, selected, deleteNode }: NodeViewProps) {
  const mediaId = String(node.attrs.mediaId ?? '');
  const ext = String(node.attrs.ext ?? '');
  const kind = readKind(node.attrs.kind);
  const fileName = String(node.attrs.fileName ?? '');
  const [src, setSrc] = useState('');
  const [broken, setBroken] = useState(false);

  // 路径要问系统（appDataDir 是异步的），所以 URL 只能在挂载后补上；非桌面端拿回空串
  useEffect(() => {
    let alive = true;
    setBroken(false);
    if (!mediaId || !ext) {
      setSrc('');
      return;
    }
    void cardMediaSrc(mediaId, ext)
      .then(url => { if (alive) setSrc(url); })
      .catch(() => { if (alive) setSrc(''); });
    return () => { alive = false; };
  }, [mediaId, ext]);

  return (
    <NodeViewWrapper
      className={`media-block${selected ? ' media-block-selected' : ''}`}
      data-media-kind={kind}
    >
      {/* 工具条只有删除：媒体块没有「编辑数据」这回事，要换文件就删了重插 */}
      <div className="comp-block-bar media-block-bar" contentEditable={false}>
        <button
          type="button"
          className="comp-block-btn comp-block-btn-danger"
          title="删除这个媒体"
          onMouseDown={e => e.preventDefault()}
          onClick={() => deleteNode()}
        >
          <Trash2 className="h-3 w-3" strokeWidth={1.75} />
        </button>
      </div>
      <div className="media-block-body nodrag nowheel" contentEditable={false}>
        {broken ? (
          // 坏了只坏一格：文件被外部删了 / 换了目录，给一条明话，别让整张卡显得空了一块
          <div className="media-block-hint">文件缺失</div>
        ) : !src ? (
          <div className="media-block-hint">媒体不可用</div>
        ) : kind === 'audio' ? (
          <>
            <audio
              className="media-block-audio"
              controls
              preload="metadata"
              src={src}
              onError={() => setBroken(true)}
            />
            {fileName && <div className="media-block-name">{fileName}</div>}
          </>
        ) : kind === 'video' ? (
          <video
            className="media-block-video"
            controls
            preload="metadata"
            src={src}
            onError={() => setBroken(true)}
          />
        ) : (
          <img
            className="media-block-img"
            src={src}
            alt={fileName}
            onError={() => setBroken(true)}
          />
        )}
      </div>
    </NodeViewWrapper>
  );
}

/**
 * 导入 + 插入。取消（返回 null）什么都不做——用户点了「取消」，文档里不该多出任何东西。
 * 方块后面补一个空段落：atom 块后面没有可落光标的地方，插完就没法接着往下写。
 */
async function importAndInsert(
  editor: Editor,
  cardId: string,
  kind: CardMediaKind,
  pos: number,
): Promise<void> {
  try {
    const row = await pickAndImportCardMedia(cardId, kind);
    if (!row) return;
    const at = clampInsertPos(pos, editor.state.doc.content.size);
    editor.chain().focus().insertContentAt(at, [
      {
        type: MEDIA_BLOCK_NAME,
        attrs: { mediaId: row.id, kind: row.kind, ext: row.ext, fileName: row.fileName },
      },
      { type: 'paragraph' },
    ]).run();
  } catch (e) {
    // 超限 / 格式不支持 / 非桌面端：都是用户能看懂的原因，直说。
    // Tauri invoke 的拒绝值是**字符串**不是 Error，只认 Error 会把 Rust 侧的真实原因
    // 吞成一句笼统文案（"no such table" 这类就再也看不见了）。
    console.warn('[mediaBlock] 媒体导入失败', e);
    const msg = e instanceof Error ? e.message : typeof e === 'string' ? e : '媒体导入失败';
    toast.error(msg.startsWith('媒体导入失败') ? msg : `媒体导入失败：${msg}`);
  }
}

/**
 * 生成媒体方块扩展。cardId 在创建时钉死（同 compBlockExtRef 的做法）：编辑器只创建一次，
 * 去重范围是「单张卡」，这个 id 必须跟着扩展走。
 */
export function createMediaBlockExtension({ cardId }: { cardId: string }) {
  return Node.create({
    name: MEDIA_BLOCK_NAME,
    group: 'block',
    atom: true,
    selectable: true,
    draggable: false,

    addOptions() {
      return { cardId };
    },

    addAttributes() {
      return {
        mediaId: {
          default: '',
          parseHTML: el => el.getAttribute('data-media-id') ?? '',
          renderHTML: attrs => ({ 'data-media-id': String(attrs.mediaId ?? '') }),
        },
        kind: {
          default: 'image',
          parseHTML: el => readKind(el.getAttribute('data-media-kind')),
          renderHTML: attrs => ({ 'data-media-kind': readKind(attrs.kind) }),
        },
        ext: {
          default: '',
          parseHTML: el => el.getAttribute('data-media-ext') ?? '',
          renderHTML: attrs => ({ 'data-media-ext': String(attrs.ext ?? '') }),
        },
        fileName: {
          default: '',
          parseHTML: el => el.getAttribute('data-media-name') ?? '',
          renderHTML: attrs => ({ 'data-media-name': String(attrs.fileName ?? '') }),
        },
      };
    },

    parseHTML() {
      return [{ tag: 'div[data-media-block]' }];
    },

    renderHTML({ HTMLAttributes }) {
      return ['div', mergeAttributes(HTMLAttributes, { 'data-media-block': '' })];
    },

    addCommands() {
      const commands: MediaBlockRawCommands = {
        insertMediaBlock: (kind, range) => ({ editor, chain }) => {
          // 先把触发文本（含 /）删掉再记位置：文件选择器一开编辑器就失焦，
          // 等它回来读 selection 只会插到文末
          const c = chain().focus();
          if (range) c.deleteRange(range);
          c.run();
          void importAndInsert(editor, cardId, kind, editor.state.selection.from);
          return true;
        },
      };
      return commands as unknown as Partial<RawCommands>;
    },

    addNodeView() {
      return ReactNodeViewRenderer(MediaBlockView);
    },
  });
}
