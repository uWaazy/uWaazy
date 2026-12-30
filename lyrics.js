const copy = {
  pt: ['Traduzir para', 'Preparando tradução…', 'Tradução indisponível. Tente novamente.'],
  en: ['Translate to', 'Preparing translation…', 'Translation unavailable. Try again.'],
  es: ['Traducir al', 'Preparando traducción…', 'Traducción no disponible. Inténtalo de nuevo.']
};

export function lineAt(lines, ms) {
  let lo = 0, hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid][0] <= ms) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export function lyricPosition(video, musicMs) {
  if (!video.ready || !video.wrap?.classList.contains('on') || video.blocked || video.ended) return musicMs;
  let seconds;
  try {
    seconds = video.player.getCurrentTime();
  } catch {
    return musicMs;
  }
  if (!Number.isFinite(seconds) || seconds < 0) return musicMs;
  // LRC timestamps exclude the video intro and the segments skipped by clipPosition.
  let boundary = video.timing?.start || 0;
  if (seconds < boundary) return -1;
  let elapsed = seconds - boundary;
  for (const { start, end } of video.timing?.skips || []) {
    if (seconds < start) break;
    if (seconds < end) return -1;
    elapsed -= Math.max(0, end - Math.max(start, boundary));
    boundary = Math.max(boundary, end);
  }
  return Math.round(elapsed * 1000);
}

function targetLanguage(lang) {
  return (navigator.languages?.[0] || navigator.language || lang).split('-')[0].toLowerCase();
}

let localEngine;
async function translator(from, to) {
  const options = { sourceLanguage: from, targetLanguage: to };
  if (globalThis.Translator) {
    try {
      const state = await Translator.availability(options);
      if (state === 'available' || (state !== 'unavailable' && navigator.userActivation?.isActive)) {
        const engine = await Translator.create(options);
        return { translate: text => engine.translate(text), destroy: () => engine.destroy() };
      }
    } catch {}
  }
  const { BatchTranslator } = await import('/assets/bergamot/translator.js');
  localEngine ||= new BatchTranslator({ workers: 1, downloadTimeout: 45000 });
  return { translate: async text => (await localEngine.translate({ from, to, text })).target.text };
}

export function startLyrics(lang, playback) {
  const panel = document.getElementById('lyric-panel');
  const original = document.getElementById('lyric-line');
  const translated = document.getElementById('lyric-translation');
  const toggle = document.getElementById('lyric-toggle');
  const credit = document.getElementById('lyric-credit');
  const target = targetLanguage(lang);
  const [label, preparing, unavailable] = copy[lang] || copy.en;
  const name = new Intl.DisplayNames([lang], { type: 'language' }).of(target);
  document.getElementById('lyric-target').textContent = target.toUpperCase();
  toggle.title = label + ' ' + name;
  toggle.setAttribute('aria-label', toggle.title);
  translated.lang = target;
  let session, enabled = true;

  function paint(s) {
    if (session !== s) return;
    const text = s.lines[s.index]?.[1] || '';
    toggle.hidden = !s.minimized || !s.language || s.language === target;
    const showTranslation = enabled && !toggle.hidden;
    const secondary = showTranslation && (s.lines[s.index]?.[2] || s.translations.get(text));
    toggle.title = s.error || (showTranslation && !secondary ? preparing : label + ' ' + name);
    if (text && s.musixmatch) {
      if (!s.viewed) {
        credit.href = s.musixmatch.link;
        credit.querySelector('span').textContent = s.musixmatch.copyright;
        s.viewed = true;
      }
      const pixel = secondary ? 1 : 0;
      if (!s.tracked.has(pixel)) {
        new Image().src = s.musixmatch.pixels[pixel];
        s.tracked.add(pixel);
      }
    }
    credit.hidden = !s.musixmatch;
    panel.hidden = !text;
    original.textContent = text;
    translated.hidden = !secondary;
    translated.textContent = secondary || '';
    toggle.setAttribute('aria-pressed', String(showTranslation && !s.error));
  }

  async function translateAhead(s) {
    if (!s.language || s.language === target || s.busy || s.error || s.musixmatch || !s.remaining.size) return;
    s.busy = true;
    try {
      s.engine ||= await translator(s.language, target);
      while (session === s && s.remaining.size) {
        // Prioritize playback after a seek, then finish earlier lines for rewinds.
        const next = s.lines.slice(Math.max(0, s.index), s.index + 7).find(row => s.remaining.has(row[1]));
        const text = next?.[1] ?? s.remaining.values().next().value;
        const result = await s.engine.translate(text);
        if (session !== s) break;
        s.remaining.delete(text);
        s.translations.set(text, result.trim());
        if (s.minimized && enabled && s.lines[s.index]?.[1] === text) paint(s);
      }
    } catch {
      s.error = unavailable;
      paint(s);
    } finally {
      s.busy = false;
      if (session !== s) s.engine?.destroy?.();
    }
  }

  toggle.onclick = () => {
    if (!session) return;
    enabled = session.error ? true : !enabled;
    session.error = '';
    paint(session);
    translateAhead(session);
  };

  async function load(s) {
    try {
      const response = await fetch('/api/lyrics?' + new URLSearchParams({ key: s.key, lang: target }), {
        cache: 'no-store', signal: AbortSignal.any([s.abort.signal, AbortSignal.timeout(9500)])
      });
      if (!response.ok) throw new Error('Lyrics unavailable');
      const data = await response.json();
      if (session !== s || data.key !== s.key || !data.lines?.length) return;
      s.lines = data.lines;
      s.remaining = new Set(data.lines.map(row => row[1]).filter(Boolean));
      s.musixmatch = data.musixmatch;
      s.tracked = new Set();
      s.index = -2;
      s.language = data.language;
      original.lang = data.language || '';
      tick();
    } catch {
      if (s === session && !s.retried) {
        s.retried = true;
        setTimeout(() => { if (s === session) load(s); }, 4000);
      }
    }
  }

  function tick() {
    if (document.hidden) return;
    const state = playback();
    if (state?.key !== session?.key) {
      if (session) {
        session.abort.abort();
        if (!session.busy) session.engine?.destroy?.();
      }
      panel.hidden = true;
      session = null;
      if (!state) return;
      session = { key: state.key, abort: new AbortController(), lines: [], index: -1, translations: new Map() };
      load(session);
    }
    if (!session?.lines.length) return;
    const next = lineAt(session.lines, state.position);
    if (next === session.index && session.minimized === state.minimized) return;
    session.minimized = state.minimized;
    session.index = next;
    paint(session);
    translateAhead(session);
  }
  document.addEventListener('visibilitychange', tick);
  document.addEventListener('hubviewchange', tick);
  setInterval(tick, 150);
  tick();
}
