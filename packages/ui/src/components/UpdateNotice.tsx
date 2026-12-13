import { useEffect, useState } from 'react';

// Desktop only: a small notice when a newer Kairo has been released.
interface Updater {
  checkUpdate?: () => Promise<{ version: string } | null>;
  openUpdate?: () => Promise<void>;
}

export function UpdateNotice() {
  const [version, setVersion] = useState<string>();
  const [later, setLater] = useState(false);
  const kairo = (window as unknown as { kairo?: Updater }).kairo;
  useEffect(() => {
    const check = () => kairo?.checkUpdate?.().then((u) => u && setVersion(u.version), () => {});
    // The app is still starting when this first mounts, so ask a few seconds later, then every 6 hours.
    const first = setTimeout(check, 4_000);
    const every = setInterval(check, 6 * 3_600_000);
    return () => (clearTimeout(first), clearInterval(every));
  }, []);
  if (!version || later) return null;
  return (
    <div className="update-notice" role="status">
      <span>Kairo {version} is ready.</span>
      <button onClick={() => void kairo?.openUpdate?.()}>Download</button>
      <button className="ghost" onClick={() => setLater(true)}>
        Later
      </button>
    </div>
  );
}
