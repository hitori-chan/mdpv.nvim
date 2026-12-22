// Wide tables. A table that fits is left alone, so its header can stick to the
// top of the window; one that can't shrink to the column scrolls sideways in
// its wrapper, faded at whichever edge hides more of it.

const FADE = 32; // px

function update(wrap) {
  const hidden = wrap.scrollWidth - wrap.clientWidth;
  wrap.classList.toggle('mdpv-scrolls', hidden > 1);
  wrap.style.setProperty('--fade-start', `${Math.min(FADE, wrap.scrollLeft)}px`);
  wrap.style.setProperty('--fade-end', `${Math.max(0, Math.min(FADE, hidden - wrap.scrollLeft))}px`);
}

export function initTables(article) {
  const seen = new WeakSet();
  const observer = new ResizeObserver((entries) => {
    for (const wrap of new Set(entries.map((e) => e.target.closest('.mdpv-table')))) if (wrap?.isConnected) update(wrap);
  });
  article.addEventListener(
    'scroll',
    (ev) => {
      if (ev.target.classList?.contains('mdpv-table')) update(ev.target);
    },
    { capture: true, passive: true },
  );
  return {
    /** After every render: watch tables that are new. */
    refresh() {
      for (const wrap of article.querySelectorAll('.mdpv-table')) {
        for (const el of [wrap, wrap.firstElementChild]) {
          if (!el || seen.has(el)) continue;
          seen.add(el);
          observer.observe(el); // fires before the next paint
        }
      }
    },
  };
}
