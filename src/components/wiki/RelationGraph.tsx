import { X } from 'lucide-react';

/** The small window hosts the shell's persistent map instance. */
export function RelationGraph({ onContainer, onClose }: {
  onContainer?: (element: HTMLDivElement | null) => void;
  onClose?: () => void;
}) {
  return (
    <div className="relative w-full">
      {onClose && <button onClick={onClose} title="关闭" aria-label="关闭" className="absolute top-0 right-8 z-10 flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"><X className="h-3.5 w-3.5" /></button>}
      <div ref={onContainer} data-testid="relation-map-container" className="w-full min-w-0" />
    </div>
  );
}
