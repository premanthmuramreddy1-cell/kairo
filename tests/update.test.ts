import { describe, expect, it } from 'vitest';
import { pickDownload } from '@kairo/core';

const assets = ['mac-apple-silicon', 'mac-intel', 'windows-x64'].map((b) => ({ name: `Kairo-1.5.0-${b}.zip` }));
const name = (platform: string, arch: string, files = assets) => pickDownload(files, platform, arch)?.name;

describe('update download', () => {
  it('offers each computer the build that runs on it', () => {
    expect(name('darwin', 'arm64')).toBe('Kairo-1.5.0-mac-apple-silicon.zip');
    expect(name('darwin', 'x64')).toBe('Kairo-1.5.0-mac-intel.zip');
    expect(name('win32', 'x64')).toBe('Kairo-1.5.0-windows-x64.zip');
    expect(name('win32', 'arm64')).toBe('Kairo-1.5.0-windows-x64.zip');
  });

  it('offers nothing rather than a build for another computer', () => {
    expect(name('linux', 'x64')).toBeUndefined();
    expect(name('win32', 'x64', [{ name: 'Kairo-1.4.0-mac.zip' }])).toBeUndefined();
    expect(name('darwin', 'x64', [assets[0]])).toBeUndefined();
  });
});
