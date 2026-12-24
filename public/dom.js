// Ortak DOM yardımcıları.
export const $ = (id) => document.getElementById(id);
export const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
export const icon = (name) => {
  const ns = 'http://www.w3.org/2000/svg', s = document.createElementNS(ns, 'svg'), u = document.createElementNS(ns, 'use');
  s.setAttribute('class', 'i');
  s.setAttribute('aria-hidden', 'true');
  u.setAttribute('href', `#i-${name}`);
  s.append(u);
  return s;
};
// Düğme veya satır içeriği: simge ve isteğe bağlı yazı.
export const face = (node, name, text) => {
  node.replaceChildren(icon(name), ...(text ? [el('span', '', text)] : []));
  return node;
};
