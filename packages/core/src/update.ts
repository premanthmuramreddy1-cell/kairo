// The download for this computer among a release's files, named like Kairo-1.5.0-mac-intel.zip.
// Undefined when there is none, so the caller opens the release page instead of a build that cannot run.
export function pickDownload<T extends { name?: string }>(assets: T[], platform: string, arch: string): T | undefined {
  const build =
    platform === 'win32' ? 'windows-x64' : platform !== 'darwin' ? undefined : arch === 'arm64' ? 'mac-apple-silicon' : 'mac-intel';
  return build ? assets.find((a) => a.name?.endsWith(`-${build}.zip`)) : undefined;
}
