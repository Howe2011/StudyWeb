/**
 * OS-aware keyboard shortcut label utilities so Mac users see Cmd (⌘)
 * and Windows/Linux users see Ctrl consistently across Notes Studio.
 */

export function isMacPlatform(platformOverride?: string): boolean {
  if (typeof platformOverride === 'string') {
    return /mac|iphone|ipad|ipod/i.test(platformOverride);
  }
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const hint = nav.userAgentData?.platform || nav.platform || nav.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(hint);
}

export function getModSymbol(mac = isMacPlatform()): string {
  return mac ? '⌘' : 'Ctrl';
}

export function getShiftSymbol(mac = isMacPlatform()): string {
  return mac ? '⇧' : 'Shift';
}

export function getAltSymbol(mac = isMacPlatform()): string {
  return mac ? '⌥' : 'Alt';
}

export interface ShortcutOptions {
  shift?: boolean;
  alt?: boolean;
  mac?: boolean;
}

/**
 * Formats a primary-modifier shortcut for display:
 * - Mac: `⌘K`, `⇧⌘Z`, `⌘/`
 * - Windows/Linux: `Ctrl+K`, `Ctrl+Shift+Z`, `Ctrl+/`
 */
export function formatShortcut(key: string, opts: ShortcutOptions = {}): string {
  const mac = opts.mac ?? isMacPlatform();
  const normalizedKey = key.length === 1 ? key.toUpperCase() : key;
  if (mac) {
    const parts: string[] = [];
    if (opts.alt) parts.push('⌥');
    if (opts.shift) parts.push('⇧');
    parts.push('⌘');
    parts.push(normalizedKey);
    return parts.join('');
  }
  const parts: string[] = ['Ctrl'];
  if (opts.alt) parts.push('Alt');
  if (opts.shift) parts.push('Shift');
  parts.push(normalizedKey);
  return parts.join('+');
}

export function formatShortcutKeys(key: string, opts: ShortcutOptions = {}): string[] {
  const mac = opts.mac ?? isMacPlatform();
  const normalizedKey = key.length === 1 ? key.toUpperCase() : key;
  if (mac) {
    const keys: string[] = [];
    if (opts.alt) keys.push('⌥');
    if (opts.shift) keys.push('⇧');
    keys.push('⌘', normalizedKey);
    return keys;
  }
  const keys: string[] = ['Ctrl'];
  if (opts.alt) keys.push('Alt');
  if (opts.shift) keys.push('Shift');
  keys.push(normalizedKey);
  return keys;
}
