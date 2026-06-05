import { useCallback, useEffect, useState } from 'react';
import { useMindmapStore } from '@/stores/mindmapStore';
import { useTranslationStore } from '@/stores/translationStore';
import { useBookImportPipeline } from '@/hooks/useBookImportPipeline'; // 重新启用：仅跑 Phase1 分块+向量化，Phase2 AI 已在 hook 内注释 (BEV-112)
import type { Book } from '@/types/book';

export type RightPanel = 'mindmap' | 'chat' | 'knowledgegraph' | 'canvas';

interface UseMindmapPanelInput {
  book: Book | undefined | null;
  getBook: () => Book | null;
  ready: boolean;
}

export function useMindmapPanel({ book, getBook: _getBook, ready }: UseMindmapPanelInput) {
  const panelOpen = useMindmapStore(s => s.panelOpen);
  const loadMindmap = useMindmapStore(s => s.loadMindmap);
  const setPanelOpen = useMindmapStore(s => s.setPanelOpen);
  const markChapterRead = useMindmapStore(s => s.markChapterRead);
  const setBubble = useTranslationStore(s => s.setBubble);
  const [activeRightPanel, setActiveRightPanel] = useState<RightPanel>('mindmap');
  const [previousRightPanel, setPreviousRightPanel] = useState<RightPanel | null>(null);
  const [inspiredText, setInspiredText] = useState<string | null>(null);

  const showRightPanel = useCallback((panel: RightPanel) => {
    if (panelOpen && activeRightPanel !== panel) {
      setPreviousRightPanel(activeRightPanel);
    } else if (!panelOpen) {
      setPreviousRightPanel(null);
    }
    setActiveRightPanel(panel);
    setPanelOpen(true);
  }, [activeRightPanel, panelOpen, setPanelOpen]);

  const closeRightPanel = useCallback(() => {
    if (previousRightPanel) {
      setActiveRightPanel(previousRightPanel);
      setPreviousRightPanel(null);
      return;
    }
    setPanelOpen(false);
  }, [previousRightPanel, setPanelOpen]);

  const handleReaderMindmapClick = useCallback(() => {
    if (panelOpen && activeRightPanel === 'mindmap') {
      setPanelOpen(false);
      setPreviousRightPanel(null);
      return;
    }
    showRightPanel('mindmap');
  }, [activeRightPanel, panelOpen, setPanelOpen, showRightPanel]);

  const handleReaderKgClick = useCallback(() => {
    if (panelOpen && activeRightPanel === 'knowledgegraph') {
      setPanelOpen(false);
      setPreviousRightPanel(null);
      return;
    }
    showRightPanel('knowledgegraph');
  }, [activeRightPanel, panelOpen, setPanelOpen, showRightPanel]);

  const handleCanvasClick = useCallback(() => {
    if (panelOpen && activeRightPanel === 'canvas') {
      setPanelOpen(false);
      setPreviousRightPanel(null);
      return;
    }
    showRightPanel('canvas');
  }, [activeRightPanel, panelOpen, setPanelOpen, showRightPanel]);

  const handleActionBarInspire = useCallback((selectedText?: string) => {
    setBubble({ showActionBar: false });
    if (selectedText && selectedText.trim()) {
      setInspiredText(selectedText.trim());
    }
    // Left panel opening is handled by the caller
  }, [setBubble]);

  // Phase1 分块 + SiliconFlow 向量化（RAG 依赖），Phase2 AI 已在 hook 内注释 (BEV-112)
  useBookImportPipeline(book ?? null, _getBook, ready);

  useEffect(() => {
    if (!ready || !book) return;
    loadMindmap(book.id);
    setPanelOpen(false);
  }, [ready, book?.id, loadMindmap, setPanelOpen]);

  return {
    panelOpen,
    activeRightPanel,
    markChapterRead,
    showRightPanel,
    closeRightPanel,
    handleReaderMindmapClick,
    handleReaderKgClick,
    handleCanvasClick,
    handleActionBarInspire,
    inspiredText,
  };
}
