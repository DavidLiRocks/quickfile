import { execFileSync } from 'node:child_process';

/** Window visibility, display frames and fullscreen replies are not valid UI
 * acceptance evidence while the console is locked. Never change lock policy. */
export function assertUnlockedSession() {
  const state = execFileSync('/usr/bin/swift', ['-e', 'import CoreGraphics; let s=CGSessionCopyCurrentDictionary() as? [String:Any] ?? [:]; print((s["CGSSessionScreenIsLocked"] as? Bool) == true ? "locked" : "unlocked")'], { encoding: 'utf8' }).trim();
  if (state !== 'unlocked') throw Error('NATIVE_UI_REQUIRES_UNLOCKED_SESSION: unlock macOS before native window acceptance; locked-window captures cannot establish a rendering failure.');
}
