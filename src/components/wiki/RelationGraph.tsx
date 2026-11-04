import { X } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';

/** The small window hosts the shell's persistent map instance. */
export function RelationGraph({ onContainer, onClose }: {
  onContainer?: (element: HTMLDivElement | null) => void;
  onClose?: () => void;
}) {
  const { t } = useTranslation('map');
  return (
    <div className="relative w-full">
      {onClose && <button onClick={onClose} title={t('close')} aria-label={t('close')} className="absolute top-0 right-8 z-10 flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"><X className="size-3" /></button>}
      <div ref={onContainer} data-testid="relation-map-container" className="w-full min-w-0" />
    </div>
  );
}
