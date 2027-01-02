// Tiny fetch wrapper for /api/* endpoints. Always sends cookies.
// Throws ApiError({status, code, message}) on non-2xx.

export class ApiError extends Error {
  constructor({ status, code, message, detail }) {
    super(message || code || `HTTP ${status}`);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

// Operario activo del dispositivo (elegido en el sidebar). Viaja en
// cada POST como operator_name para que los endpoints de auditoría
// registren quién hizo la acción, no solo el rol compartido.
const OPERATOR_KEY = 'fvb_operator';
export function getOperator() {
  try { return localStorage.getItem(OPERATOR_KEY) || ''; } catch { return ''; }
}
export function setOperator(name) {
  try {
    if (name) localStorage.setItem(OPERATOR_KEY, name);
    else localStorage.removeItem(OPERATOR_KEY);
  } catch { /* storage puede fallar en privado */ }
}

async function request(method, path, { body, query } = {}) {
  let url = path.startsWith('/') ? path : `/api/${path}`;
  // Anexar el operario activo a todos los POST (los endpoints que no
  // lo usan lo ignoran — todos filtran por whitelist).
  if (method === 'POST' && body && typeof body === 'object' && body.operator_name === undefined) {
    const op = getOperator();
    if (op) body = { ...body, operator_name: op };
  }
  if (query && Object.keys(query).length) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v == null || v === '') continue;
      qs.set(k, Array.isArray(v) ? v.join(',') : String(v));
    }
    const s = qs.toString();
    if (s) url += (url.includes('?') ? '&' : '?') + s;
  }
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let payload = null;
  const ctype = res.headers.get('content-type') || '';
  if (ctype.includes('application/json')) {
    try { payload = await res.json(); } catch { payload = null; }
  }
  if (!res.ok) {
    const err = new ApiError({
      status: res.status,
      code:    payload?.code,
      message: payload?.error || res.statusText,
      detail:  payload?.detail || payload,
    });
    if (res.status === 401) window.dispatchEvent(new CustomEvent('app:unauthorized'));
    throw err;
  }
  return payload;
}

export const api = {
  get:  (p, query)        => request('GET',  `/api/${p}`, { query }),
  post: (p, body, query)  => request('POST', `/api/${p}`, { body, query }),

  // Sugar
  me:                        () => request('GET',  '/api/me'),
  login:  (username, password) => request('POST', '/api/login', { body: { username, password } }),
  logout: ()                 => request('POST', '/api/logout'),

  usersList:   (query)   => request('GET',  '/api/users-list',   { query }),
  usersCreate: (payload) => request('POST', '/api/users-create', { body: payload }),
  usersUpdate: (payload) => request('POST', '/api/users-update', { body: payload }),

  varieties:    () => request('GET',  '/api/varieties-list'),
  varietyAdd:   (name) => request('POST', '/api/varieties-create', { body: { name } }),
  infusions:    () => request('GET',  '/api/infusions-list'),
  infusionAdd:  (name) => request('POST', '/api/infusions-create', { body: { name } }),

  references:    () => request('GET',  '/api/references-list'),
  referenceSave: (payload) => request('POST', '/api/references-create', { body: payload }),

  ordersList:    (query)  => request('GET',  '/api/demand-orders-list', { query }),
  orderCreate:   (payload) => request('POST', '/api/demand-orders-create', { body: payload }),
  orderCreateBulk: (payload) => request('POST', '/api/demand-orders-create-bulk', { body: payload }),
  orderUpdate:   (payload) => request('POST', '/api/demand-orders-update', { body: payload }),
  orderCancel:   (payload) => request('POST', '/api/demand-orders-cancel', { body: payload }),
  orderMarkComplete: (payload) => request('POST', '/api/demand-orders-mark-complete', { body: payload }),
  orderAccept:   (payload) => request('POST', '/api/demand-orders-accept', { body: payload }),
  orderReject:   (payload) => request('POST', '/api/demand-orders-reject', { body: payload }),
  orderUpdatePo: (payload) => request('POST', '/api/demand-orders-update-po', { body: payload }),
  orderRequestKgChange: (payload) => request('POST', '/api/demand-orders-request-kg-change', { body: payload }),
  orderResolveKgChange: (payload) => request('POST', '/api/demand-orders-resolve-kg-change', { body: payload }),

  lotsList:        (query) => request('GET',  '/api/production-lots-list', { query }),
  lotCreate:       (payload) => request('POST', '/api/production-lots-create', { body: payload }),
  lotCreateBulk:   (payload) => request('POST', '/api/production-lots-create-bulk', { body: payload }),
  lotUpdate:       (payload) => request('POST', '/api/production-lots-update', { body: payload }),
  lotAdjustDried:  (payload) => request('POST', '/api/production-lots-adjust-dried', { body: payload }),
  lotAddRestingCycle: (payload) => request('POST', '/api/lot-add-resting-cycle', { body: payload }),
  lotUpdateStatus: (payload) => request('POST', '/api/production-lots-update-status', { body: payload }),
  lotDelete:       (payload) => request('POST', '/api/production-lots-delete', { body: payload }),

  lotRestingCycleUpdate: (payload) => request('POST', '/api/lot-resting-cycles-update', { body: payload }),
  lotUndoStage:          (payload) => request('POST', '/api/lot-undo-stage',           { body: payload }),
  dryingTypesList:       (query)   => request('GET',  '/api/drying-types-list',        { query }),
  dryingTypesCreate:     (payload) => request('POST', '/api/drying-types-create',      { body: payload }),
  dryingTypesUpdate:     (payload) => request('POST', '/api/drying-types-update',      { body: payload }),
  fermentationTanksList:   (query)   => request('GET',  '/api/fermentation-tanks-list',   { query }),
  fermentationTanksCreate: (payload) => request('POST', '/api/fermentation-tanks-create', { body: payload }),
  fermentationTanksUpdate: (payload) => request('POST', '/api/fermentation-tanks-update', { body: payload }),
  fermentationTypesList:   (query)   => request('GET',  '/api/fermentation-types-list',   { query }),
  fermentationTypesCreate: (payload) => request('POST', '/api/fermentation-types-create', { body: payload }),
  fermentationTypesUpdate: (payload) => request('POST', '/api/fermentation-types-update', { body: payload }),
  operatorsList:   (query)   => request('GET',  '/api/operators-list',   { query }),
  operatorsCreate: (payload) => request('POST', '/api/operators-create', { body: payload }),
  operatorsUpdate: (payload) => request('POST', '/api/operators-update', { body: payload }),

  lotPartialCreate: (payload) => request('POST', '/api/lot-partials-create', { body: payload }),
  lotPartialDelete: (payload) => request('POST', '/api/lot-partials-delete', { body: payload }),
  lotPartialReject: (payload) => request('POST', '/api/lot-partials-reject', { body: payload }),

  assignmentsCreate: (payload) => request('POST', '/api/lot-assignments-create', { body: payload }),
  assignmentsUpdate: (payload) => request('POST', '/api/lot-assignments-update', { body: payload }),
  assignmentsDelete: (payload) => request('POST', '/api/lot-assignments-delete', { body: payload }),

  capacity: (payload) => request('POST', '/api/capacity-calculate', { body: payload }),
  processLeadTimes: () => request('GET', '/api/process-lead-times-list'),

  weeklyPlanGet:     (week) => request('GET',  '/api/weekly-plan-get', { query: { week } }),
  weeklyPlanCompute: (payload) => request('POST', '/api/weekly-plan-compute', { body: payload }),
  lotBlendCreate:    (payload) => request('POST', '/api/lot-blend-create', { body: payload }),
  lotBlendDelete:    (payload) => request('POST', '/api/lot-blend-delete', { body: payload }),
  lotSplit:          (payload) => request('POST', '/api/lot-split',        { body: payload }),
  lotPurchaseCreate: (payload) => request('POST', '/api/lot-purchases-create', { body: payload }),
  lotPurchaseDelete: (payload) => request('POST', '/api/lot-purchases-delete', { body: payload }),
  search: (q, limit) => request('GET', '/api/search', { query: { q, limit } }),
  auditLog: (query) => request('GET', '/api/audit-log-list', { query }),
  badges: () => request('GET', '/api/badges'),
  emailLog: (query) => request('GET', '/api/email-log-list', { query }),

  productionConfigGet:    ()        => request('GET',  '/api/production-config-get'),
  productionConfigUpdate: (payload) => request('POST', '/api/production-config-update', { body: payload }),
  processLeadTimeUpdate:  (payload) => request('POST', '/api/process-lead-times-update', { body: payload }),

  shipmentsList:   ()        => request('GET',  '/api/shipments-list'),
  shipmentsCreate: (payload) => request('POST', '/api/shipments-create', { body: payload }),
  shipmentsCancel: (payload) => request('POST', '/api/shipments-cancel', { body: payload }),
  shipmentsConfirm: (payload) => request('POST', '/api/shipments-confirm', { body: payload }),
  shipmentsUpdate: (payload) => request('POST', '/api/shipments-update', { body: payload }),
  shipmentLineCancel: (payload) => request('POST', '/api/shipment-line-cancel', { body: payload }),

  digestTrigger: () => request('POST', '/api/weekly-digest-trigger'),

  // ── Costeo de lotes (migraciones 0051/0052) ──────────────────
  yardList:        (query)   => request('GET',  '/api/yard-list',        { query }),
  yardSend:        (payload)  => request('POST', '/api/yard-send-to-production', { body: payload }),
  lotSourcesDelete:(payload)  => request('POST', '/api/lot-input-sources-delete', { body: payload }),
  suppliersList:   (query)   => request('GET',  '/api/suppliers-list',   { query }),
  suppliersCreate: (payload) => request('POST', '/api/suppliers-create', { body: payload }),
  suppliersUpdate: (payload) => request('POST', '/api/suppliers-update', { body: payload }),

  costingParamsList:   ()        => request('GET',  '/api/costing-parameters-list'),
  costingParamsCreate: (payload) => request('POST', '/api/costing-parameters-create', { body: payload }),

  receptionsList:   (query)   => request('GET',  '/api/cherry-receptions-list',   { query }),
  receptionPoolChange: (payload) => request('POST', '/api/reception-pool-change', { body: payload }),
  receptionsUpdate: (payload)  => request('POST', '/api/cherry-receptions-update', { body: payload }),
  receptionsCreate: (payload) => request('POST', '/api/cherry-receptions-create', { body: payload }),

  byproductCreate: (payload) => request('POST', '/api/lot-byproducts-create', { body: payload }),

  costPoolsList: (query) => request('GET', '/api/cost-pools-list', { query }),

  lotSourcesList:   (query)   => request('GET',  '/api/lot-input-sources-list',   { query }),
  lotSourcesCreate: (payload) => request('POST', '/api/lot-input-sources-create', { body: payload }),

  monthlyClosureCompute: (query)   => request('GET',  '/api/monthly-closure-compute', { query }),
  monthlyClosureSave:    (payload) => request('POST', '/api/monthly-closure-save',    { body: payload }),
  monthlyClosuresList:   (query)   => request('GET',  '/api/monthly-closures-list',   { query }),
  monthlyMandatesSave:   (payload)  => request('POST', '/api/monthly-mandates-save', { body: payload }),
  retroCosting:          (payload)  => request('POST', '/api/retro-costing', { body: payload }),
  inventoryValue:        (query)   => request('GET',  '/api/inventory-value',         { query }),
  lotsInventoryExport:   (query)   => request('GET',  '/api/lots-inventory-export',   { query }),
  massBalance:           (query)   => request('GET',  '/api/mass-balance',              { query }),
  countsList:            (query)   => request('GET',  '/api/inventory-counts-list',      { query }),
  countOpen:             (body)    => request('POST', '/api/inventory-count-open',       { body }),
  countLinesSave:        (body)    => request('POST', '/api/inventory-count-lines-save', { body }),
  countClose:            (body)    => request('POST', '/api/inventory-count-close',      { body }),
  countDecide:           (body)    => request('POST', '/api/inventory-count-decide',     { body }),
  countApprove:          (body)    => request('POST', '/api/inventory-count-approve',    { body }),
  costingCenter:         (query)   => request('GET',  '/api/costing-center',          { query }),
  snapshotVoid:          (body)    => request('POST', '/api/lot-cost-snapshot-void',  { body }),
  lotsRecost:            (payload) => request('POST', '/api/lots-recost',             { body: payload }),
  kpiTargetsList:        (query)   => request('GET',  '/api/kpi-targets-list',        { query }),
  kpiTargetsSave:        (payload) => request('POST', '/api/kpi-targets-save',        { body: payload }),
  lotQualityList:        (query)   => request('GET',  '/api/lot-quality-list',        { query }),
  lotQualityBulkSave:    (body)    => request('POST', '/api/lot-quality-bulk-save',   { body }),
  lotQualitySave:        (payload) => request('POST', '/api/lot-quality-save',        { body: payload }),
  plantKpiReport:        (query)   => request('GET',  '/api/plant-kpi-report',        { query }),
  lotCostsReport:        (query)   => request('GET',  '/api/lot-costs-report',        { query }),
};
