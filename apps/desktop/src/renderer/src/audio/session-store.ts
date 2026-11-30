import { XraySession } from './xray-session';

/**
 * One listening session for the whole app: it survives workspace switches so a song keeps
 * playing (and being analysed) while you look at Studio or Live.
 */
let current: Promise<XraySession> | null = null;

export function getSession(): Promise<XraySession> {
  current ??= XraySession.create()
    .then(async (s) => {
      // --xray-file=<song> [--xray-seek=<s>] [--mute]: load a song on start, whichever workspace opens.
      if ('pulse' in window) {
        const args = await window.pulse.xrayArgs();
        if (args.file)
          await s.playFile(args.file.name, args.file.bytes.buffer as ArrayBuffer, {
            offsetSec: args.seek,
            mute: args.mute,
          });
      }
      return s;
    })
    .catch((e: unknown) => {
      current = null;
      throw e;
    });
  return current;
}
