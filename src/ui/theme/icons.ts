import { h } from './dom';

const paths = {
  settings: '<path d="M9.5 3.3 10 1.8h4l.5 1.5 1.1 2 2.3.2 1.5-.4 2.1 3.5-1.1 1.3-1.2 2.1 1.2 2.1 1.1 1.3-2.1 3.5-1.5-.4-2.3.2-1.1 2-.5 1.5h-4l-.5-1.5-1.1-2-2.3-.2-1.5.4-2.1-3.5 1.1-1.3L4.8 12l-1.2-2.1-1.1-1.3 2.1-3.5 1.5.4 2.3-.2Z"/><circle cx="12" cy="12" r="3.5"/>',
  help: '<circle cx="12" cy="12" r="9.6"/><path d="M9 9c0-4 6.1-4.1 6.1-.4 0 2.6-3.1 2.7-3.1 5M12 17h.01"/>',
  expand: '<path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/>',
  close: '<path d="m5 5 14 14M19 5 5 19"/>',
  back: '<path d="M20 12H4m7-7-7 7 7 7"/>',
  headphones: '<path d="M3 15v-3a9 9 0 1 1 18 0v3M3 13h4v8H5c-1 0-2-1-2-2zm18 0h-4v8h2c1 0 2-1 2-2z"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v4m-3 0h6"/>',
  tuner: '<path d="M4 9v6m4-10v14m4-17v20m4-15v10m4-8v6"/>',
  play: '<path d="M6 4v16l14-8Z" fill="currentColor"/>',
  pause: '<path stroke-width="4" d="M8 5v14M16 5v14"/>',
  sound: '<path d="M3 9h4l5-5v16l-5-5H3ZM16 8q4 4 0 8M19 5q7 7 0 14"/>',
  mute: '<path d="M3 9h4l5-5v16l-5-5H3Zm13 0 6 6m0-6-6 6"/>',
  record: '<circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="2.4"/><path d="M6 12a6 6 0 0 1 6-6m6 6a6 6 0 0 1-6 6"/>',
  bolt: '<path fill="currentColor" stroke="none" d="m14 1-12 13h8L8 23 22 8h-9l4-7Z"/>',
  repeat: '<path d="M4 11a8 8 0 1 1 1.6 6M4 5v6h6"/>',
  list: '<path d="M3 6h1m4 0h13M3 12h1m4 0h13M3 18h1m4 0h13"/>',
};

export type Icon = keyof typeof paths;
export const icon = (name: Icon) => h('span.ico', {
  'aria-hidden': 'true',
  html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${paths[name]}</svg>`
});

export function action(cls: string, name: Icon, label: string, compact = false) {
  return h('button.' + cls, { type: 'button', 'aria-label': label, title: label },
    icon(name), compact ? null : h('span', null, label)) as HTMLButtonElement;
}
