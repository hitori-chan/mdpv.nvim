// The effective color scheme: the page's theme, or the system's under `auto`.

import { root } from './util.js';

const system = matchMedia('(prefers-color-scheme: dark)');

export const isDark = () => root.dataset.theme === 'dark' || (root.dataset.theme !== 'light' && system.matches);
export const onSystemScheme = (fn) => system.addEventListener('change', fn);

/** <picture> sources picked by prefers-color-scheme follow the page's theme,
 *  not the system's. The original query stays in data-scheme. */
export function schemePictures(el) {
  for (const source of el.querySelectorAll('picture > source[media]')) {
    source.dataset.scheme ??= /^\s*\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)\s*$/.exec(source.media)?.[1] ?? '';
    if (source.dataset.scheme) source.media = (source.dataset.scheme === 'dark') === isDark() ? 'all' : 'not all';
  }
}
