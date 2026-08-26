/**
 * CompBlockNode.tsx — 卡片里的组件方块（画布交互重构 · 批 2）
 *
 * 组件方块 = 一个 atom 块级节点，内容是沙箱 iframe 跑的自包含 HTML/CSS/JS。
 *
 * 插入即快照：body / height / fields 全文进 attrs，随 doc_json 一起落库。所以库里把这个
 * 组件改了、删了，画布上已插入的方块照常渲染——用户写下的东西不该被别处的编辑波及。
 * 代价是同一个组件插十次就存十份代码；组件体本就是几 KB 的量级，这个交换很划算。
 *
 * 第一档只做纯展示：iframe 上 pointer-events:none，点击 / 滚轮一律穿透给卡片，
 * 组件内部的交互（按钮、输入）本期不接——数据只从「编辑数据」表单单向流进去。
 *
 * 「编辑数据」要弹的表单归卡片（WritingCardNode）管：表单是 Dialog，活在编辑器之外。
 * 走 hostRef 而不是 configure 传函数，同 createSlashMenuExtension 的理由——编辑器只创建
 * 一次，直接传函数会把首帧的闭包永久钉死在扩展里。
 */
import { useEffect, useRef } from 'react';
import {
  Node, mergeAttributes, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps,
} from '@tiptap/react';
import { Pencil, Trash2 } from 'lucide-react';
import type { JsonObject } from '@reading/core/presentation';
import {
  DEFAULT_COMPONENT_HEIGHT, buildComponentSrcdoc, normalizeFields, type ComponentField,
} from '@/services/canvas/componentManifest';
import { normalizeJsonObject } from '@/services/canvas/types';
import { useCanvasStyleStore } from '@/stores/canvasStyleStore';
import { readCanvasTokens } from './canvasTokens';

export const COMP_BLOCK_NAME = 'compBlock';

/** 一次「编辑数据」请求：卡片据此弹表单，确认后把新数据写回 attrs。 */
export interface CompBlockEditRequest {
  compName: string;
  fields: ComponentField[];
  data: JsonObject;
  onConfirm: (data: JsonObject) => void;
}

export interface CompBlockHost {
  requestEditData: (req: CompBlockEditRequest) => void;
}

export type CompBlockHostRef = { current: CompBlockHost | null };

/** attrs 里的东西可能来自旧文档 / 坏 JSON，读的时候一律兜一层（同画布层「坏值当没有」纪律）。 */
export function readComponentData(value: unknown): JsonObject {
  return normalizeJsonObject(value);
}

function CompBlockView({ node, extension, updateAttributes, deleteNode }: NodeViewProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const compName = String(node.attrs.compName ?? '');
  const body = String(node.attrs.body ?? '');
  const height = Number(node.attrs.height) > 0 ? Number(node.attrs.height) : DEFAULT_COMPONENT_HEIGHT;
  const fields = normalizeFields(node.attrs.fields);
  const data = readComponentData(node.attrs.data);
  // 依赖用序列化后的字符串：data 是对象，每次渲染都是新身份，直接进依赖数组会每帧重灌 iframe
  const dataKey = JSON.stringify(data);
  // token 同理：沙箱继承不到应用的 :root，得把宿主此刻的取值送进去；序列化成 key 一并进依赖，
  // 主题一换值就变，srcdoc 跟着重建（画布资产 V2.1 · 批 1）。样式预设的覆盖是写在画布容器 /
  // 卡片节点上的内联变量（批 3），所以真正要送进去的是**从自己这个元素上读到的**计算值——
  // 那已经是「主题 ⊕ 画布预设 ⊕ 预览覆盖 ⊕ 区域预设」合并之后的结果；这里的 key 只作重建信号。
  const tokenKey = JSON.stringify(readCanvasTokens());
  const styleSignature = useCanvasStyleStore(s => s.signature);

  // srcdoc 用 JS property 赋值而不是 React 的 srcDoc 属性：属性写法在 React 复用 DOM 节点时
  // 不保证触发重新加载，方块换了数据却还显示旧内容。
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    frame.srcdoc = buildComponentSrcdoc(
      body,
      JSON.parse(dataKey) as JsonObject,
      readCanvasTokens(frame),
    );
  }, [body, dataKey, tokenKey, styleSignature]);

  const host = (extension.options as { hostRef?: CompBlockHostRef }).hostRef;

  return (
    <NodeViewWrapper className="comp-block" data-comp-name={compName}>
      {/* 工具条：hover 才显形，contentEditable=false 免得点一下就把光标塞进按钮里 */}
      <div className="comp-block-bar" contentEditable={false}>
        <button
          type="button"
          className="comp-block-btn"
          title="编辑数据"
          onMouseDown={e => e.preventDefault()}
          onClick={() => host?.current?.requestEditData({
            compName,
            fields,
            data,
            onConfirm: next => updateAttributes({ data: next }),
          })}
        >
          <Pencil className="h-3 w-3" strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className="comp-block-btn comp-block-btn-danger"
          title="删除这个方块"
          onMouseDown={e => e.preventDefault()}
          onClick={() => deleteNode()}
        >
          <Trash2 className="h-3 w-3" strokeWidth={1.75} />
        </button>
      </div>
      {body ? (
        <iframe
          ref={frameRef}
          className="comp-block-frame"
          sandbox="allow-scripts"
          scrolling="no"
          title={compName || '组件'}
          style={{ height }}
        />
      ) : (
        // 坏了只坏一格：快照里没有组件体（文档被外部改坏）时给一条明话，别整张卡崩掉
        <div className="comp-block-broken">组件加载失败 · 数据快照已损坏</div>
      )}
    </NodeViewWrapper>
  );
}

/**
 * 生成组件方块扩展。attrs 是这个节点的全部身家——TipTap 会把它们原样序列化进 doc_json，
 * 重新加载卡片时也就原样还原，不需要另开一张「已插入组件」的表。
 */
export function createCompBlockExtension(hostRef: CompBlockHostRef) {
  return Node.create({
    name: COMP_BLOCK_NAME,
    group: 'block',
    atom: true,
    selectable: true,
    draggable: false,

    addOptions() {
      return { hostRef };
    },

    addAttributes() {
      return {
        compName: {
          default: '',
          parseHTML: el => el.getAttribute('data-comp-name') ?? '',
          renderHTML: attrs => ({ 'data-comp-name': String(attrs.compName ?? '') }),
        },
        height: {
          default: DEFAULT_COMPONENT_HEIGHT,
          parseHTML: el => Number(el.getAttribute('data-comp-height')) || DEFAULT_COMPONENT_HEIGHT,
          renderHTML: attrs => ({ 'data-comp-height': String(attrs.height ?? DEFAULT_COMPONENT_HEIGHT) }),
        },
        fields: {
          default: [] as ComponentField[],
          parseHTML: el => normalizeFields(safeJson(el.getAttribute('data-comp-fields'))),
          renderHTML: attrs => ({ 'data-comp-fields': JSON.stringify(attrs.fields ?? []) }),
        },
        body: {
          default: '',
          parseHTML: el => el.getAttribute('data-comp-body') ?? '',
          renderHTML: attrs => ({ 'data-comp-body': String(attrs.body ?? '') }),
        },
        data: {
          default: {} as JsonObject,
          parseHTML: el => readComponentData(safeJson(el.getAttribute('data-comp-data'))),
          renderHTML: attrs => ({ 'data-comp-data': JSON.stringify(attrs.data ?? {}) }),
        },
      };
    },

    parseHTML() {
      return [{ tag: 'div[data-comp-block]' }];
    },

    renderHTML({ HTMLAttributes }) {
      return ['div', mergeAttributes(HTMLAttributes, { 'data-comp-block': '' })];
    },

    addNodeView() {
      return ReactNodeViewRenderer(CompBlockView);
    },
  });
}

function safeJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
