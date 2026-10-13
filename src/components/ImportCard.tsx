import { Plus, BookPlus } from "lucide-react";
import { useTranslation } from "react-i18next";

interface ImportCardProps {
  onClick: () => void;
  isEmpty?: boolean;
}

export function ImportCard({ onClick, isEmpty = false }: ImportCardProps) {
  const { t } = useTranslation('import');
  return (
    <div className="flex flex-col gap-2 cursor-pointer" onClick={onClick}>
      <div className="aspect-[2/3] rounded-lg border-2 border-dashed border-border hover:border-primary/40 hover:bg-muted/50 transition-colors flex flex-col items-center justify-center gap-2 text-muted-foreground">
        {isEmpty ? (
          <>
            <BookPlus className="h-8 w-8 opacity-50" />
            <span className="text-[11px] text-center px-2 leading-snug opacity-70">
              {t('card.importFirstBook')}
            </span>
          </>
        ) : (
          <Plus className="h-7 w-7" />
        )}
      </div>
    </div>
  );
}
