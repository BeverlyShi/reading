import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

// Mock the Sheet/Dialog components that SettingsContent depends on.
// SheetClose needs a Dialog context; we replace it with a plain button wrapper.
vi.mock('@/components/ui/sheet', () => ({
  SheetClose: ({ children, render }: any) => {
    // render prop pattern: <SheetClose render={<Button .../>}>children</SheetClose>
    // Just render the children as a button so clicks are testable.
    if (render) {
      const el = render;
      return el;
    }
    return <button type="button">{children}</button>;
  },
}));

import { SettingsContent } from '@/components/SettingsContent';

describe('SettingsContent', () => {
  const defaultProps = {
    fontFamily: 'serif',
    fontSize: 16,
    theme: 'light' as const,
    apiKeyDraft: '',
    proxyTokenDraft: '',
    onFontFamily: vi.fn(),
    onFontSize: vi.fn(),
    onTheme: vi.fn(),
    onApiKeyDraft: vi.fn(),
    onSaveApiKey: vi.fn(),
    onProxyTokenDraft: vi.fn(),
    onSaveProxyToken: vi.fn(),
  };

  it('renders font family options', () => {
    render(<SettingsContent {...defaultProps} />);
    expect(screen.getByText('字体')).toBeInTheDocument();
    expect(screen.getByText('Georgia')).toBeInTheDocument();
  });

  it('renders font size options', () => {
    render(<SettingsContent {...defaultProps} />);
    expect(screen.getByText('字号')).toBeInTheDocument();
  });

  it('renders theme options', () => {
    render(<SettingsContent {...defaultProps} />);
    expect(screen.getByText('主题')).toBeInTheDocument();
    expect(screen.getByText('浅色')).toBeInTheDocument();
    expect(screen.getByText('暖色')).toBeInTheDocument();
    expect(screen.getByText('深色')).toBeInTheDocument();
  });

  it('renders API Key input', () => {
    render(<SettingsContent {...defaultProps} apiKeyDraft="sk-test" />);
    const input = screen.getByPlaceholderText('sk-...');
    expect(input).toBeInTheDocument();
    expect(input).toHaveValue('sk-test');
  });

  it('calls onFontFamily when clicking a font', () => {
    const onFontFamily = vi.fn();
    render(<SettingsContent {...defaultProps} onFontFamily={onFontFamily} />);
    fireEvent.click(screen.getByRole('button', { name: 'Georgia' }));
    expect(onFontFamily).toHaveBeenCalled();
  });

  it('calls onFontSize when clicking a size', () => {
    const onFontSize = vi.fn();
    render(<SettingsContent {...defaultProps} onFontSize={onFontSize} />);
    const sizeBtn = screen.getAllByRole('button', { name: /^\d+$/ })[0];
    fireEvent.click(sizeBtn);
    expect(onFontSize).toHaveBeenCalled();
  });

  it('calls onTheme when clicking a theme', () => {
    const onTheme = vi.fn();
    render(<SettingsContent {...defaultProps} onTheme={onTheme} />);
    fireEvent.click(screen.getByRole('button', { name: /深色/ }));
    expect(onTheme).toHaveBeenCalledWith('dark');
  });

  it('calls onSaveApiKey when save button is clicked', () => {
    const onSaveApiKey = vi.fn();
    render(<SettingsContent {...defaultProps} onSaveApiKey={onSaveApiKey} />);
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(onSaveApiKey).toHaveBeenCalledOnce();
  });

  it('updates API key draft on input change', () => {
    const onApiKeyDraft = vi.fn();
    render(<SettingsContent {...defaultProps} onApiKeyDraft={onApiKeyDraft} />);
    const input = screen.getByPlaceholderText('sk-...');
    fireEvent.change(input, { target: { value: 'sk-newkey' } });
    expect(onApiKeyDraft).toHaveBeenCalledWith('sk-newkey');
  });
});
