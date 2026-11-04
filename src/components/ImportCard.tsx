import { BookPlus, Plus } from '@/components/ui/icons';
import { useTranslation } from "react-i18next";

interface ImportCardProps {
  onClick: () => void;
  isEmpty?: boolean;
}

export function ImportCard({ onClick, isEmpty = false }: ImportCardProps) {
  const { t } = useTranslation('import');
  return (
    <div className="flex flex-col gap-2 cursor-pointer" onClick={onClick}>
      <div className="aspect-[2/3] rounded-lg border-2 border-dashed border-border hover:border-primary/40 hover:bg-hover transition-colors flex flex-col items-center justify-center gap-2 text-muted-foreground">
        {isEmpty ? (
          <>
            <BookPlus className="size-4 opacity-50" />
            <span className="text-meta text-center px-2 leading-tight opacity-70">
              {t('card.importFirstBook')}
            </span>
          </>
        ) : (
          <Plus className="size-4" />
        )}
      </div>
    </div>
  );
}
