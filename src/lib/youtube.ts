/** YouTube link recognition. Pure. */

/** The 11-character video id in a YouTube link, or null when the text is not a (supported) YouTube link. */
export function ytId(raw: string): string | null {
  let s = raw.trim();
  if (/^(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const h = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
    let id: string | null = null;
    if (h === 'youtu.be') id = u.pathname.slice(1, 12);
    else if (h === 'youtube.com') {
      if (u.pathname === '/watch') id = u.searchParams.get('v');
      else {
        const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{11})/);
        id = m ? m[1] : null;
      }
    }
    return id !== null && /^[\w-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Looks like a web address (so "hello" is plain text, but "example.com/x" is a link). */
export function looksLikeUrl(s: string): boolean {
  const t = s.trim();
  return /^(https?:\/\/|www\.)/i.test(t) || /\.[a-z]{2,}\//i.test(t);
}
