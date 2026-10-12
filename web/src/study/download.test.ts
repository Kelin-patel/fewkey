// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadJson } from './download.ts';

const { createObjectURL, revokeObjectURL } = URL;

afterEach(() => {
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('downloadJson', () => {
  it('clicks a temporary download link for a JSON blob, then cleans up', async () => {
    vi.useFakeTimers();
    let blob: Blob | null = null;
    // jsdom does not implement object URLs.
    const create = vi.fn((b: Blob) => {
      blob = b;
      return 'blob:fake';
    });
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    const clicked: { href: string; download: string; attached: boolean }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push({ href: this.href, download: this.download, attached: this.isConnected });
    });

    downloadJson('P01_S1.json', { a: 1, b: [NaN] });

    expect(clicked).toEqual([{ href: 'blob:fake', download: 'P01_S1.json', attached: true }]);
    expect(document.querySelectorAll('a')).toHaveLength(0);
    expect(blob!.type).toBe('application/json');
    expect(await blob!.text()).toBe('{"a":1,"b":[null]}');
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith('blob:fake');
  });
});
