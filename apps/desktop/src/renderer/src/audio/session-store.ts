import { XraySession } from './xray-session';

/**
 * One listening session for the whole app: it survives workspace switches so a song keeps
 * playing (and being analysed) while you look at Studio or Live.
 */
let current: Promise<XraySession> | null = null;

export function getSession(): Promise<XraySession> {
  current ??= XraySession.create().catch((e: unknown) => {
    current = null;
    throw e;
  });
  return current;
}
