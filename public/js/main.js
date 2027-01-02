import { defineRoute, setMount, setSession, startRouter, navigate, defaultRouteFor } from './router.js';
import { loadSession, getSession } from './auth.js';
import { mountShortcuts } from './ui/shortcuts.js';
import { loginView }                from './views/login.js';
import { forestDashboardView }      from './views/forest-dashboard.js';
import { forestDemandFormView }     from './views/forest-demand-form.js';
import { forestDemandBulkFormView } from './views/forest-demand-bulk-form.js';
import { forestCosteoView } from './views/forest-costeo.js';
import { forestHistorialView } from './views/forest-historial.js';
import { forestReferencesView }     from './views/forest-references.js';
import { forestExternalPosView }    from './views/forest-external-pos.js';
import { reportsView }              from './views/reports.js';
import { fincaDashboardView }       from './views/finca-dashboard.js';
import { fincaInboxView }           from './views/finca-inbox.js';
import { fincaLotsView }            from './views/finca-lots.js';
import { fincaLotsBulkFormView }    from './views/finca-lots-bulk-form.js';
import { fincaBacheDetailView }     from './views/finca-bache-detail.js';
import { fincaPuntoFinalView }      from './views/finca-punto-final.js';
import { fincaRecepcionesView } from './views/finca-recepciones.js';
import { fincaCerezaPorProcesarView } from './views/finca-cereza-por-procesar.js';
import { fincaDespachosView }       from './views/finca-despachos.js';
import { fincaMonitoreoView }       from './views/finca-monitoreo.js';
import { fincaPlaneacionView }      from './views/finca-planeacion.js';
import { fincaColaView }            from './views/finca-cola.js';
import { fincaTableroView }         from './views/finca-tablero.js';
import { adminDashboardView }       from './views/admin-dashboard.js';
import { adminConfigView }          from './views/admin-config.js';
import { adminInventarioView }      from './views/admin-inventario.js';
import { kpiPlantaView }            from './views/kpi-planta.js';
import { calidadView }              from './views/calidad.js';
import { adminMetasView }           from './views/admin-metas.js';
import { adminCosteoView }          from './views/admin-costeo.js';
import { conteoView }               from './views/conteo.js';
import { orderDetailView }          from './views/order-detail.js';
import { fincaAnalyticsView }       from './views/finca-analytics.js';

const FOREST_OR_ADMIN = ['forest', 'admin'];
const FINCA_OR_ADMIN  = ['finca',  'admin'];

defineRoute('/login',              { roles: null,            view: loginView });
defineRoute('/forest/dashboard',   { roles: FOREST_OR_ADMIN, view: forestDashboardView });
defineRoute('/forest/demand',      { roles: FOREST_OR_ADMIN, view: forestDemandFormView });
defineRoute('/forest/demand-bulk', { roles: FOREST_OR_ADMIN, view: forestDemandBulkFormView });
defineRoute('/forest/costeo',      { roles: FOREST_OR_ADMIN, view: forestCosteoView });
defineRoute('/forest/historial',   { roles: FOREST_OR_ADMIN, view: forestHistorialView });
defineRoute('/forest/references',  { roles: FOREST_OR_ADMIN, view: forestReferencesView });
defineRoute('/forest/external',    { roles: FOREST_OR_ADMIN, view: forestExternalPosView });
defineRoute('/reports',            { roles: ['forest', 'finca', 'admin'], view: reportsView });

defineRoute('/finca/dashboard',    { roles: FINCA_OR_ADMIN,  view: fincaDashboardView });
defineRoute('/finca/inbox',        { roles: FINCA_OR_ADMIN,  view: fincaInboxView });
defineRoute('/finca/cola',         { roles: FINCA_OR_ADMIN,  view: fincaColaView });
defineRoute('/finca/lots',         { roles: FINCA_OR_ADMIN,  view: fincaLotsView });
defineRoute('/finca/lots-bulk',    { roles: FINCA_OR_ADMIN,  view: fincaLotsBulkFormView });
defineRoute('/finca/bache',        { roles: FINCA_OR_ADMIN,  view: fincaBacheDetailView });
defineRoute('/finca/tablero',       { roles: FINCA_OR_ADMIN,  view: fincaTableroView });
defineRoute('/finca/recepciones',  { roles: FINCA_OR_ADMIN,  view: fincaRecepcionesView });
defineRoute('/finca/por-procesar', { roles: FINCA_OR_ADMIN,  view: fincaCerezaPorProcesarView });
defineRoute('/finca/punto-final',  { roles: FINCA_OR_ADMIN,  view: fincaPuntoFinalView });
defineRoute('/finca/despachos',    { roles: FINCA_OR_ADMIN,  view: fincaDespachosView });
defineRoute('/finca/analytics',    { roles: FINCA_OR_ADMIN,  view: fincaAnalyticsView });
defineRoute('/finca/monitoreo',    { roles: FINCA_OR_ADMIN,  view: fincaMonitoreoView });
defineRoute('/finca/planeacion',   { roles: FINCA_OR_ADMIN,  view: fincaPlaneacionView });
defineRoute('/admin/dashboard',    { roles: ['admin'],       view: adminDashboardView });
defineRoute('/admin/inventario',   { roles: ['admin'],       view: adminInventarioView });
defineRoute('/kpi-planta',         { roles: ['admin','forest','finca'], view: kpiPlantaView });
defineRoute('/calidad',            { roles: ['admin','forest','finca'], view: calidadView });
defineRoute('/admin/metas',        { roles: ['admin'], view: adminMetasView });
defineRoute('/admin/costeo',       { roles: ['admin'], view: adminCosteoView });
// Finca captura, admin revisa: la misma ruta, dos caras.
defineRoute('/conteo',             { roles: ['finca', 'admin'], view: conteoView });
defineRoute('/admin/config',       { roles: ['admin'],       view: adminConfigView });

// Detalle compartido de pedido (forest + finca + admin)
defineRoute('/pedido',             { roles: ['forest', 'finca', 'admin'], view: orderDetailView });

window.addEventListener('app:unauthorized', () => {
  setSession(null);
  navigate('/login');
});

bootstrap();

async function bootstrap() {
  const root = document.getElementById('app');
  setMount(root);
  try {
    const session = await loadSession();
    setSession(session);
    if (!session && location.hash !== '#/login') location.hash = '/login';
    if (session && (location.hash === '' || location.hash === '#/' || location.hash === '#/login'))
      location.hash = defaultRouteFor(session.role);
    mountShortcuts(getSession);
    startRouter();
  } catch (e) {
    root.innerHTML = `<div class="p-6 text-rose-700">Error de arranque: ${e.message}</div>`;
  }
}
