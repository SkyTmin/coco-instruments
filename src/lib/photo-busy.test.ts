// @vitest-environment jsdom
import { createElement } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { Attachment } from '@/types';

// v2.183: the form must know the photo is still uploading, else «Сохранить» drops it.
let finish: (a: Attachment) => void = () => {};
vi.mock('@/lib/images', () => ({
  attachmentHref: () => '',
  formatBytes: () => '',
  MAX_IMAGE_SOURCE_SIZE: 1,
  fileToAttachment: () => new Promise<Attachment>((res) => (finish = res)),
}));
vi.mock('@/components/CropProvider', () => ({
  useCrop: () => async (files: File[]) => files,
}));
vi.mock('@/lib/haptics', () => ({ notifyWarning: () => {}, selectionChanged: () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('v2.183: PhotoPicker reports the upload', () => {
  it('onBusy true while uploading, false after; onChange gets the photo', async () => {
    const { PhotoPicker } = await import('@/components/PhotoPicker');
    const busy: boolean[] = [];
    const onChange = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(createElement(PhotoPicker, { onChange, onBusy: (b: boolean) => busy.push(b) }));
    });
    const input = host.querySelector('input[type=file]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(busy.at(-1)).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => {
      finish({ id: 'p', name: 'a.jpg', type: 'image/jpeg', size: 1 } as Attachment);
    });
    expect(busy.at(-1)).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    root.unmount();
  });
});
