/** 在给定容器里找第 N 页：同屏可能挂着好几份 PDF，全局按 id 找会拿到别人的同号页 */
export function findPdfPage(container: ParentNode | null | undefined, page: number): HTMLElement | null {
  return container?.querySelector<HTMLElement>(`[id="pdf-page-${page}"]`) ?? null;
}
