// How this browser names itself to the plane: "platform · browser" (e.g.
// "iPhone · Safari"). Used for a remote-session pairing (tabs/Sessions.tsx) and
// for a push device (push.ts), so one browser has one name in both lists.
export function defaultDeviceLabel(): string {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const touchMac = /Macintosh/.test(ua) && typeof navigator !== "undefined" && navigator.maxTouchPoints > 1;
  const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || touchMac ? "iPad" : /Android/.test(ua) ? "Android"
    : /Macintosh|Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS"
    : /Linux/.test(ua) ? "Linux" : "browser";
  const browser = /Edg(e|A|iOS)?\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera"
    : /Firefox\/|FxiOS/.test(ua) ? "Firefox" : /YaBrowser/.test(ua) ? "Yandex Browser"
    : /CriOS|Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return browser ? `${device} · ${browser}` : device;
}

/** iPhone / iPad (an iPad says "Macintosh" but has touch). */
export function isIOS(): boolean {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/** The browser's word for its platform, as an older key's label has it
 *  (navigator.platform: "MacIntel", "Win32", "Linux x86_64"). A newer key is
 *  labelled "Mac · Chrome" already. */
export const platformWord = (label: string): string => {
  if (!label || label.includes(" · ")) return label;
  const words: [RegExp, string][] = [[/^Mac/i, "Mac"], [/^Win/i, "Windows"], [/^iPhone/i, "iPhone"],
                                     [/^iPad/i, "iPad"], [/Android/i, "Android"], [/^Linux/i, "Linux"]];
  return words.find(([re]) => re.test(label))?.[1] ?? label;
};
