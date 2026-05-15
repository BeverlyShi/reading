import { useState } from 'react';
import './App.css';
import { BookshelfPage } from './pages/BookshelfPage';
import { ReaderPage } from './pages/ReaderPage';
import { VocabularyPage } from './pages/VocabularyPage';
import { Toaster } from '@/components/ui/sonner';

type AppView =
  | { page: 'bookshelf' }
  | { page: 'reader'; bookId: string }
  | { page: 'vocabulary' };

function App() {
  const [view, setView] = useState<AppView>({ page: 'bookshelf' });

  return (
    <>
      {view.page === 'bookshelf' && (
        <BookshelfPage
          onOpenBook={id => setView({ page: 'reader', bookId: id })}
          onOpenVocabulary={() => setView({ page: 'vocabulary' })}
        />
      )}
      {view.page === 'reader' && (
        <ReaderPage
          bookId={view.bookId}
          onClose={() => setView({ page: 'bookshelf' })}
        />
      )}
      {view.page === 'vocabulary' && (
        <VocabularyPage onClose={() => setView({ page: 'bookshelf' })} />
      )}
      <Toaster />
    </>
  );
}

export default App;
