const paths={
  rail:'M5 5q0-3 7-3t7 3v10q0 3-3 3H8q-3 0-3-3ZM5 11h14M5 6h14m-7 0v5m-4 3h1m6 0h1M9 18l-4 4m10-4 4 4M7 20h10',
  clock:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6l4 2',
  chevron:'M9 5l7 7-7 7',
  mute:'M11 5 6 9H2v6h4l5 4ZM16 9l6 6m0-6-6 6',
  help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9.1 9a3 3 0 1 1 4.4 2.7Q12 12.6 12 14m0 3h.01',
  direction:'M12 1 22 22 12 17.4 2 22Z',
  mark:'M1 7 11 1v10L1 17ZM13 1l10 6v5L13 6zM13 8l10 6v4l-10-6zM2 19l10-6 10 6-4 2.4-6-3.5-6 3.5ZM9 22l3-1.8 3 1.8-3 1.6Z',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42m0-14.14-1.42 1.42M6.35 17.65l-1.42 1.42',
  sunset:'M2 17h20M6 21h12m-12-8a6 6 0 1 1 12 0M12 1v3M4 5l2 2M1 12h2m18 0h2m-5-5 2-2',
  moon:'M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10ZM17 3v4m-2-2h4',
  rain:'M6 14a4 4 0 1 1-.2-8A6 6 0 0 1 17 7a4 4 0 1 1 1.5 7m-11 3L6 21m7-5-1.5 4M18 17l-1.5 4',
  walk:'M16 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM5 13l1-4 6-2 4 5 4 1M12 7l-2 7 5 3 1 5M10 14 8 19l-4 2',
  body:'M7 3h10q2 0 2 2v14q0 2-2 2H7q-2 0-2-2V5q0-2 2-2ZM15 10a3 3 0 1 0-6 0 3 3 0 1 0 6 0ZM9 17h6',
  drone:'M10 10 5 5m9 5 5-5m-9 9-5 5m9-5 5 5M8 5a3 3 0 1 0-3 3M16 5a3 3 0 1 1 3 3M8 19a3 3 0 1 1-3-3m11 3a3 3 0 1 0 3-3M10 9h4v6h-4Z',
  kick:"M5 17h10l4-5M4 20a2 2 0 1 1 0-4 2 2 0 1 1 0 4M20 20a2 2 0 1 1 0-4 2 2 0 1 1 0 4M20 18 16 4h-4",
  car:'M3 17v-6l3-7h12l3 7v6H3ZM3 10h18M6 14h2m8 0h2M5 17v3h3v-3m8 0v3h3v-3',
  camera:'M3 6h4l2-3h6l2 3h4q1 0 1 1v12q0 1-1 1H3q-1 0-1-1V7q0-1 1-1ZM16 13a4 4 0 1 0-8 0 4 4 0 1 0 8 0Z',
  map:'M2.5 5.5 9 3l6 2.5L21.5 3v15.5L15 21l-6-2.5L2.5 21ZM9 3v15.5m6-13V21',
  menu:'M5 5h4v14H5zM15 5h4v14h-4z',
  close:'M6 6l12 12M18 6 6 18',plus:'M4 12h16M12 4v16',minus:'M4 12h16',
  arrow:'M4 12h16m-7-7 7 7-7 7',
  expand:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  locate:'M19 12a7 7 0 1 0-14 0 7 7 0 1 0 14 0ZM12 2v3m0 14v3M2 12h3m14 0h3M14 12a2 2 0 1 0-4 0 2 2 0 1 0 4 0Z',
  pin:'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 0-6 0 3 3 0 1 0 6 0Z',
  star:'m12 2 3 6.3 7 .9-5.1 4.9 1.3 7-6.2-3.3L5.8 21l1.3-7L2 9.2l7-.9Z',
  search:'M17 10a7 7 0 1 0-14 0 7 7 0 1 0 14 0Zm-2 5 6 6',
  home:'M2 11 12 3l10 8M5 9v12h14V9M10 21v-7h4v7',
  building:'M3 21h18M5 21V3h10v18m0-13h4v13M9 7h2M9 11h2M9 15h2',
  play:'M6 4l14 8-14 8Z',
  sliders:'M4 21v-7m0-4V3m8 18v-9m0-4V3m8 18v-5m0-4V3M1 14h6m2-6h6m2 8h6',
  volume:'M11 5 6 9H2v6h4l5 4ZM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14',
  keyboard:'M4 6h16q2 0 2 2v8q0 2-2 2H4q-2 0-2-2V8q0-2 2-2ZM6 10h2m3 0h2m3 0h2M7 14h10',
  monitor:'M3 4h18q1 0 1 1v11q0 1-1 1H3q-1 0-1-1V5q0-1 1-1ZM8 20h8m-4-3v3',
  rotate:'M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5',
  exit:'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4m7 14 5-5-5-5m5 5H9',
  users:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  chat:'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  copy:'M9 9h11v11H9zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  send:'M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z',
  user:'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
  shuffle:'M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5',
};
export const $=id=>document.getElementById(id);
export function icon(name,el=document.createElement('i')){
  el.dataset.icon=name;
  el.setAttribute('aria-hidden','true');
  el.innerHTML=`<svg viewBox="0 0 24 24"><path d="${paths[name]||paths.pin}"/></svg>`;
  return el;
}
export function node(tag,text,className){
  const n=document.createElement(tag);if(text)n.textContent=text;if(className)n.className=className;return n;
}
export const weatherIcons={day:'sun',golden:'sunset',evening:'moon',rain:'rain'};
if(typeof document!=='undefined')for(const el of document.querySelectorAll('[data-icon]'))icon(el.dataset.icon,el);

