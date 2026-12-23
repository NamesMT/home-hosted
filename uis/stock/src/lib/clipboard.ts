/**
 * Writing to the clipboard, on the origins this panel actually runs on.
 * `navigator.clipboard` exists only in a **secure context** (https, or a loopback origin), and the
 * panel is documented to be reached over plain `http://` on a LAN. So fall back to
 * `execCommand('copy')`, which works there inside a user gesture, and report whether the text
 * really reached the clipboard.
 */
export async function copyText(text: string): Promise<boolean> {
  const clipboard = (navigator as Navigator & { clipboard?: Clipboard }).clipboard
  if (clipboard !== undefined) {
    try {
      await clipboard.writeText(text)
      return true
    }
    catch {
      // Permission denied or an insecure context that still exposes the object:
      // fall through to the legacy path rather than failing the click.
    }
  }
  return legacyCopy(text)
}

/**
 * The pre-Clipboard-API copy: a selected, off-screen textarea plus `execCommand`. Deprecated but
 * universally implemented; it must be called inside the user gesture.
 */
function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function')
    return false

  const area = document.createElement('textarea')
  area.value = text
  // Read-only and off-screen: a mobile keyboard must not open and the page must not
  // jump. `position: fixed` keeps it out of the scroll box on iOS.
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.top = '-1000px'
  area.style.opacity = '0'
  document.body.appendChild(area)
  try {
    area.select()
    return document.execCommand('copy')
  }
  catch {
    return false
  }
  finally {
    area.remove()
  }
}
