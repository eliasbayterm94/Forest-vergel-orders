// Shared shell: sidebar drawer (mobile) / sticky aside (desktop) +
// topbar with hamburger (mobile) + bottom-nav (mobile).
// Matches the CTRM mobile pattern.
import { el } from '../ui/el.js';
import { getSession, logout } from '../auth.js';
import { navigate, currentPath, setSession } from '../router.js';
import { api, getOperator, setOperator } from '../api.js';
import { toast } from '../ui/toast.js';
import { confirmModal } from '../ui/modal.js';
import { topbarSearch } from '../ui/topbar-search.js';

// ─── Inline SVG icons (Lucide-style strokes) ──────────────────────────
const ICONS = {
  dashboard: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>',
  plus:      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>',
  external:  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-4"/><path d="M14 3h7v7"/><path d="M21 3l-9 9"/></svg>',
  book:      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v15a1 1 0 0 1-1 1H6a2 2 0 0 1-2-2zM7 7h10M7 11h10M7 15h6"/></svg>',
  inbox:     '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
  box:       '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
  menu:      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg>',
  truck:     '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="6" width="13" height="11" rx="1"/><polygon points="14 9 18 9 22 13 22 17 14 17 14 9"/><circle cx="6.5" cy="18.5" r="2"/><circle cx="17.5" cy="18.5" r="2"/></svg>',
  close:     '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  more:      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>',
  mail:      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>',
  logout:    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
  chart:     '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="20" x2="21" y2="20"/><rect x="5" y="12" width="3" height="7"/><rect x="10.5" y="7" width="3" height="12"/><rect x="16" y="14" width="3" height="5"/></svg>',
  calendar:  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="16" y1="2" x2="16" y2="6"/></svg>',
};

function iconEl(name) {
  const span = document.createElement('span');
  span.className = 'inline-flex items-center justify-center';
  span.innerHTML = ICONS[name] || '';
  return span;
}

// ─── Nav config ───────────────────────────────────────────────────────
const FOREST_NAV = [
  { path: '/forest/dashboard',  label: 'Tablero',      icon: 'dashboard' },
  { path: '/forest/historial',  label: 'Historial',    icon: 'inbox' },
  { path: '/forest/demand',     label: 'Nuevo pedido', icon: 'plus' },
  { path: '/forest/external',   label: 'Externos',     icon: 'external' },
  { path: '/forest/costeo',     label: 'Costeo',       icon: 'chart' },
  { path: '/calidad',          label: 'Calidad',      icon: 'star' },
  { path: '/kpi-planta',        label: 'KPI Planta',   icon: 'chart' },
  { path: '/forest/references', label: 'Referencias',  icon: 'book' },
  { path: '/reports',           label: 'Reportes',     icon: 'chart' },
];

const FINCA_NAV = [
  { path: '/finca/dashboard', label: 'Tablero',           icon: 'dashboard' },
  { path: '/finca/inbox',     label: 'Pedidos entrantes', icon: 'inbox' },
  { path: '/finca/cola',      label: 'Cola de pedidos',   icon: 'calendar' },
  { path: '/finca/recepciones', label: 'Recepciones',     icon: 'inbox' },
  { path: '/finca/por-procesar', label: 'Por procesar',   icon: 'inbox' },
  { path: '/finca/lots',      label: 'Producción',        icon: 'box' },
  { path: '/finca/tablero',   label: 'Tablero Control',   icon: 'dashboard' },
  { path: '/conteo',          label: 'Conteo',        icon: 'box' },
  { path: '/finca/punto-final', label: 'Punto Final',     icon: 'box' },
  { path: '/finca/despachos', label: 'Despachos',         icon: 'truck' },
  { path: '/finca/analytics', label: 'Analytics',         icon: 'chart' },
  { path: '/calidad',          label: 'Calidad',      icon: 'star' },
  { path: '/kpi-planta',      label: 'KPI Planta',        icon: 'chart' },
  { path: '/reports',         label: 'Reportes',          icon: 'chart' },
];

const ADMIN_NAV = [
  { path: '/admin/dashboard', label: 'Dashboard',     icon: 'chart' },
  { path: '/admin/inventario', label: 'Inventario',   icon: 'chart' },
  { path: '/calidad',          label: 'Calidad',      icon: 'star' },
  { path: '/kpi-planta',      label: 'KPI Planta',    icon: 'chart' },
  { path: '/admin/metas',     label: 'Metas',         icon: 'calendar' },
  { path: '/admin/costeo',    label: 'Centro de costeo', icon: 'box' },
  { path: '/conteo',          label: 'Conteo',        icon: 'box' },
  { path: '/admin/config',    label: 'Configuración', icon: 'book' },
];

function navSections(role) {
  const sections = [];
  if (role === 'admin') sections.push({ label: 'Admin', items: ADMIN_NAV });
  if (role === 'forest' || role === 'admin') sections.push({ label: 'Forest', items: FOREST_NAV });
  if (role === 'finca'  || role === 'admin') sections.push({ label: 'El Vergel', items: FINCA_NAV });
  return sections;
}

function bottomNavItems(role) {
  if (role === 'finca') return [
    { path: '/finca/dashboard', label: 'Inicio',     icon: 'dashboard' },
    { path: '/finca/inbox',     label: 'Entrantes',  icon: 'inbox' },
    { path: '/finca/lots',      label: 'Producción', icon: 'box' },
    { kind: 'more',             label: 'Más',        icon: 'menu' },
  ];
  if (role === 'admin') return [
    { path: '/forest/dashboard', label: 'Forest',  icon: 'dashboard' },
    { path: '/finca/dashboard',  label: 'Finca',   icon: 'box' },
    { path: '/finca/inbox',      label: 'Entrantes', icon: 'inbox' },
    { kind: 'more',              label: 'Más',     icon: 'menu' },
  ];
  // forest (default)
  return [
    { path: '/forest/dashboard', label: 'Inicio',   icon: 'dashboard' },
    { path: '/forest/demand',    label: 'Nuevo',    icon: 'plus' },
    { path: '/forest/external',  label: 'Externos', icon: 'external' },
    { kind: 'more',              label: 'Más',      icon: 'menu' },
  ];
}

// ─── Open / close drawer ─────────────────────────────────────────────
function openSidebar()  { document.body.classList.add('sidebar-open'); }
function closeSidebar() { document.body.classList.remove('sidebar-open'); }

// ─── Public chrome wrapper ───────────────────────────────────────────
export function chrome(content) {
  const session = getSession();
  const role    = session?.role;
  const cur     = currentPath();
  const sections = navSections(role);
  const bottom   = bottomNavItems(role);

  // ── Sidebar ─────────────────────────────────────────────────────
  const sidebar = el('aside', { class: 'sidebar', id: 'app-sidebar' }, [
    el('div', { class: 'sidebar-header' }, [
      el('div', { class: 'sidebar-brand' }, [
        el('div', { class: 'ctrm-topbar-logo' }, ['F×V']),
        el('div', { class: 'flex flex-col min-w-0' }, [
          el('span', { class: 'sidebar-brand-title' }, ['Forest ↔ Vergel']),
          el('span', { class: 'text-[10px] font-mono text-white/40 tracking-loose' }, ['Production Bridge']),
        ]),
      ]),
      el('button', {
        class: 'sidebar-close',
        type: 'button',
        onClick: closeSidebar,
        'aria-label': 'Cerrar menú',
      }, [iconEl('close')]),
    ]),

    // Admin-only "Resumen ahora" CTA
    role === 'admin' ? el('div', { class: 'sidebar-cta-wrap' }, [
      el('button', {
        class: 'sidebar-cta',
        type: 'button',
        onClick: () => { closeSidebar(); triggerDigest(); },
      }, [iconEl('mail'), el('span', {}, ['Resumen ahora'])]),
    ]) : null,

    el('nav', { class: 'sidebar-nav' }, sections.map((sec) =>
      el('div', { class: 'sidebar-section' }, [
        el('div', { class: 'sidebar-section-label', text: sec.label }),
        ...sec.items.map((item) =>
          el('button', {
            type: 'button',
            class: `sidebar-link ${cur === item.path ? 'is-active' : ''}`,
            onClick: () => { navigate(item.path); closeSidebar(); },
          }, [iconEl(item.icon), el('span', { text: item.label })]),
        ),
      ]),
    )),

    el('div', { class: 'sidebar-footer' }, [
      operatorPicker(),
      el('button', {
        type: 'button',
        class: 'sidebar-footer-btn',
        onClick: async () => { closeSidebar(); await logout(); setSession(null); navigate('/login'); },
      }, [iconEl('logout'), el('span', {}, ['Salir'])]),
    ]),
  ]);

  // Backdrop (mobile only)
  const backdrop = el('div', {
    class: 'sidebar-backdrop',
    onClick: closeSidebar,
  });

  // ── Topbar (mobile-prominent: hamburger + brand + role) ─────────
  const topbar = el('header', { class: 'app-topbar' }, [
    el('button', {
      type: 'button',
      class: 'topbar-menu-btn',
      onClick: openSidebar,
      'aria-label': 'Abrir menú',
    }, [iconEl('menu')]),

    el('div', { class: 'topbar-brand' }, [
      el('div', { class: 'ctrm-topbar-logo' }, ['F×V']),
      el('span', { class: 'topbar-brand-title' }, ['Forest ↔ Vergel']),
    ]),

    topbarSearch(),

    el('div', { class: 'topbar-status' }, [
      el('button', {
        type: 'button',
        class: 'topbar-help-btn',
        title: 'Atajos de teclado (?)',
        onClick: () => {
          // Reenvio sintetico al listener global que ya monto shortcuts.js
          document.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }));
        },
      }, ['?']),
      el('span', { class: 'topbar-status-dot' }),
      el('span', { class: 'topbar-role-pill', text: role || '' }),
    ]),
  ]);

  // ── Bottom nav (mobile) ─────────────────────────────────────────
  // Badge holders por path para que el chrome los pueda actualizar
  // cuando llegue la respuesta de /api/badges.
  const badgeNodes = new Map();   // key = path | 'more' → node

  function btnContent(icon, label, key) {
    const dot = el('span', { class: 'bottom-nav-dot', hidden: 'true' });
    badgeNodes.set(key, dot);
    return [
      el('span', { class: 'bottom-nav-icon-wrap' }, [iconEl(icon), dot]),
      el('span', { text: label }),
    ];
  }

  const bottomNav = el('nav', { class: 'bottom-nav' }, bottom.map((item) => {
    if (item.kind === 'more') {
      return el('button', {
        type: 'button',
        class: 'bottom-nav-btn',
        onClick: openSidebar,
      }, btnContent(item.icon, item.label, 'more'));
    }
    return el('button', {
      type: 'button',
      class: `bottom-nav-btn ${cur === item.path ? 'is-active' : ''}`,
      onClick: () => navigate(item.path),
    }, btnContent(item.icon, item.label, item.path));
  }));

  // Fetch counts una vez y pinta dots. Si falla, silencioso.
  api.badges().then((b) => {
    // Mapeo simple: si una vista relevante NO esta en el bottom-nav,
    // el dot lo muestra "more" (asi el usuario sabe que adentro hay
    // algo que requiere atencion).
    const visiblePaths = new Set(bottom.filter((x) => x.path).map((x) => x.path));

    const targets = [];
    if (b.pending_orders > 0)        targets.push({ path: '/finca/inbox',     count: b.pending_orders });
    if (b.urgent_orders > 0)         targets.push({ path: '/finca/monitoreo', count: b.urgent_orders });
    if (b.ready_lots_unshipped > 0)  targets.push({ path: '/finca/despachos', count: b.ready_lots_unshipped });

    let inMore = 0;
    for (const t of targets) {
      if (visiblePaths.has(t.path)) {
        const node = badgeNodes.get(t.path);
        if (node) showDot(node, t.count);
      } else {
        inMore += t.count;
      }
    }
    if (inMore > 0) {
      const node = badgeNodes.get('more');
      if (node) showDot(node, inMore);
    }
  }).catch(() => { /* silent */ });

  function showDot(node, count) {
    node.removeAttribute('hidden');
    node.textContent = count > 9 ? '9+' : String(count);
  }

  return el('div', { class: 'app-shell' }, [
    sidebar,
    backdrop,
    el('div', { class: 'app-main' }, [
      topbar,
      el('main', { class: 'app-content' }, [content]),
      bottomNav,
    ]),
  ]);
}

// Selector "¿Quién eres?" del sidebar. El operario elegido persiste
// en localStorage del dispositivo y viaja como operator_name en todos
// los POST (ver api.js) para que las auditorías registren la persona,
// no solo el rol compartido. Carga la lista lazy al montar el chrome;
// si no hay operarios registrados, no muestra nada.
function operatorPicker() {
  const wrap = el('div', { class: 'px-3 pb-2' });
  const current = getOperator();

  api.operatorsList({}).then((r) => {
    const ops = (r && r.operators) || [];
    if (ops.length === 0) return;   // sin operarios registrados → oculto
    const sel = el('select', {
      class: 'w-full text-[11px] rounded-md px-2 py-1.5',
      style: 'background:rgba(255,255,255,0.08);color:#fff;border:1px solid rgba(255,255,255,0.15);',
      title: 'Operario activo en este dispositivo — queda en las auditorías',
      onChange: (e) => {
        setOperator(e.target.value);
        toast(e.target.value ? `Operario: ${e.target.value}` : 'Operario sin definir', 'info', 2500);
      },
    }, [
      el('option', { value: '', selected: current === '' ? 'true' : null }, ['— ¿Quién eres? —']),
      ...ops.map((o) => el('option', {
        value: o.name,
        selected: o.name === current ? 'true' : null,
      }, [o.name])),
    ]);
    wrap.append(
      el('p', { class: 'text-[9px] uppercase tracking-loose mb-1', style: 'color:rgba(255,255,255,0.4);', text: 'Operario' }),
      sel,
    );
  }).catch(() => { /* sin red o sin permiso — omitir el picker */ });

  return wrap;
}

async function triggerDigest() {
  const ok = await confirmModal(
    'Se enviará el resumen semanal ahora a todos los destinatarios configurados (o se registrará como dry-run).',
    { title: 'Enviar resumen ahora', confirmText: 'Enviar' },
  );
  if (!ok) return;
  try {
    const r = await api.digestTrigger();
    const dr = r.dispatch?.dryRun ? ' (dry-run)' : '';
    toast(`Resumen enviado${dr}`, 'success', 4500);
  } catch (e) { toast(e.message || 'Error', 'error'); }
}

// ─── Page title (rendered inside content area) ───────────────────────
export function pageTitle(title, subtitle, action) {
  return el('div', { class: 'mb-5 flex items-start justify-between gap-3 flex-wrap' }, [
    el('div', { class: 'flex flex-col gap-0.5 min-w-0' }, [
      el('h1', { class: 'page-h', text: title }),
      subtitle ? el('p', { class: 'page-sub', text: subtitle }) : null,
    ]),
    action ? el('div', { class: 'shrink-0' }, [action]) : null,
  ]);
}
