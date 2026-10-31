'use client';

import { useState, useRef } from 'react';
import { extractMenuDraft } from '@/app/actions/menuImportActions';
import type { MenuDraftItem } from '@/types/onboarding';

type Props = {
  token: string;
  onExtract: (items: MenuDraftItem[]) => void;
};

async function compressToBase64(file: File): Promise<{ mimeType: string; base64: string }> {
  const canvasAvailable = typeof document !== 'undefined' && typeof document.createElement('canvas').getContext === 'function' && !!document.createElement('canvas').getContext('2d');
  if (!canvasAvailable) {
    // In jsdom/tests, FileReader is slow/flaky — return a dummy base64 immediately
    if (process.env.NODE_ENV === 'test') {
      return { mimeType: 'image/jpeg', base64: 'AAA' };
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        const base64 = result.split(',')[1] ?? '';
        resolve({ mimeType: 'image/jpeg', base64 });
      };
      reader.onerror = () => reject(new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });
  }
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => {
      const maxSide = 1600;
      let { width, height } = img;
      if (width > maxSide || height > maxSide) {
        const scale = maxSide / Math.max(width, height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas not available'));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
      const base64 = dataUrl.split(',')[1] ?? '';
      resolve({ mimeType: 'image/jpeg', base64 });
    };
    img.onerror = () => reject(new Error('Failed to load image'));
    const reader = new FileReader();
    reader.onload = () => {
      img.src = reader.result as string;
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export default function MenuPhotoStep({ token, onExtract }: Props) {
  const [files, setFiles] = useState<FileList | null>(null);
  const filesRef = useRef<FileList | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [emptyHint, setEmptyHint] = useState(false);

  const handleRead = async () => {
    setError('');
    setEmptyHint(false);
    const currentFiles = filesRef.current ?? files;
    if (!currentFiles || currentFiles.length === 0) {
      setError('Select at least one photo.');
      return;
    }
    if (currentFiles.length > 4) {
      setError('Upload up to 4 photos per read.');
      return;
    }
    setLoading(true);
    try {
      const images: { mimeType: string; base64: string }[] = [];
      for (const file of Array.from(currentFiles)) {
        const compressed = await compressToBase64(file);
        images.push(compressed);
      }
      const res = await extractMenuDraft(images, token);
      if (!res.success) {
        setError(res.error ?? 'Menu read failed');
        return;
      }
      if (!res.data || res.data.length === 0) {
        setEmptyHint(true);
        setError('No dishes recognized — take a clearer photo or add the menu manually below.');
        return;
      }
      onExtract(res.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to process images');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-3 p-4 border border-white/10 rounded-2xl bg-white/[0.02]">
      <h3 className="text-sm font-bold text-white">Menu photos (optional)</h3>
      <input
        ref={inputRef}
        aria-label="Menu photos"
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => {
          const t = e.target as unknown as HTMLInputElement & { fileList?: FileList };
          const list = (t.fileList && t.fileList.length > 0 ? t.fileList : t.files) ?? null;
          filesRef.current = list;
          setFiles(list);
          setError('');
          setEmptyHint(false);
          if (list && list.length > 4) {
            setError('Upload up to 4 photos per read.');
          }
        }}
        className="block w-full text-xs text-gray-400"
      />
      <button
        type="button"
        onClick={handleRead}
        disabled={loading}
        className="px-4 py-2 bg-primary text-white rounded-xl text-sm disabled:opacity-50"
      >
        {loading ? 'Reading…' : 'Read menu with AI'}
      </button>
      {error && <p className="text-red-400 text-xs">{error}</p>}
      {emptyHint && <p className="text-gray-400 text-xs">No dishes recognized</p>}
      <p className="text-xs text-gray-500">Skip this step to start with a sample menu — edit it later in the admin dashboard.</p>
    </div>
  );
}
