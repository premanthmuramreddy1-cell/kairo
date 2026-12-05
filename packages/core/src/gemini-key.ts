import { randomBytes } from 'node:crypto';

// After Google sign-in: a Gemini API key in the user's own Google Cloud project, so usage is on their account.
// Reuses a project named "Kairo" and a key named "Kairo" when they already exist, so signing in again adds nothing.
const CRM = 'https://cloudresourcemanager.googleapis.com/v3';
const SU = 'https://serviceusage.googleapis.com/v1';
const KEYS = 'https://apikeys.googleapis.com/v2';
const GEMINI = 'generativelanguage.googleapis.com';
const NAME = 'Kairo';

interface Operation {
  name: string;
  done?: boolean;
  error?: { message?: string };
  response?: Record<string, any>;
}

// Google's errors, in words that say what to do.
export function plainSetupError(msg: string): Error {
  if (/terms of service/i.test(msg))
    return new Error(
      "Google Cloud's terms are not accepted on this account yet. Open console.cloud.google.com once, accept them, then sign in again.",
    );
  if (/has not been used in project|SERVICE_DISABLED|is disabled/i.test(msg))
    return new Error(
      "Kairo's Google sign-in app is missing an API. In its Google Cloud project, turn on the Cloud Resource Manager, Service Usage and API Keys APIs.",
    );
  if (/quota|exceeded|limit/i.test(msg))
    return new Error(
      'This Google account has reached its project limit. Delete an unused project at console.cloud.google.com, then sign in again.',
    );
  return new Error(`Google could not set up your Gemini key: ${msg}`);
}

export async function createGeminiKey(
  token: string,
  opts: {
    fetch?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    project?: string; // the project this Kairo created at an earlier sign-in; nothing else is reused
  } = {},
): Promise<{ key: string; project: string }> {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const call = async (url: string, body?: unknown) => {
    const res = await doFetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) throw plainSetupError(j.error?.message || `${res.status} ${res.statusText}`);
    return j;
  };
  // Long-running calls: about a minute at most, then a plain timeout.
  const wait = async (base: string, op: Operation) => {
    for (let i = 0; !op.done; i++) {
      if (i === 40)
        throw new Error('Google is taking too long to set up your key. Sign in again in a minute.');
      await sleep(1500);
      op = await call(`${base}/${op.name}`);
    }
    if (op.error) throw plainSetupError(op.error.message ?? 'unknown error');
    return op.response ?? {};
  };

  const found = await call(
    `${CRM}/projects:search?query=${encodeURIComponent(`displayName:${NAME} state:ACTIVE`)}`,
  );
  // The search matches loosely, so only a project named exactly "Kairo" is reused.
  // Only a project this Kairo made before is reused: a project someone else named "Kairo" (in a shared
  // organisation, say) is never adopted, so the key is always billed to and owned by this user.
  let project: string | undefined = opts.project
    ? found.projects?.find((p: any) => p.projectId === opts.project)?.projectId
    : undefined;
  if (!project) {
    const projectId = `kairo-${randomBytes(4).toString('hex')}`; // 6-30 chars, lowercase, starts with a letter
    project =
      (await wait(CRM, await call(`${CRM}/projects`, { projectId, displayName: NAME })))
        .projectId ?? projectId;
  }
  await wait(
    SU,
    await call(`${SU}/projects/${project}/services:batchEnable`, {
      serviceIds: [GEMINI, 'apikeys.googleapis.com'],
    }),
  );

  const keysUrl = `${KEYS}/projects/${project}/locations/global/keys`;
  // Only a "Kairo" key that is restricted to Gemini is reused; an unrestricted key with that name is left alone.
  let key: string | undefined = (await call(keysUrl)).keys?.find(
    (k: any) =>
      k.displayName === NAME &&
      k.restrictions?.apiTargets?.some((t: { service?: string }) => t.service === GEMINI),
  )?.name;
  if (!key)
    key = (
      await wait(
        KEYS,
        await call(keysUrl, {
          displayName: NAME,
          restrictions: { apiTargets: [{ service: GEMINI }] },
        }),
      )
    ).name;
  if (!key) throw new Error('Google created the key but did not say its name. Sign in again.');
  const { keyString } = await call(`${KEYS}/${key}/keyString`);
  if (typeof keyString !== 'string' || !keyString)
    throw new Error('Google did not return the key. Sign in again.');
  return { key: keyString, project: project as string }; // set above: found or created
}
