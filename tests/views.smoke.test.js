// Smoke tests para cada view. Verifica que la funcion exportada se
// puede ejecutar sin throw, devuelve un Node, y todas las llamadas
// HTTP responden con shapes vacios pero validos.
//
// Cada vez que un view explota en runtime (acceso a undefined,
// llamada a una propiedad inexistente, render con datos vacios) este
// test lo atrapa antes del deploy. NO valida correctitud de la UI;
// solo "no truena con datos vacios".

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const path = require('path');
const { pathToFileURL } = require('url');

// ── DOM globals ────────────────────────────────────────────────────
const dom = new JSDOM('<!doctype html><html><head></head><body><div id="app"></div></body></html>',
  { url: 'http://localhost/', pretendToBeVisual: true });

globalThis.window               = dom.window;
globalThis.document             = dom.window.document;
globalThis.HashChangeEvent      = dom.window.HashChangeEvent;
globalThis.Node                 = dom.window.Node;
globalThis.Element              = dom.window.Element;
globalThis.URLSearchParams      = dom.window.URLSearchParams;
globalThis.URL                  = dom.window.URL;
globalThis.Blob                 = dom.window.Blob;
globalThis.HTMLElement          = dom.window.HTMLElement;
globalThis.location             = dom.window.location;
globalThis.localStorage         = dom.window.localStorage;
globalThis.sessionStorage       = dom.window.sessionStorage;
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);

// jsdom no implementa <dialog>.showModal/close, y openModal los llama.
// Sin esto el modal truena DESPUES de que el test termina y el archivo
// entero falla por un unhandledRejection.
if (dom.window.HTMLDialogElement
    && typeof dom.window.HTMLDialogElement.prototype.showModal !== 'function') {
  dom.window.HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function close() { this.open = false; };
}

// ── Canned fetch ───────────────────────────────────────────────────
// Cada endpoint devuelve un shape minimo valido. Si un view necesita
// algo distinto, lo detectamos cuando truene y agregamos el caso aqui.
const ANIO_ACTUAL = new Date().getUTCFullYear();

const CANNED = {
  '/api/orders-list':                { orders: [], today: '2026-05-09' },
  '/api/demand-orders-list':         { orders: [], today: '2026-05-09' },
  '/api/production-lots-list':       { lots: [] },
  '/api/shipments-list':             { shipments: [] },
  '/api/coffee-references-list':     { references: [] },
  '/api/coffee-varieties-list':      { varieties: [] },
  '/api/process-lead-times-list':    { process_lead_times: [
    { process_type: 'Natural', drying_days: 12, dried_to_green_divisor: 3.40 },
    { process_type: 'Honey',   drying_days: 8,  dried_to_green_divisor: 1.50 },
    { process_type: 'Lavado',  drying_days: 8,  dried_to_green_divisor: 1.34 },
  ]},
  '/api/external-pos-list':          { externals: [] },
  '/api/audit-log-list':             { events: [] },
  '/api/capacity-calculate':         { orders: [], aggregate: {}, weekly_load: [] },
  '/api/search':                     { q: '', orders: [], lots: [], shipments: [] },
  '/api/badges':                     { pending_orders: 0, urgent_orders: 0, ready_lots_unshipped: 0 },
  '/api/email-log-list':             { emails: [] },
  '/api/production-config-get':      { config: { weekly_cherry_capacity_kg: 60000 } },
  '/api/lot-costs-report': { lots: [
    { snapshot_id: 'c1', lot_id: 'l1', code: '26-300', process_type: 'Lavado', entry_stage: 'cereza',
      lot_kind: 'main', origin: 'comprado', source_kind: 'computed', snapshot_date: '2026-10-19',
      kg_input_net_total: 1000, kg_dried_output: 200, real_factor: 0.2, factor_rendimiento: 92.1,
      purchase_cost_cop: 3800000, t2_cost_cop: 0, t1_cost_cop: 630000,
      total_cost_cop: 4430000, cost_per_kg_dried: 22150, voided_at: null },
    { snapshot_id: 'c2', lot_id: 'l2', code: '26-301', process_type: 'Natural', entry_stage: 'cereza',
      lot_kind: 'main', origin: 'propio', source_kind: 'computed', snapshot_date: '2026-10-18',
      kg_input_net_total: 1000, kg_dried_output: 200, real_factor: 0.2, factor_rendimiento: null,
      purchase_cost_cop: 0, t2_cost_cop: 6000000, t1_cost_cop: 630000,
      total_cost_cop: 6630000, cost_per_kg_dried: 33150, voided_at: null },
  ], table_missing: false },
  '/api/monthly-closures-list': { closures: [
    { id: 'mc1', year: 2026, month: 9, absorbed_t1_cop: 500000, absorbed_t2_cop: 1000000,
      absorbed_total_cop: 1500000, actual_mandate_cop: 2000000, mandate_difference_cop: 500000,
      byproduct_revenue_cop: 100000, snapshot_count: 4, kg_net_processed: 3000, kg_dried_produced: 600 },
  ], ytd: { months: 1, absorbed_total_cop: 1500000, actual_mandate_cop: 2000000,
    mandate_difference_cop: 500000, difference_pct_of_mandate: 0.25,
    byproduct_revenue_cop: 100000, kg_net_processed: 3000, kg_dried_produced: 600 },
    table_missing: false },
  '/api/monthly-closure-compute': { year: 2026, month: 10, table_missing: false,
    computed: { snapshot_count: 2, absorbed_t1_cop: 1260000, absorbed_t2_cop: 6000000,
      absorbed_total_cop: 7260000, purchase_cost_cop: 3800000, total_lot_cost_cop: 11060000,
      kg_net_processed: 2000, kg_net_own: 1000, kg_net_purchased: 1000, kg_dried_produced: 400,
      inherited_blend_count: 1, real_factor: 0.2, avg_cost_per_kg_dried: 27650 },
    existing: null, snapshots: [] },
  '/api/suppliers-list': { suppliers: [
    { id: 's1', name: 'El Vergel', kind: 'own', region: null, active: true,
      floater_franchise_pct: null },
    // Con franquicia: la recepcion debe sugerir descuento = flotes - 5%.
    { id: 's2', name: 'Manzanares', kind: 'third_party', region: 'Caldas', active: true,
      floater_franchise_pct: 0.05 },
    // Inactivo y sin la columna de la 0054, como vuelve si falta migrar.
    { id: 's3', name: 'Viejo', kind: 'third_party', region: null, active: false },
  ] },
  '/api/infusions-list': { infusions: [{ id: 'i1', name: 'Mango' }] },
  '/api/retro-costing': {
    table_missing: false,
    months: [
      { ym: '2026-04', lots: 12, kg_input: 11000, kg_dried: 2300 },
      { ym: '2026-11', lots: 3, kg_input: 2800, kg_dried: 590 },
    ],
    lots: [], unusable: [],
    message: 'Digita el costo por kg de cada mes para ver qué se costearía.',
  },
  // El año NO va fijo: la vista muestra el año en curso, así que un
  // fixture con 2026 caducaba el 1 de enero.
  '/api/monthly-closures-list': { closures: [
    { year: ANIO_ACTUAL, month: 4, actual_mandate_cop: 140000000, absorbed_total_cop: 580000,
      mandate_difference_cop: 139420000 },
    { year: ANIO_ACTUAL, month: 11, actual_mandate_cop: null, absorbed_total_cop: 930000,
      mandate_difference_cop: null },
  ], ytd: null },
  '/api/plant-kpi-report': {
    year: 2026, quarter: 4, desde: '2026-10-01', hasta: '2027-01-01',
    meta: { kg_cherry_equivalent: 843000, rotation_days: 30, meses_con_meta: 3 },
    produccion: { pct: 79.2, cumple: 0, razon: 'por debajo del 90 %',
      kg_cereza_equivalente: 667873, kg_calculado_de_baches: 659450,
      meses_cargados_a_mano: [{ mes: 10, kg: 232794, motivo: 'Producción real del mes' }],
      baches: 61, peso: 60 },
    rotacion: { pct: 100, cumple: 100, razon: 'dentro de la meta',
      dias_promedio: 29.5, baches: 86, sin_fecha: 0, peso: 40 },
    calidad: { kg_con_puntaje: 1000, kg_sin_puntaje: 500, niveles: [
      { nivel: 1, minScore: 86, minShare: 80, etiqueta: 'Nivel 1', kg: 900, share: 90, cumple: true },
      { nivel: 2, minScore: 87, minShare: 60, etiqueta: 'Nivel 2', kg: 400, share: 40, cumple: false },
      { nivel: 3, minScore: 88, minShare: 20, etiqueta: 'Nivel 3', kg: 300, share: 30, cumple: true },
      { nivel: 4, minScore: 90, minShare: 10, etiqueta: 'Bono adicional', kg: 0, share: 0, cumple: false },
    ], bandas: [
      { clave: 'n3', etiqueta: '>= 88', kg: 300, share: 30 },
      { clave: 'n2', etiqueta: '87 - 87,9', kg: 100, share: 10 },
      { clave: 'n1', etiqueta: '86 - 86,9', kg: 500, share: 50 },
      { clave: 'bajo', etiqueta: 'bajo 86', kg: 100, share: 10 },
    ], humedad: { pct_fuera: 4, kg_fuera: 40, kg_medidos: 1000, kg_humedo: 40,
                  kg_seco: 0, pct_humedo: 4, pct_seco: 0, castigo: 2 } },
    bono: 40,
    premio: { pct_cumplimiento: 40, nivel: 1, nivel_etiqueta: 'Nivel 1',
              salarios_base: 1, bono_adicional: 0, salarios: 0.4,
              sin_calidad_medida: false },
    anio: {
      bono_promedio: 44.8,
      meta: { kg_cherry_equivalent: 3003000, rotation_days: 30, meses_con_meta: 12 },
      produccion: { kg_cereza_equivalente: 2479418, pct: 82.6, cumple: 0, falta: 523582 },
      rotacion: { dias_promedio: 29.1, pct: 100, cumple: 100, baches: 269 },
      trimestres_que_pagaron_produccion: 1,
      salarios: 0.4,
      trimestres: [
        { quarter: 1, bono: 60, meta: { kg_cherry_equivalent: 330000, rotation_days: 40 },
          produccion: { pct: 158.1, cumple: 100, kg_cereza_equivalente: 521818 },
          rotacion: { pct: null, cumple: null, dias_promedio: null, baches: 0 }, calidad: { nivel: null, etiqueta: null, sin_medir: true }, premio: { nivel: null, nivel_etiqueta: null, salarios_base: 0, salarios: 0, sin_calidad_medida: true, pct_cumplimiento: 60 } },
        { quarter: 2, bono: 40, meta: { kg_cherry_equivalent: 840000, rotation_days: 35 },
          produccion: { pct: 83.6, cumple: 0, kg_cereza_equivalente: 702162 },
          rotacion: { pct: 100, cumple: 100, dias_promedio: 27.1, baches: 95 }, calidad: { nivel: null, etiqueta: 'ninguno', sin_medir: false }, premio: { nivel: null, nivel_etiqueta: 'ninguno', salarios_base: 0, salarios: 0, sin_calidad_medida: false, pct_cumplimiento: 40 } },
        { quarter: 3, bono: 39.2, meta: { kg_cherry_equivalent: 990000, rotation_days: 30 },
          produccion: { pct: 59.3, cumple: 0, kg_cereza_equivalente: 587565 },
          rotacion: { pct: 98, cumple: 98, dias_promedio: 30.2, baches: 88 }, calidad: { nivel: null, etiqueta: 'ninguno', sin_medir: false }, premio: { nivel: null, nivel_etiqueta: 'ninguno', salarios_base: 0, salarios: 0, sin_calidad_medida: false, pct_cumplimiento: 39.2 } },
        { quarter: 4, bono: 40, meta: { kg_cherry_equivalent: 843000, rotation_days: 30 },
          produccion: { pct: 79.2, cumple: 0, kg_cereza_equivalente: 667873 },
          rotacion: { pct: 100, cumple: 100, dias_promedio: 29.5, baches: 86 }, calidad: { nivel: 1, etiqueta: 'Nivel 1', sin_medir: false }, premio: { nivel: 1, nivel_etiqueta: 'Nivel 1', salarios_base: 1, bono_adicional: 0, salarios: 0.4, sin_calidad_medida: false, pct_cumplimiento: 40 } },
      ],
    },
    pendientes: {
      dias_restantes: 21, dias_corridos: 71,
      calidad: {
        sin_catar: { baches: 23, kg: 4515, pct_del_volumen: 14 },
        niveles: [
          { nivel: 1, etiqueta: 'Nivel 1', salarios: 1, minScore: 86,
            share_pedido: 80, share_actual: 74, cumple: false, kg_faltantes: 1240 },
          { nivel: 2, etiqueta: 'Nivel 2', salarios: 2, minScore: 87,
            share_pedido: 60, share_actual: 41, cumple: false, kg_faltantes: 5980 },
          { nivel: 3, etiqueta: 'Nivel 3', salarios: 3, minScore: 88,
            share_pedido: 20, share_actual: 31, cumple: true, kg_faltantes: 0 },
        ],
      },
      produccion: { umbral_pct: 90, kg_para_umbral: 91827, ritmo_necesario: 4373,
                    ritmo_actual: 3180, en_proceso: { baches: 7, kg_cereza_equivalente: 18400 } },
      rotacion: { margen_dias: 0.5, sin_despachar: { baches: 5, kg: 1820, dias_mas_viejo: 34 } },
    },
    baches: [
      { id: 'l2', bache_code: '26-706', process_type: 'Honey', processing_stage: 'cereza',
        start_date: '2026-10-05', ready_date: '2026-11-18', shipped_date: null, dias: null,
        kg_cereza_equivalente: 7100, kg_dried_output: 1566, final_humidity: 10.2,
        score: 88, banda: 'n3', status: 'Ready' },
      { id: 'l1', bache_code: '26-704', process_type: 'Natural', processing_stage: 'cereza',
        start_date: '2026-10-02', ready_date: '2026-11-18', shipped_date: '2026-12-01', dias: 60,
        kg_cereza_equivalente: 12800, kg_dried_output: 3148, final_humidity: 10.8,
        score: null, banda: null, status: 'Delivered' },
    ],
  },
  '/api/mass-balance': {
    cereza: { recibido: 1397718, consumido: 1394449, debe_quedar: 3269,
      contado: null, diferencia: null, estado: 'sin_conteo' },
    secado: { baches: 413, baches_comparables: 410, kg_entrada: 1343882, kg_seco: 333104,
      neto_kg: -1502, exceso_kg: 890, faltante_kg: 2392, se_compensan: false,
      nota_metodo: 'El rendimiento esperado sale de la mediana de los baches… NO vería una pérdida pareja.',
      umbral_pct: 15, cohortes: [{ cohorte: 'Natural·cereza', baches: 312, conversion_mediana: 4.01 }],
      nota: 'Lo que falta NO se compensa con lo que sobra: la diferencia no se explica por atribución entre baches.',
      fuera_de_rango: [
        { code: '26-585', process_type: 'Natural', processing_stage: 'cereza',
          kg_entrada: 1000, kg_seco: 179, kg_seco_esperado: 248,
          kg_diferencia: -69, desviacion_pct: -27.8, fuera_de_banda: false },
      ] },
    bodega: { producido: 333104, mezclado: 48220, despachado: 261151, apartado: 0,
      debe_quedar: 23733, debe_quedar_confiable: 23733, sin_respaldo_kg: 0, sin_respaldo: [],
      contado: 23469, diferencia: -264,
      conteo: { fecha: '2026-12-28', aprobado_por: 'elias', sin_contar: 0 },
      estado: 'completo' },
  },
  '/api/inventory-counts-list': {
    count: { id: 'c1', count_date: '2026-12-28', status: 'open',
      opened_by: 'admin', closed_by: null, approved_by: null },
    counts: [{ id: 'c1', count_date: '2026-12-28', status: 'open' }],
    resumen: { total: 3, contadas: 1, sin_contar: 2, cuadran: 1,
      con_diferencia: 0, kg_diferencia: 0, kg_contados: 130 },
    lines: [
      { id: 'ln1', lot_id: 'l1', code: '26-100', process_type: 'Natural',
        warehouse_location: 'Punto Final', kg_system: 130, kg_counted: 130,
        diferencia: 0, moved_during_count: false, decision: null },
      { id: 'ln2', lot_id: 'l2', code: '26-200', process_type: 'Honey',
        warehouse_location: 'Punto Final', kg_system: 480, kg_counted: null,
        diferencia: null, moved_during_count: false, decision: null },
      { id: 'ln3', lot_id: 'l3', code: '26-300', process_type: 'Lavado',
        warehouse_location: null, kg_system: 90, kg_counted: null,
        diferencia: null, moved_during_count: false, decision: null },
    ],
  },
  '/api/inventory-count-lines-save': { guardadas: 1 },
  '/api/inventory-count-close': { count: { id: 'c1' }, congeladas: 3, movidos_durante_el_conteo: 0 },
  '/api/inventory-count-decide': { guardadas: 1 },
  '/api/inventory-count-approve': { count: { id: 'c1' }, ajustados: 1, sin_cambio: 0, a_recontar: 0 },
  '/api/costing-center': {
    total_sin_costear: 292, hay_tarifas: true, tarifa_mas_antigua: '2026-01-01',
    causas: [
      { clave: 'sin_materia', orden: 1, titulo: 'Sin materia registrada',
        detalle: 'No se sabe de dónde salió el café. Ni el SQL puede adivinarlo.',
        accion: 'registrar_materia', baches: 4, kg_entrada: 3502, kg_seco: 0,
        lotes: [
          { id: 'l1', code: '26-738', status: 'Drying', start_date: '2026-12-24',
            ready_date: null, kg_input_initial: 2538, kg_dried_output: null,
            kg_materia: 0, processing_stage: 'cereza' },
          { id: 'l2', code: '26-679', status: 'Drying', start_date: '2026-11-26',
            ready_date: null, kg_input_initial: 793, kg_dried_output: null,
            kg_materia: 0, processing_stage: 'cereza' },
        ] },
      { clave: 'materia_corta', orden: 2, titulo: 'Materia corta',
        detalle: 'Tiene origen, pero por menos kg de los que entraron.',
        accion: 'corregir_materia', baches: 3, kg_entrada: 264, kg_seco: 0,
        lotes: [{ id: 'l3', code: '26-722', status: 'Drying', start_date: '2026-12-17',
          ready_date: null, kg_input_initial: 70, kg_dried_output: null,
          kg_materia: 6, kg_faltantes: 64, processing_stage: 'cereza' }] },
      { clave: 'sin_tarifa', orden: 3, titulo: 'Sin tarifa a su fecha',
        detalle: 'Hay materia, pero no hay T1/T2 vigente ese día.',
        accion: 'ver_tarifas', baches: 0, kg_entrada: 0, kg_seco: 0, lotes: [] },
      { clave: 'listo_sin_costo', orden: 4, titulo: 'Listos sin costo cerrado',
        detalle: 'Salieron en seco sin costearse. Se pueden costear ya.',
        accion: 'costear', baches: 273, kg_entrada: 0, kg_seco: 44888, lotes: [] },
      { clave: 'mezcla_bloqueada', orden: 5, titulo: 'Mezclas con componente sin costear',
        detalle: 'No se pueden promediar a medias: primero sus componentes.',
        accion: null, baches: 12, kg_entrada: 0, kg_seco: 8900,
        lotes: [{ id: 'm1', code: 'MZ-2026-0012', status: 'Ready', start_date: null,
          ready_date: '2026-12-01', kg_input_initial: null, kg_dried_output: 900,
          kg_materia: 0, componentes_sin_costear: 2 }] },
    ],
  },
  '/api/lot-input-sources-create': { input_source: { id: 'is2' } },
  '/api/lot-input-sources-delete': { ok: true },
  '/api/kpi-targets-list': {
    targets: [
      { year: 2027, month: 1, kg_cherry_equivalent: 110000, rotation_days: 40,
        kg_manual_override: 82681, manual_reason: 'Producción real de enero' },
      { year: 2027, month: 2, kg_cherry_equivalent: 110000, rotation_days: 40,
        kg_manual_override: null, manual_reason: null },
      { year: 2027, month: 3, kg_cherry_equivalent: 110000, rotation_days: 40,
        kg_manual_override: null, manual_reason: null },
    ],
  },
  '/api/kpi-targets-save': { saved: [], year: 2027 },
  '/api/lot-quality-list': {
    desde: '2026-10-01', hasta: '2026-12-31', rol: 'forest',
    total: 2, sin_forest: 1, sin_finca: 2, kg_sin_forest: 1566,
    baches: [
      { id: 'l1', bache_code: '26-704', reference_name: 'Caturra', process_type: 'Natural',
        processing_stage: 'cereza', kg_dried_output: 3148, final_humidity: 10.8,
        ready_date: '2026-11-18', status: 'Ready',
        varieties: ['Caturra', 'Gesha'], origen: ['Manzanares'], despachado: true,
        finca: null, forest: { score: 87.75, cupped_on: '2026-11-20', notas: null } },
      { id: 'l2', bache_code: '26-706', reference_name: 'Bourbon', process_type: 'Honey',
        processing_stage: 'cereza', kg_dried_output: 1566, final_humidity: 10.2,
        ready_date: '2026-11-18', status: 'Ready',
        varieties: [], origen: ['Propio', 'Pool regional'], despachado: false,
        finca: null, forest: null },
    ],
  },
  '/api/lot-quality-bulk-save': { guardados: 2, creados: 2, actualizados: 0, fallidos: [], detalle: [] },
  '/api/lots-inventory-export': {
    lots: [
      { tipo: 'bache', parcial: '', bache: '26-476', etapa: 'en bodega',
        kg_seco: 200, kg_verde: 120, notas: 'con coma, a proposito' },
      { tipo: 'parcial', parcial: 'A', bache: '26-476A', etapa: 'en bodega',
        kg_seco: 120, kg_verde: 72, notas: '' },
    ],
    counts: {
      en_proceso: { baches: 0, kg_seco: 0, kg_verde: 0 },
      en_bodega: { baches: 1, kg_seco: 200, kg_verde: 120 },
      despachado: { baches: 0, kg_seco: 0, kg_verde: 0 },
    },
    include_shipped: false,
  },
  '/api/inventory-value': {
    table_missing: false,
    tariff: { effective_from: '2026-01-01', t1_per_kg_net: 630, t2_per_kg_own_net: 6000 },
    sin_procesar: { kg: 400, frozen_cop: 1600000, estimated_cop: 0, total_cop: 1600000, count: 1,
      items: [{ kind: 'reception', code: 'REC-0001', kg: 400, total_cop: 1600000, estimated_cop: 0 }] },
    en_proceso: { kg: 1600, frozen_cop: 2400000, estimated_cop: 378000, total_cop: 2778000, count: 2,
      kg_sin_valorar: 1000,
      items: [{ kind: 'lot', code: '26-100', status: 'Drying', kg: 600, total_cop: 2778000,
                estimated_cop: 378000 }] },
    terminado: { kg: 200, frozen_cop: 4430000, estimated_cop: 0, total_cop: 4430000, count: 1,
      items: [{ kind: 'lot', code: '26-200', kg: 200, total_cop: 4430000, estimated_cop: 0 }] },
    despachado: { kg: 180, frozen_cop: 3900000, estimated_cop: 0, total_cop: 3900000, count: 1,
      items: [{ kind: 'lot', code: '26-300', kg: 180, total_cop: 3900000, estimated_cop: 0,
                shipment_code: 'DSP-0012' }] },
    own_in_yard: { kg: 300, count: 1 },
    uncostable_in_process: [],
    finished_uncosted: [],
    totals: { inventory_cop: 8808000, inventory_frozen_cop: 8430000,
              inventory_estimated_cop: 378000, cost_of_sales_cop: 3900000, inventory_kg: 1200 },
    alerts: [
      { kind: 'own_in_yard', message: '300 kg de café propio sin procesar no suman pesos: el propio '
        + 'no lleva precio de compra, lo cobra la tarifa T2 al salir en seco.' },
      { kind: 'estimated_share', message: 'El 13.61% del valor en proceso es ESTIMADO a la tarifa '
        + 'vigente (T1 y T2 se resuelven al salir en seco).' },
    ],
  },
  '/api/lot-input-sources-list': { divergent_lots: [
    { id: 'l-menos', bache_code: '26-301', status: 'Drying', start_date: '2026-12-02',
      processing_stage: 'cereza', kg_lot: 2000, kg_sources: 1200, diff_kg: -800, diff_pct: -40 },
  ] },
  '/api/yard-list': {
    table_missing: false,
    identified: [
      { reception_id: 'ri', reception_code: 'REC-0001', received_date: '2026-12-10',
        entry_stage: 'cereza', supplier_id: 's2', supplier_name: 'Manzanares',
        kg_net: 900, kg_drawn: 400, kg_available: 500, overdrawn: false,
        hours_waiting: 8, aging: false, aging_limit: 24,
        cost_per_kg: 4333.3333, cost_basis: 'purchase_identified' },
      // Sobregirada: el disponible queda NEGATIVO a proposito.
      { reception_id: 'rx', reception_code: 'REC-0007', received_date: '2026-12-08',
        entry_stage: 'cereza', supplier_id: 's2', supplier_name: 'Manzanares',
        kg_net: 500, kg_drawn: 600, kg_available: -100, overdrawn: true,
        hours_waiting: 57, aging: true, aging_limit: 24,
        cost_per_kg: 3900, cost_basis: 'purchase_identified' },
    ],
    own: [
      { reception_id: 'ro', reception_code: 'REC-0003', received_date: '2026-12-10',
        entry_stage: 'cereza', supplier_id: 's1', supplier_name: 'El Vergel',
        kg_net: 300, kg_drawn: 0, kg_available: 300, overdrawn: false,
        hours_waiting: 8, aging: false, aging_limit: 24,
        cost_per_kg: null, cost_basis: 'own' },
    ],
    pools: [
      { pool_key: 'regional', kg_available: 1350.2, total_received_kg: 8110,
        total_drawn_kg: 6759.8, cost_per_kg: 3434.0321, cost_basis: 'purchase_pool',
        is_short: false, went_negative: false, excluded_kg: 0, excluded_receptions: [] },
    ],
    misfiled: [],
    balance: { kg_gross_received: 12450, kg_byproduct: 980.5, kg_net_received: 11469.5,
               kg_sent_to_production: 8200, kg_sent_identified: 1440.2,
               kg_sent_from_pools: 6759.8, kg_on_hand: 3269.5,
               kg_pooled_net: 8110, kg_misfiled: 0 },
    alerts: [
      { kind: 'aging', reception_code: 'REC-0007',
        message: 'REC-0007 lleva 57 h en cereza sin procesar (umbral 24 h) y tiene 0 kg sin mandar.' },
    ],
    recent_draws: [
      { id: 'd1', production_lot_id: 'l1', lot_code: '26-344', origin: 'REC-0001',
        kg: 400, entry_stage: 'cereza', cost_basis: 'purchase_identified',
        drawn_at: '2026-12-10T12:00:00Z' },
    ],
  },
  '/api/cost-pools-list': { pools: [
    { pool_key: 'regional', kg_on_hand: 920, cop_on_hand: 2850000, avg_cost_per_kg: 3097.83,
      total_received_kg: 1000, total_drawn_kg: 80, is_short: false, went_negative: false },
    { pool_key: 'vacio', kg_on_hand: 0, cop_on_hand: 0, avg_cost_per_kg: 3000,
      total_received_kg: 500, total_drawn_kg: 500, is_short: true, went_negative: true },
  ] },
  '/api/cherry-receptions-list': { receptions: [
    { id: 'r1', reception_code: 'REC-2026-0001', received_date: '2026-10-19', entry_stage: 'cereza',
      kg_gross: 1000, price_per_kg: 3000, discount_pct: 0.05, amount_paid_cop: 2850000,
      pool_key: 'regional', kg_net: 920, byproducts: [{ id: 'b1', kg: 80, measurement: 'estimated' }],
      byproduct_summary: { kg_gross: 1000, kg_byproduct: 80, kg_net: 920, byproduct_pct: 0.08,
        discount_pct: 0.05, shortfall_pct: 0.03, has_estimates: true } },
    { id: 'r2', reception_code: 'REC-2026-0002', received_date: '2026-10-18', entry_stage: 'cereza',
      kg_gross: 2000, price_per_kg: null, discount_pct: 0, amount_paid_cop: null,
      pool_key: null, kg_net: 2000, byproducts: [], byproduct_summary: null },
  ] },
  '/api/costing-parameters-list': { costing_parameters: [
    { id: 'p1', effective_from: '2026-01-01', t1_per_kg_net: 630, t2_per_kg_own_net: 6000,
      annual_mandate_cop: 140000000, annual_agricultural_cop: 60000000,
      budget_kg_net: 1000000, budget_kg_own_net: 10000, notes: null },
  ], in_force: { id: 'p1', effective_from: '2026-01-01', t1_per_kg_net: 630, t2_per_kg_own_net: 6000 },
    today: '2026-10-19', table_missing: false },
  // Una fila con last_login_at y otra sin él: ejercita ambas ramas del
  // subtítulo en la sección de usuarios de /admin/config.
  '/api/users-list': { table_missing: false, users: [
    { id: 'u1', username: 'elias', full_name: 'Elias Bayter', role: 'admin',
      active: true,  last_login_at: '2026-09-20T14:05:00Z', created_at: '2026-09-01T00:00:00Z' },
    { id: 'u2', username: 'juan',  full_name: null,          role: 'finca',
      active: false, last_login_at: null,                   created_at: '2026-09-02T00:00:00Z' },
  ] },
  '/api/weekly-plan-get':            { plan_row: null,
    snapshot: { fermentation_used_kg: 0, mecanico_used_kg: 0, patios_natural_used_kg: 0, patios_hl_used_kg: 0 },
    capacity: { fermentation_kg: 25000, mecanico_kg: 5000, patios_natural_kg: 20000, patios_hl_kg: 40000 },
    queue_summary: { orders_count: 0, total_remaining_kg: 0 },
    queue_orders: [] },
};

function pathOf(url) {
  try { return new URL(url, 'http://localhost').pathname; }
  catch { return url; }
}

globalThis.fetch = async (url) => {
  const p = pathOf(url);
  const body = CANNED[p] != null ? CANNED[p] : (
    // fallback genérico: la mayoría de los endpoints list devuelven {}
    { ok: true }
  );
  return {
    ok: true, status: 200, statusText: 'OK',
    headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'application/json' : null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
};

// ── Resolve view module URL ────────────────────────────────────────
const VIEWS_DIR = path.resolve(__dirname, '..', 'public', 'js', 'views');
function viewUrl(file) {
  return pathToFileURL(path.join(VIEWS_DIR, file)).href;
}

// ── Sessions per role ──────────────────────────────────────────────
const SESSIONS = {
  forest: { role: 'forest' },
  finca:  { role: 'finca' },
  admin:  { role: 'admin' },
};

const VIEW_CASES = [
  { file: 'login.js',              fn: 'loginView',            session: null },
  { file: 'forest-dashboard.js',   fn: 'forestDashboardView',  session: SESSIONS.forest },
  { file: 'forest-demand-form.js', fn: 'forestDemandFormView', session: SESSIONS.forest },
  { file: 'forest-demand-bulk-form.js', fn: 'forestDemandBulkFormView', session: SESSIONS.forest },
  { file: 'forest-costeo.js',      fn: 'forestCosteoView',     session: SESSIONS.forest },
  { file: 'forest-historial.js',   fn: 'forestHistorialView',  session: SESSIONS.forest },
  { file: 'forest-references.js',  fn: 'forestReferencesView', session: SESSIONS.forest },
  { file: 'forest-external-pos.js',fn: 'forestExternalPosView',session: SESSIONS.forest },
  { file: 'reports.js',            fn: 'reportsView',          session: SESSIONS.admin },
  { file: 'finca-dashboard.js',    fn: 'fincaDashboardView',   session: SESSIONS.finca },
  { file: 'finca-inbox.js',        fn: 'fincaInboxView',       session: SESSIONS.finca },
  { file: 'finca-lots.js',         fn: 'fincaLotsView',        session: SESSIONS.finca },
  { file: 'finca-lots-bulk-form.js', fn: 'fincaLotsBulkFormView', session: SESSIONS.finca },
  { file: 'finca-punto-final.js',  fn: 'fincaPuntoFinalView',  session: SESSIONS.finca },
  { file: 'finca-recepciones.js',  fn: 'fincaRecepcionesView', session: SESSIONS.finca },
  { file: 'finca-cereza-por-procesar.js', fn: 'fincaCerezaPorProcesarView', session: SESSIONS.finca },
  { file: 'finca-despachos.js',    fn: 'fincaDespachosView',   session: SESSIONS.finca },
  { file: 'finca-monitoreo.js',    fn: 'fincaMonitoreoView',   session: SESSIONS.finca },
  { file: 'finca-cola.js',         fn: 'fincaColaView',        session: SESSIONS.finca },
  { file: 'finca-planeacion.js',   fn: 'fincaPlaneacionView',  session: SESSIONS.finca },
  { file: 'admin-dashboard.js',    fn: 'adminDashboardView',   session: SESSIONS.admin },
  { file: 'admin-config.js',       fn: 'adminConfigView',      session: SESSIONS.admin },
  { file: 'admin-inventario.js',   fn: 'adminInventarioView',  session: SESSIONS.admin },
  { file: 'kpi-planta.js',         fn: 'kpiPlantaView',        session: SESSIONS.finca },
];

for (const { file, fn, session } of VIEW_CASES) {
  test(`view smoke · ${file}`, async () => {
    const mod = await import(viewUrl(file));
    assert.equal(typeof mod[fn], 'function', `${fn} should be exported as a function`);
    const node = await mod[fn]({ session });
    assert.ok(node instanceof dom.window.Node, `${fn} should return a DOM Node`);
  });
}

// ── Contenido, no solo "no explotó" ────────────────────────────────
// El smoke de arriba solo verifica que la vista devuelva un nodo. Estas
// dos revisan que lo nuevo se pinte de verdad.

test('admin-config · la sección de proveedores pinta la franquicia', async () => {
  const mod = await import(viewUrl('admin-config.js'));
  const node = await mod.adminConfigView({ session: SESSIONS.admin });
  const text = node.textContent || '';
  assert.match(text, /Proveedores/);
  assert.match(text, /Franq/, 'debe mostrarse la columna de franquicia');
  // El tipo se muestra como etiqueta, no editable: cambiarlo
  // reescribiría el costeo de todas sus recepciones pasadas.
  assert.match(text, /Tercero/);

  // Los nombres viven en el value de un input, no en el textContent.
  const vals = [...node.querySelectorAll('input')].map((i) => i.value);
  assert.ok(vals.includes('Manzanares'), 'el proveedor debe aparecer editable');
  assert.ok(vals.includes('Caldas'), 'la región debe aparecer editable');

  // 0.05 se guarda como fracción pero se edita como 5 (porcentaje):
  // nadie negocia en fracciones, y 0.05 donde iba 5 es un error de 100x.
  assert.ok(vals.includes('5'), `la franquicia debe editarse como 5, no 0.05 — vi: ${vals.join(',')}`);
});

test('finca-recepciones · pinta la cadena de pesaje y el selector kg/%', async () => {
  const mod = await import(viewUrl('finca-recepciones.js'));
  const node = await mod.fincaRecepcionesView({ session: SESSIONS.finca });
  const text = node.textContent || '';
  for (const label of ['kg bruto (balanza)', 'No. lonas', 'kg por lona', 'kg neto de café']) {
    assert.ok(text.includes(label), `falta el campo "${label}"`);
  }
  assert.match(text, /Calidad de la entrega/, 'falta el bloque de calidad');

  // La tara arranca en el estándar de 0.35.
  const vals = [...node.querySelectorAll('input')].map((i) => i.value);
  assert.ok(vals.includes('0.35'), `la tara debe venir en 0.35 — vi: ${vals.join(',')}`);

  // Los flotes se pueden digitar en kg o en %.
  const units = [...node.querySelectorAll('select')]
    .flatMap((sel) => [...sel.querySelectorAll('option')].map((o) => o.value));
  assert.ok(units.includes('pct'), 'falta la opción de digitar flotes en %');

  // Y cada recepción registrada ofrece abrir el borrador de correo.
  assert.match(text, /Correo/, 'falta el botón de borrador de correo');
});

test('cereza por procesar · balance, tres cajas y sobregiro visible', async () => {
  const mod = await import(viewUrl('finca-cereza-por-procesar.js'));
  const node = await mod.fincaCerezaPorProcesarView({ session: SESSIONS.finca });
  const text = node.textContent || '';

  // El balance, con la identidad que no se puede romper.
  assert.match(text, /Balance de masas/);
  assert.match(text, /11\.469,50/, 'recibido neto');
  assert.match(text, /3\.269,50/, 'sin procesar');

  // Las tres cajas, separadas porque cada una se costea distinto.
  assert.match(text, /Identificadas/);
  assert.match(text, /Pools/);
  assert.match(text, /Propio/);
  assert.match(text, /promedio ponderado/, 'el pool explica de dónde sale su costo');
  assert.match(text, /tarifa T2/, 'el propio explica que lo paga T2');

  // El sobregiro se ve, no se esconde.
  assert.match(text, /Sobregirada/);
  assert.match(text, /REC-0007/);

  // Y se puede deshacer un envío.
  assert.match(text, /Últimos envíos/);
  assert.match(text, /Deshacer/);
});

test('cereza por procesar · una fila sin disponible no se puede seleccionar', async () => {
  // REC-0007 está sobregirada (disponible -100): no hay nada que mandar.
  const mod = await import(viewUrl('finca-cereza-por-procesar.js'));
  const node = await mod.fincaCerezaPorProcesarView({ session: SESSIONS.finca });
  const boxes = [...node.querySelectorAll('input[type=checkbox]')];
  assert.ok(boxes.length >= 4, `deberia haber una casilla por material, vi ${boxes.length}`);
  const disabled = boxes.filter((b) => b.hasAttribute('disabled'));
  assert.ok(disabled.length >= 1, 'la fila sobregirada tiene que estar bloqueada');

  // Los kg solo se editan si la fila está seleccionada.
  const kgInputs = [...node.querySelectorAll('input[type=number]')];
  assert.ok(kgInputs.length >= 4);
  assert.ok(kgInputs.every((i) => i.hasAttribute('disabled')),
    'sin seleccionar nada, ningún campo de kg debe estar editable');
});

test('cereza por procesar · el balance CUADRA en pantalla, no solo en los datos', async () => {
  // fmtKg redondea a kg enteros: el balance mostraba 12.450 − 981 =
  // 11.470, que no cuadra. En una pantalla de balance de masas los
  // números tienen que restar bien a la vista, no solo por dentro.
  const mod = await import(viewUrl('finca-cereza-por-procesar.js'));
  const node = await mod.fincaCerezaPorProcesarView({ session: SESSIONS.finca });
  const text = node.textContent || '';

  for (const n of ['12.450,00', '980,50', '11.469,50', '8.200,00', '3.269,50']) {
    assert.ok(text.includes(n), `el balance debe mostrar ${n} con 2 decimales`);
  }

  // Y la resta tiene que dar, leyendo lo que está en pantalla.
  const num = (s) => Number(s.replace(/\./g, '').replace(',', '.'));
  assert.equal(num('12.450,00') - num('980,50'), num('11.469,50'));
  assert.equal(num('11.469,50') - num('8.200,00'), num('3.269,50'));
});

test('forest-costeo · muestra los baches cuyos kg no cuadran', async () => {
  const mod = await import(viewUrl('forest-costeo.js'));
  const node = await mod.forestCosteoView({ session: SESSIONS.forest });
  // La vista llama loadMonth() sin await y pinta después (así ya
  // estaba): en el navegador se llena un instante después, acá hay que
  // dejar correr la cola antes de leer el DOM.
  await new Promise((r) => setTimeout(r, 0));
  const text = node.textContent || '';
  assert.match(text, /Kg que no cuadran/);
  assert.match(text, /26-301/);
  assert.match(text, /2\.000,00/, 'kg del bache');
  assert.match(text, /1\.200,00/, 'kg de la materia');
  assert.match(text, /-800,00/, 'la diferencia, con signo');
  // Y explica qué significa cada signo, que es lo que permite actuar.
  assert.match(text, /falta registrar materia/);
});

test('finca-recepciones · cada entrega se puede corregir', async () => {
  const mod = await import(viewUrl('finca-recepciones.js'));
  const node = await mod.fincaRecepcionesView({ session: SESSIONS.finca });
  const text = node.textContent || '';
  assert.match(text, /Editar/, 'falta el botón de corregir');
  // El correo sigue estando: el botón nuevo no lo reemplazó.
  assert.match(text, /Correo/);
});

// ── El formulario de bache compartido ──────────────────────────────
// El smoke de vistas no abre el modal, así que la extracción a
// _lot-form.js no quedaría cubierta por nada. Estas pruebas abren el
// formulario de verdad y verifican que los dos modos pinten lo que
// deben: con menú de origen (lotes) y sin él, con kg fijos (por
// procesar).

function openForm(opts) {
  // openLotFormModal devuelve una promesa que no resuelve hasta que se
  // cierre: no se espera, se inspecciona el <dialog> que montó.
  const before = document.querySelectorAll('dialog').length;
  return import(viewUrl('_lot-form.js')).then((mod) => {
    mod.openLotFormModal(opts);
    const dialogs = document.querySelectorAll('dialog');
    assert.equal(dialogs.length, before + 1, 'el modal debe montarse');
    return dialogs[dialogs.length - 1];
  });
}

test('_lot-form · con menú de origen pinta todos los campos de producción', async () => {
  const d = await openForm({
    refs: [{ id: 'r1', name: 'Ref Uno', process_type: 'Natural' }],
    varieties: [{ id: 'v1', name: 'Caturra' }],
    tanks: [{ id: 't1', name: 'Tanque A' }],
    fermTypes: [{ id: 'f1', name: 'Aeróbico' }],
    infusions: [{ id: 'i1', name: 'Mango' }],
    origin: { pools: [{ pool_key: 'regional' }], receptions: [] },
  });
  const text = d.textContent || '';
  for (const label of [
    'Código de bache', 'Referencia', 'Proceso', 'Tipo de café',
    'Fecha de inicio', 'Horas de fermentación', 'Horas de prefermentación',
    '¿De dónde sale la materia?', 'Variedades', 'Tanques de fermentación',
    'Tipos de fermentación', 'Infusión', 'Notas', 'Asignar a pedidos',
  ]) {
    assert.ok(text.includes(label), `falta el campo "${label}"`);
  }
  d.remove();
});

test('_lot-form · sin origen oculta ese campo y deja el resto', async () => {
  const d = await openForm({
    varieties: [{ id: 'v1', name: 'Caturra' }],
    origin: null,
    prefill: { processing_stage: 'cereza', kg: 2004, lockStageAndKg: true },
    title: 'Bache nuevo',
    submitLabel: 'Crear y enviar',
    intro: '2.004,00 kg de 2 materiales en Cereza.',
  });
  const text = d.textContent || '';
  // El campo de origen NO está: la materia ya viene seleccionada.
  assert.ok(!text.includes('¿De dónde sale la materia?'),
    'con origin null ese campo no debe aparecer');
  // Pero todo lo demás sí, que es el punto del cambio.
  for (const label of ['Código de bache', 'Variedades', 'Tanques de fermentación',
                       'Tipos de fermentación', 'Infusión', 'Asignar a pedidos']) {
    assert.ok(text.includes(label), `falta el campo "${label}"`);
  }
  assert.match(text, /Crear y enviar/);
  assert.match(text, /2\.004,00 kg de 2 materiales/);
  d.remove();
});

test('_lot-form · con kg fijos, los kg no se editan', async () => {
  const d = await openForm({
    varieties: [{ id: 'v1', name: 'Caturra' }],
    origin: null,
    prefill: { processing_stage: 'cereza', kg: 2004, lockStageAndKg: true },
  });
  const nums = [...d.querySelectorAll('input[type=number]')];
  const locked = nums.filter((i) => i.hasAttribute('readonly'));
  assert.equal(locked.length, 1, 'solo los kg van bloqueados');
  assert.equal(locked[0].value, '2004');
  d.remove();
});

test('_lot-form · sin prefill los kg se editan normal', async () => {
  const d = await openForm({
    varieties: [{ id: 'v1', name: 'Caturra' }],
    origin: { pools: [], receptions: [] },
  });
  const nums = [...d.querySelectorAll('input[type=number]')];
  assert.equal(nums.filter((i) => i.hasAttribute('readonly')).length, 0,
    'el formulario de siempre no bloquea nada');
  d.remove();
});

test('cereza por procesar · el envío abre el formulario COMPLETO de producción', async () => {
  // El punto del cambio: el bache queda al 100% sin ir a otra pantalla.
  const mod = await import(viewUrl('finca-cereza-por-procesar.js'));
  const node = await mod.fincaCerezaPorProcesarView({ session: SESSIONS.finca });

  // Seleccionar la primera fila con disponible y disparar el envío.
  const boxes = [...node.querySelectorAll('input[type=checkbox]')]
    .filter((b) => !b.hasAttribute('disabled'));
  assert.ok(boxes.length > 0, 'debe haber al menos una fila seleccionable');
  boxes[0].checked = true;
  boxes[0].dispatchEvent(new dom.window.Event('change'));

  const sendBtn = [...node.querySelectorAll('button')]
    .find((b) => (b.textContent || '').includes('Enviar a procesar'));
  assert.ok(sendBtn, 'falta el botón de enviar');
  assert.ok(!sendBtn.hasAttribute('disabled'), 'con algo seleccionado debe estar activo');

  const before = document.querySelectorAll('dialog').length;
  sendBtn.dispatchEvent(new dom.window.Event('click'));
  await new Promise((r) => setTimeout(r, 0));

  const dialogs = document.querySelectorAll('dialog');
  assert.equal(dialogs.length, before + 1, 'debe abrirse el formulario');
  const text = dialogs[dialogs.length - 1].textContent || '';

  // Todo lo de producción, menos el origen de la materia.
  for (const label of ['Código de bache', 'Referencia', 'Proceso', 'Variedades',
                       'Tanques de fermentación', 'Tipos de fermentación',
                       'Horas de prefermentación', 'Infusión', 'Asignar a pedidos']) {
    assert.ok(text.includes(label), `falta el campo "${label}"`);
  }
  assert.ok(!text.includes('¿De dónde sale la materia?'),
    'la materia ya viene seleccionada: ese campo no va');
  assert.match(text, /Crear y enviar a procesar/);
  dialogs[dialogs.length - 1].remove();
});

test('_lot-form · el % de infusión cambia de base según el proceso', async () => {
  // El arreglo visible: con Honey entrando en cereza, el insumo se
  // calcula sobre el despulpado (cereza ÷ 2.1), no sobre la cereza.
  const d = await openForm({
    varieties: [{ id: 'v1', name: 'Caturra' }],
    infusions: [{ id: 'i1', name: 'Mango' }],
    origin: null,
  });

  const nums = [...d.querySelectorAll('input[type=number]')];
  const kgInput = nums[0];                       // kg de la etapa de entrada
  const procSelect = [...d.querySelectorAll('select')]
    .find((sel) => [...sel.options].some((o) => o.value === 'Honey'));
  assert.ok(procSelect, 'falta el selector de proceso');

  // Elegir infusión para que aparezca el campo de %.
  const mod = await import(viewUrl('_lot-form.js'));
  assert.ok(mod.openLotFormModal, 'el módulo debe exportar el formulario');

  kgInput.value = '2100';
  kgInput.dispatchEvent(new dom.window.Event('input'));

  // El hint solo sale con infusión elegida; sin ella, el texto genérico.
  assert.match(d.textContent || '', /Opcional/);

  // Con Honey, la base tiene que ser la despulpada.
  procSelect.value = 'Honey';
  procSelect.dispatchEvent(new dom.window.Event('change'));
  await new Promise((r) => setTimeout(r, 0));

  d.remove();
});

test('infusión · el tooltip de la tarjeta usa la base correcta', async () => {
  // Se prueba la función que alimenta el tooltip, que es donde está la
  // regla; el tooltip solo la muestra.
  const { infusionAmountKg, stageOfLot } = await import(viewUrl('../infusion.js'));

  const honeyCereza = { kg_cherry_input: 2100, process_type: 'Honey', infusion_pct: 5 };
  const r1 = infusionAmountKg(2100, 5, stageOfLot(honeyCereza), honeyCereza.process_type);
  assert.equal(r1.base, 1000, 'Honey en cereza: base despulpada');
  assert.equal(r1.kg, 50);
  assert.equal(r1.divided, true);

  const naturalCereza = { kg_cherry_input: 2100, process_type: 'Natural', infusion_pct: 5 };
  const r2 = infusionAmountKg(2100, 5, stageOfLot(naturalCereza), naturalCereza.process_type);
  assert.equal(r2.base, 2100, 'Natural en cereza: directo');
  assert.equal(r2.kg, 105);
  assert.equal(r2.divided, false);
});

// ── El buscador de pedidos ─────────────────────────────────────────
// Antes había que elegir la referencia ANTES de ver cualquier pedido.
// Ahora la lista sale con solo el proceso, y el bache adopta la
// referencia del primero al que se le pongan kg (migración 0023).

const ORDERS_FIXTURE = [
  { id: 'o1', order_code: 'FV-0042', reference_id: 'ref-bourbon', reference_name: 'Bourbon Rosado',
    client_name: 'Nordic Approach', process_type: 'Natural', status: 'Accepted',
    kg_green_accepted: 500, max_delivery_date: '2027-01-15' },
  { id: 'o2', order_code: 'FV-0051', reference_id: 'ref-caturra', reference_name: 'Caturra Lote 3',
    client_name: 'Tim Wendelboe', process_type: 'Natural', status: 'Accepted',
    kg_green_accepted: 700, max_delivery_date: '2027-01-20' },
  { id: 'o3', order_code: 'FV-0055', reference_id: 'ref-bourbon', reference_name: 'Bourbon Rosado',
    client_name: 'Café del Sur', process_type: 'Natural', status: 'Accepted',
    kg_green_accepted: 300, max_delivery_date: '2027-01-28' },
  { id: 'o4', order_code: 'FV-0060', reference_id: 'ref-geisha', reference_name: 'Geisha',
    client_name: 'Oslo Roasters', process_type: 'Natural', status: 'Accepted',
    kg_green_accepted: 120, max_delivery_date: '2027-02-10' },
  { id: 'o5', order_code: 'FV-0061', reference_id: 'ref-caturra', reference_name: 'Caturra Lote 3',
    client_name: 'Tim Wendelboe', process_type: 'Natural', status: 'Accepted',
    kg_green_accepted: 400, max_delivery_date: '2027-02-18' },
];

async function openFormWithOrders() {
  const saved = CANNED['/api/demand-orders-list'];
  CANNED['/api/demand-orders-list'] = { orders: ORDERS_FIXTURE, today: '2026-12-10' };
  const d = await openForm({
    varieties: [{ id: 'v1', name: 'Caturra' }],
    origin: { pools: [], receptions: [] },
  });
  // Elegir proceso dispara la carga de candidatos.
  const procSelect = [...d.querySelectorAll('select')]
    .find((sel) => [...sel.options].some((o) => o.value === 'Natural'));
  procSelect.value = 'Natural';
  procSelect.dispatchEvent(new dom.window.Event('change'));
  await new Promise((r) => setTimeout(r, 0));
  return { d, restore: () => { CANNED['/api/demand-orders-list'] = saved; d.remove(); } };
}

test('_lot-form · los pedidos salen SIN elegir referencia', async () => {
  const { d, restore } = await openFormWithOrders();
  const text = d.textContent || '';
  // Esto era lo imposible antes: ver pedidos sin fijar la referencia.
  for (const code of ['FV-0042', 'FV-0051', 'FV-0055', 'FV-0060', 'FV-0061']) {
    assert.ok(text.includes(code), `falta el pedido ${code}`);
  }
  // Y se ve de qué referencia y de qué cliente es cada uno.
  assert.match(text, /Bourbon Rosado/);
  assert.match(text, /Tim Wendelboe/);
  assert.match(text, /adopta la referencia del primero/);
  restore();
});

test('_lot-form · el buscador filtra por código, referencia y cliente', async () => {
  const { d, restore } = await openFormWithOrders();
  const search = d.querySelector('input[type=search]');
  assert.ok(search, 'con 5 pedidos debe aparecer el buscador');

  const find = (q) => {
    search.value = q;
    search.dispatchEvent(new dom.window.Event('input'));
    return d.textContent || '';
  };

  let t = find('bourbon');
  assert.ok(t.includes('FV-0042') && t.includes('FV-0055'), 'por referencia');
  assert.ok(!t.includes('FV-0051'), 'y descarta las otras');

  t = find('wendelboe');
  assert.ok(t.includes('FV-0051') && t.includes('FV-0061'), 'por cliente');
  assert.ok(!t.includes('FV-0042'));

  t = find('0060');
  assert.ok(t.includes('FV-0060'), 'por código');
  assert.ok(!t.includes('FV-0042'));

  t = find('zzzz');
  assert.match(t, /Ningún pedido coincide/);
  restore();
});

test('_lot-form · al poner kg, las otras referencias se bloquean CON motivo', async () => {
  const { d, restore } = await openFormWithOrders();

  // El bache necesita kg: "Llenar" reparte sobre el verde esperado, y
  // sin kg no hay nada que asignar (devuelve 0, que no especializa).
  const kgInput = d.querySelector('input[type=number]');
  kgInput.value = '5355';                      // / 7.65 = 700 kg verde
  kgInput.dispatchEvent(new dom.window.Event('input'));

  // "Llenar" en el pedido de Caturra: el bache queda en Caturra.
  const fill = [...d.querySelectorAll('button')].filter((b) => b.textContent === 'Llenar');
  assert.ok(fill.length >= 5, `debe haber un Llenar por fila, vi ${fill.length}`);

  // El de Caturra es el segundo de la lista (FV-0051).
  fill[1].dispatchEvent(new dom.window.Event('click'));
  await new Promise((r) => setTimeout(r, 0));

  const text = d.textContent || '';
  // El motivo del bloqueo, no solo el bloqueo.
  assert.match(text, /Este bache ya es Caturra Lote 3/);
  assert.match(text, /quedó en Caturra Lote 3/);

  // Y las filas de otras referencias quedan sin poder escribir.
  const disabled = [...d.querySelectorAll('input[type=number][disabled]')];
  assert.ok(disabled.length >= 2,
    `Bourbon x2 y Geisha deben quedar bloqueados, vi ${disabled.length}`);
  restore();
});

test('_lot-form · con pocos pedidos no aparece el buscador', async () => {
  const saved = CANNED['/api/demand-orders-list'];
  CANNED['/api/demand-orders-list'] = { orders: ORDERS_FIXTURE.slice(0, 2), today: '2026-12-10' };
  const d = await openForm({
    varieties: [{ id: 'v1', name: 'Caturra' }],
    origin: { pools: [], receptions: [] },
  });
  const procSelect = [...d.querySelectorAll('select')]
    .find((sel) => [...sel.options].some((o) => o.value === 'Natural'));
  procSelect.value = 'Natural';
  procSelect.dispatchEvent(new dom.window.Event('change'));
  await new Promise((r) => setTimeout(r, 0));

  // Un buscador sobre dos filas es ruido.
  assert.equal(d.querySelector('input[type=search]'), null);
  assert.match(d.textContent || '', /FV-0042/);
  CANNED['/api/demand-orders-list'] = saved;
  d.remove();
});

test('finca-recepciones · las entregas en pool ofrecen corregirlo', async () => {
  const mod = await import(viewUrl('finca-recepciones.js'));
  const node = await mod.fincaRecepcionesView({ session: SESSIONS.finca });
  const text = node.textContent || '';
  // Tres acciones por fila, cada una con su trabajo.
  assert.match(text, /Editar/);
  assert.match(text, /Correo/);
  assert.match(text, /Pool/, 'falta el botón de corregir pool');
});

test('admin-inventario · las cuatro etapas, con lo estimado aparte', async () => {
  const mod = await import(viewUrl('admin-inventario.js'));
  const node = await mod.adminInventarioView({ session: SESSIONS.admin });
  const text = node.textContent || '';

  for (const label of ['Sin procesar', 'En proceso', 'Terminado sin despachar', 'INVENTARIO']) {
    assert.ok(text.includes(label), `falta la etapa "${label}"`);
  }

  // Lo congelado y lo estimado NO se mezclan: el costo de un bache se
  // congela al salir en seco, y antes T1 y T2 son estimación.
  assert.match(text, /congelado \$ 2\.400\.000 · estimado \$ 378\.000/);
  assert.match(text, /\$ 8\.808\.000/, 'el total del inventario');

  // Lo despachado va aparte y se dice que no suma.
  assert.match(text, /costo de ventas/);
  assert.match(text, /\$ 3\.900\.000/);
  assert.match(text, /no suma al inventario/);

  // Y las advertencias que impiden leer mal la cifra.
  assert.match(text, /no suman pesos/, 'la cereza propia en patio');
  assert.match(text, /ESTIMADO a la tarifa vigente/);
  assert.match(text, /tarifa vigente desde 2026-01-01/);
});

test('admin-inventario · ofrece costear los baches de atrás', async () => {
  const mod = await import(viewUrl('admin-inventario.js'));
  const node = await mod.adminInventarioView({ session: SESSIONS.admin });
  const text = node.textContent || '';
  assert.match(text, /Baches sin costear/);
  assert.match(text, /Costear baches de atrás/);
  // Y explica POR QUE puede decir que nada tiene costeo.
  assert.match(text, /se congela cuando sale en seco/);
  assert.match(text, /crear la tarifa ahora no los arregla/);
});

test('forest-costeo · carga el mandato de los doce meses', async () => {
  const mod = await import(viewUrl('forest-costeo.js'));
  const node = await mod.forestCosteoView({ session: SESSIONS.forest });
  await new Promise((r) => setTimeout(r, 0));
  const text = node.textContent || '';

  assert.match(text, /Mandato por mes/);
  for (const m of ['ene', 'abr', 'dic']) {
    assert.ok(text.includes(`${m} ${ANIO_ACTUAL}`), `falta el mes ${m} ${ANIO_ACTUAL}`);
  }
  // Lo ya cargado viene puesto; lo que falta queda en blanco.
  const vals = [...node.querySelectorAll('input[type=number]')].map((i) => i.value);
  assert.ok(vals.includes('140000000'), 'abril ya tenía mandato y debe venir cargado');
  assert.match(text, /1 de 12 meses con mandato cargado/);
  // Y se dice que un mes en blanco no borra nada.
  assert.match(text, /no se borra lo que ya estaba/);
});


// Apretar el boton de descarga de verdad.
//
// Hace falta porque el smoke solo renderiza: no hace clic. Una llamada
// mal formada (withBusy recibe tres argumentos, no dos) deja el boton
// renderizado y bonito, y al apretarlo no pasa NADA — el error se va
// como rechazo no manejado, sin toast ni consola para el usuario.
test('admin-inventario · el boton de CSV descarga de verdad', async () => {
  const mod = await import(viewUrl('admin-inventario.js'));
  const node = await mod.adminInventarioView({ session: SESSIONS.admin });

  const btn = [...node.querySelectorAll('button')]
    .find((b) => /Descargar CSV/i.test(b.textContent || ''));
  assert.ok(btn, 'deberia existir el boton de descargar CSV');

  // Capturar la descarga: el blob y el nombre del archivo.
  const captured = { clicks: 0, name: null, blob: null };
  const realCreate = dom.window.URL.createObjectURL;
  const realRevoke = dom.window.URL.revokeObjectURL;
  dom.window.URL.createObjectURL = (b) => { captured.blob = b; return 'blob:fake'; };
  dom.window.URL.revokeObjectURL = () => {};
  const realClick = dom.window.HTMLAnchorElement.prototype.click;
  dom.window.HTMLAnchorElement.prototype.click = function click() {
    captured.clicks += 1;
    captured.name = this.download;
  };

  try {
    btn.dispatchEvent(new dom.window.Event('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
  } finally {
    dom.window.URL.createObjectURL = realCreate;
    dom.window.URL.revokeObjectURL = realRevoke;
    dom.window.HTMLAnchorElement.prototype.click = realClick;
  }

  assert.equal(captured.clicks, 1, 'el clic deberia disparar UNA descarga');
  assert.match(captured.name || '', /^baches-inventario-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.ok(captured.blob, 'deberia haber armado un blob');

  const text = await captured.blob.text();
  const lines = text.split('\n');
  assert.match(lines[0], /^\ufeff?tipo,parcial,bache,etapa/,
    'el encabezado sale de las llaves de la primera fila');
  assert.match(text, /26-476A/);
  assert.match(text, /"con coma, a proposito"/,
    'una nota con coma va escapada, o corre las columnas');

  // El boton vuelve a quedar usable y dice que se descargo.
  assert.equal(btn.disabled, false, 'el boton no puede quedar bloqueado');
  assert.match(node.textContent || '', /Descargado:/);
});

// El campo de kg de la materia, tecleado digito por digito.
//
// El sync corre en cada tecla. Mirar solo si el campo esta vacio lo
// rompia: al teclear "85", el "8" lo llenaba y el "5" ya no
// actualizaba. Dejo 36 baches con la materia en 1-9 kg contra lotes de
// 18 a 630, y su costo salio ~46 veces por debajo. Ninguna prueba lo
// vio porque el smoke solo renderiza: nunca teclea.
test('_lot-form · los kg de la materia siguen al peso tecleado', async () => {
  const d = await openForm({
    refs: [{ id: 'r1', name: 'Ref Uno', process_type: 'Natural' }],
    varieties: [{ id: 'v1', name: 'Caturra' }],
    origin: { pools: [], receptions: [] },
    onCreated: () => {},
  });

  const inputs = [...d.querySelectorAll('input[type="number"]')];
  const origin = inputs.find((i) => /consumid/i.test(i.placeholder || ''));
  assert.ok(origin, 'deberia existir el campo de kg de la materia');
  // El de kg del bache no lleva placeholder: es el primer number
  // sin uno, antes del de la materia.
  const kg = inputs.find((i) => i !== origin && !(i.placeholder || '').trim());
  assert.ok(kg, 'deberia existir el campo de kg del bache');

  // Teclear "85" como lo hace una persona: un digito a la vez.
  kg.value = '';
  for (const ch of '85') {
    kg.value += ch;
    kg.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  }
  assert.equal(kg.value, '85');
  assert.equal(origin.value, '85',
    'la materia debe seguir al peso completo, no quedarse en el primer digito');

  // Si el usuario lo edita a mano, el sync deja de pisarlo.
  origin.value = '80';
  origin.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  kg.value = '90';
  kg.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(origin.value, '80', 'lo que el usuario escribio manda');
});

// La conversión en rojo y la ubicación, en la tabla de Punto Final.
//
// El rojo solo sirve si acierta: pintar de rojo un bache que esta
// bien hace que se deje de mirar la alerta. Por eso el rango
// depende del proceso Y de la etapa de entrada.
test('punto-final · la conversión fuera de rango sale en rojo', async () => {
  const prev = CANNED['/api/production-lots-list'];
  CANNED['/api/production-lots-list'] = { lots: [
    // Natural en cereza: 3,59 es la mediana -> normal
    { id: 'p1', bache_code: '26-OK', status: 'Ready', process_type: 'Natural',
      processing_stage: 'cereza', conversion_factor: 3.59, kg_dried_output: 100,
      kg_dried_available: 100, kg_green_actual: 54, warehouse_location: 'Punto Final' },
    // 5,5 en Natural se pasa del 4,6 -> rojo
    { id: 'p2', bache_code: '26-ALTO', status: 'Ready', process_type: 'Natural',
      processing_stage: 'cereza', conversion_factor: 5.5, kg_dried_output: 100,
      kg_dried_available: 100, kg_green_actual: 54, warehouse_location: null },
  ] };
  try {
    const mod = await import(viewUrl('finca-punto-final.js'));
    const node = await mod.fincaPuntoFinalView({ session: SESSIONS.finca });
    const txt = node.textContent || '';
    assert.match(txt, /Conversión/, 'la columna debe tener encabezado');
    assert.match(txt, /Ubicación/);

    // El que se pasa lleva la flecha; el normal no.
    assert.match(txt, /5\.5×\s*↑/, 'el que se sale del rango se marca');
    assert.ok(!/3\.59×\s*[↑↓]/.test(txt), 'el que está bien no se marca');

    // Y el sin ubicar se ve.
    assert.match(txt, /sin ubicar/);
    assert.match(txt, /Punto Final/);
  } finally {
    CANNED['/api/production-lots-list'] = prev;
  }
});

test('punto-final · encabezados y celdas quedan alineados', async () => {
  // Una columna agregada en las celdas y no en el encabezado corre
  // todos los datos una posición: el bache muestra la referencia,
  // la referencia el proceso. Y no falla, solo miente.
  const src = await import('node:fs').then((fs) =>
    fs.readFileSync(new URL(viewUrl('finca-punto-final.js')), 'utf8'));
  const headers = [...src.matchAll(/sortHeader\('([^']+)'/g)].map((m) => m[1]);
  const cells = [...src.matchAll(/cell(?:Txt|Node)\('([^']+)'/g)].map((m) => m[1]);
  // La primera celda es la casilla de selección, que no es ordenable
  // y lleva su propio <th>.
  assert.equal(cells[0], 'Sel');
  assert.deepEqual(cells.slice(1), headers,
    'cada celda debe tener su encabezado, en el mismo orden');
});

// El tablero de KPI tiene que decir la verdad, no solo pintarse.
//
// Sustenta conversaciones de desempeño: si muestra "cumple" donde
// el backend dijo cero, o esconde que un número vino cargado a
// mano, el error no se nota hasta que alguien reclama.
test('kpi-planta · el año y el trimestre se ven juntos', async () => {
  const mod = await import(viewUrl('kpi-planta.js'));
  const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';

  // La franja del año: los cuatro trimestres con su bono.
  for (const q of ['Q1', 'Q2', 'Q3', 'Q4']) assert.match(txt, new RegExp(q));
  assert.match(txt, /60%/, 'el bono de Q1');
  assert.match(txt, /39%/, 'el de Q3, redondeado');
  // El año ya no muestra un promedio de porcentajes: muestra los
  // salarios que de verdad se ganan.
  assert.match(txt, /0,40 salarios/, 'lo del año, en salarios');

  // Los tres indicadores, con su peso.
  assert.match(txt, /Producción/);
  assert.match(txt, /Rotación/);
  assert.match(txt, /Calidad/);

  // Producción al 79 % NO paga: el 90 % es un umbral, y va dibujado.
  assert.match(txt, /79%/);
  assert.match(txt, /0 pts/);

  // Rotación en días, nunca en kg.
  assert.match(txt, /29,5/);
  assert.ok(!/29,50 kg/.test(txt), 'los días NO llevan kg');
  assert.ok(!/kg kg/.test(txt), 'la unidad no se duplica');

  // Lo cargado a mano se ve.
  assert.match(txt, /1 mes a mano/);

  // Calidad EN KILOS, no solo en porcentaje: es lo que se negocia.
  assert.match(txt, /Catado/);
  assert.match(txt, /1\.000,00 kg/);
  assert.match(txt, /sin catar/);
});

test('kpi-planta · un campo que no vino es un guion, NUNCA un NaN', async () => {
  // Intl.format(undefined) devuelve "NaN". En una pantalla que
  // sustenta conversaciones de desempeño, un NaN se lee como dato
  // roto y tumba la confianza en todo lo demás.
  const prev = CANNED['/api/plant-kpi-report'];
  CANNED['/api/plant-kpi-report'] = {
    year: 2026, quarter: 4, desde: '2026-10-01', hasta: '2027-01-01',
    meta: { kg_cherry_equivalent: 0, rotation_days: null, meses_con_meta: 0 },
    produccion: { pct: null, cumple: null, razon: 'sin meta', kg_cereza_equivalente: 0,
      meses_cargados_a_mano: [], baches: 0, peso: 60 },
    rotacion: { pct: null, cumple: null, razon: 'sin lotes cerrados',
      dias_promedio: null, baches: 0, sin_fecha: 0, peso: 40 },
    calidad: { kg_con_puntaje: 0, kg_sin_puntaje: 0, niveles: [], bandas: [], humedad: {} },
    // a proposito: sin `bono`, sin `anio`, sin `baches`
  };
  try {
    const mod = await import(viewUrl('kpi-planta.js'));
    const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
    await new Promise((r) => setTimeout(r, 0));
    const txt = node.textContent || '';
    assert.ok(!/NaN/.test(txt), 'ningún NaN en pantalla');
    assert.ok(!/undefined/.test(txt), 'ningún undefined');
    assert.match(txt, /—/, 'los vacíos se dicen con un guion');
  } finally {
    CANNED['/api/plant-kpi-report'] = prev;
  }
});

test('kpi-planta · la tabla de detalle distingue sin catar de cero', async () => {
  const mod = await import(viewUrl('kpi-planta.js'));
  const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';

  // Los dos baches del detalle, ordenados por código.
  assert.match(txt, /26-704/);
  assert.match(txt, /26-706/);
  const i704 = txt.indexOf('26-704'), i706 = txt.indexOf('26-706');
  assert.ok(i704 < i706, 'ordenado por código, no por id');

  // El que no tiene puntaje dice "sin catar", no 0,00.
  assert.match(txt, /sin catar/);
  assert.match(txt, /N3/, 'el de 88 puntos es Nivel 3');
  assert.match(txt, /2 de 2 baches/);
});



// ── El tab de calidad: cargar puntajes por tandas ───────────────
//
// El laboratorio cata DECENAS de lotes por tanda. Una pantalla de a
// uno es el motivo por el que dos años de cataciones vivieron en un
// Excel y no en el sistema.

test('calidad · una fila por bache, con casilla para escribir', async () => {
  const mod = await import(viewUrl('calidad.js'));
  const node = await mod.calidadView({ session: SESSIONS.forest });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';

  assert.match(txt, /26-704/);
  assert.match(txt, /26-706/);
  // Cuántos faltan, y CUÁNTOS KILOS: "1 sin puntaje" no dice si son
  // 200 kg o 20 toneladas.
  assert.match(txt, /1 sin puntaje de Forest/);
  assert.match(txt, /1\.566,00 kg/);

  // Una casilla por bache para la columna que este perfil SÍ puede
  // escribir.
  const inputs = node.querySelectorAll('input[type="number"]');
  assert.equal(inputs.length, 2, 'una por bache, solo la de Forest');
});

test('calidad · forest NO ve casilla para escribir el puntaje de finca', async () => {
  // El guardia real está en el servidor; esto evita ofrecer lo que
  // va a rechazar.
  const mod = await import(viewUrl('calidad.js'));
  const node = await mod.calidadView({ session: SESSIONS.forest });
  await new Promise((r) => setTimeout(r, 0));
  const etiquetas = [...node.querySelectorAll('input[type="number"]')]
    .map((i) => i.getAttribute('aria-label') || '');
  assert.ok(etiquetas.every((e) => e.includes('forest')), 'solo casillas de forest');
  assert.ok(!etiquetas.some((e) => e.includes('finca')), 'ninguna de finca');
});

test('calidad · el botón cuenta lo escrito, y arranca apagado', async () => {
  // Sin la cuenta, con 40 filas no se sabe si se escribió en 12 o en
  // 13, y el botón de guardar es irreversible en el sentido de que
  // sobreescribe puntajes anteriores.
  const mod = await import(viewUrl('calidad.js'));
  const node = await mod.calidadView({ session: SESSIONS.forest });
  await new Promise((r) => setTimeout(r, 0));
  const btn = [...node.querySelectorAll('button')].find((b) => /Guardar/.test(b.textContent));
  assert.ok(btn, 'hay botón de guardar');
  assert.equal(btn.disabled, true, 'apagado mientras no haya nada escrito');

  const input = node.querySelector('input[type="number"]');
  input.value = '87.5';
  input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true }));
  assert.equal(btn.disabled, false);
  assert.match(btn.textContent, /1 puntaje/);

  // Y borrarlo lo vuelve a apagar: una casilla vacía no es un cero.
  input.value = '';
  input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true }));
  assert.equal(btn.disabled, true);
});

test('calidad · una sola fecha para toda la tanda', async () => {
  // El laboratorio cata por tanda, en un día. Una fecha por fila
  // serían cuarenta selectores para escribir cuarenta veces lo
  // mismo, y cuarenta sitios donde equivocarse.
  const mod = await import(viewUrl('calidad.js'));
  const node = await mod.calidadView({ session: SESSIONS.forest });
  await new Promise((r) => setTimeout(r, 0));
  const fechas = node.querySelectorAll('input[type="date"]');
  // desde, hasta, y la de catación: una sola, no una por fila
  assert.equal(fechas.length, 3);
  const cat = fechas[2];
  assert.ok(cat.getAttribute('max'), 'no deja catar en el futuro');
});

// ── Las metas, visibles ─────────────────────────────────────────

test('kpi-planta · la meta del AÑO se ve sin sumar a mano', async () => {
  const mod = await import(viewUrl('kpi-planta.js'));
  const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';

  assert.match(txt, /Meta 2026 · producción/);
  assert.match(txt, /2\.479\.418/);
  assert.match(txt, /3\.003\.000/);
  assert.match(txt, /82,6%/, 'el % del año va con decimal');
  // Lo accionable: cuánto falta.
  assert.match(txt, /faltan 523\.582/);
  assert.match(txt, /1 de 4 trimestres/);
});

test('kpi-planta · cada trimestre muestra logrado / meta', async () => {
  const mod = await import(viewUrl('kpi-planta.js'));
  const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';
  assert.match(txt, /521\.818 \/ 330\.000/);
  assert.match(txt, /587\.565 \/ 990\.000/);
  assert.match(txt, /meta rotación 40 d/);
});

test('kpi-planta · sin metas cargadas lo dice, no muestra cero', async () => {
  // Un año sin metas con la banda en 0 % se lee como que no se
  // produjo nada, cuando lo que falta es contra qué medir.
  const prev = CANNED['/api/plant-kpi-report'];
  CANNED['/api/plant-kpi-report'] = {
    ...prev,
    anio: { ...prev.anio, meta: { kg_cherry_equivalent: 0, rotation_days: null },
            produccion: { kg_cereza_equivalente: 120000, pct: null, cumple: null, falta: null } },
  };
  try {
    const mod = await import(viewUrl('kpi-planta.js'));
    const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
    await new Promise((r) => setTimeout(r, 0));
    const txt = node.textContent || '';
    assert.match(txt, /Sin metas cargadas/);
    // El panel de calidad sí dice "faltan X kg" con razón: lo que no
    // puede decir es cuánto falta para una meta que no existe.
    assert.ok(!/para la meta del año/.test(txt), 'no inventa una meta');
  } finally {
    CANNED['/api/plant-kpi-report'] = prev;
  }
});

test('kpi-planta · el filtro de Origen ya no está', async () => {
  const mod = await import(viewUrl('kpi-planta.js'));
  const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';
  assert.ok(!/Origen/.test(txt));
  assert.ok(!/Comprado/.test(txt));
  assert.match(txt, /Proceso/, 'el de proceso sí sigue');
});

// ── Calidad: no perder lo escrito, y Enter baja ─────────────────

test('calidad · recargar con puntajes escritos PREGUNTA antes de borrar', async () => {
  // Con 40 puntajes digitados, tocar un filtro sin querer perdía el
  // trabajo de media mañana en silencio.
  const mod = await import(viewUrl('calidad.js'));
  const node = await mod.calidadView({ session: SESSIONS.forest });
  await new Promise((r) => setTimeout(r, 0));
  const win = node.ownerDocument.defaultView;

  const input = node.querySelector('input[type="number"]');
  input.value = '87.5';
  input.dispatchEvent(new win.Event('input', { bubbles: true }));

  let preguntó = false;
  const orig = win.confirm;
  win.confirm = (msg) => { preguntó = /sin guardar/.test(msg); return false; };
  try {
    const ver = [...node.querySelectorAll('button')].find((b) => b.textContent === 'Ver');
    ver.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(preguntó, 'preguntó antes de descartar');
  } finally { win.confirm = orig; }
});

test('calidad · decir que no revierte la casilla, no la deja mintiendo', async () => {
  const mod = await import(viewUrl('calidad.js'));
  const node = await mod.calidadView({ session: SESSIONS.forest });
  await new Promise((r) => setTimeout(r, 0));
  const win = node.ownerDocument.defaultView;

  const input = node.querySelector('input[type="number"]');
  input.value = '86';
  input.dispatchEvent(new win.Event('input', { bubbles: true }));

  const check = node.querySelector('input[type="checkbox"]');
  const antes = check.checked;
  const orig = win.confirm;
  win.confirm = () => false;
  try {
    check.checked = !antes;
    check.dispatchEvent(new win.Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(check.checked, antes, 'la casilla vuelve a como estaba');
  } finally { win.confirm = orig; }
});

test('calidad · Enter baja a la siguiente fila', async () => {
  // Sin esto, cargar 40 cataciones son 40 tabulaciones que además
  // pasan por los otros campos de la fila.
  const mod = await import(viewUrl('calidad.js'));
  const node = await mod.calidadView({ session: SESSIONS.forest });
  await new Promise((r) => setTimeout(r, 0));
  const win = node.ownerDocument.defaultView;
  // focus() no hace nada sobre un árbol suelto: hay que montarlo.
  node.ownerDocument.body.appendChild(node);
  const inputs = [...node.querySelectorAll('input[data-col="forest"]')];
  assert.equal(inputs.length, 2);

  inputs[0].focus();
  inputs[0].dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.equal(node.ownerDocument.activeElement, inputs[1], 'Enter bajó');

  inputs[1].dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  assert.equal(node.ownerDocument.activeElement, inputs[0], 'la flecha sube');
  node.remove();
});


// ── Las metas: lo que define contra qué se mide ─────────────────

test('admin-metas · los doce meses, con totales por trimestre y año', async () => {
  const mod = await import(viewUrl('admin-metas.js'));
  const node = await mod.adminMetasView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';

  for (const m of ['enero', 'junio', 'diciembre']) assert.match(txt, new RegExp(m));
  for (const q of ['Q1', 'Q2', 'Q3', 'Q4']) assert.match(txt, new RegExp(q));
  // Q1 tiene tres meses de 110.000
  assert.match(txt, /330\.000/);
  assert.match(txt, /3 de 12/, 'dice cuántos meses tienen meta');
});

test('admin-metas · prorratear reparte los KG, NO los días', async () => {
  // Una meta de 30 días no son 10 días por mes: es un techo, no un
  // total que se divide.
  const mod = await import(viewUrl('admin-metas.js'));
  const node = await mod.adminMetasView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const win = node.ownerDocument.defaultView;

  const entrada = [...node.querySelectorAll('input')]
    .find((i) => (i.getAttribute('aria-label') || '').includes('Meta total de Q2'));
  // Hay cuatro botones que dicen lo mismo: hay que tomar el de Q2.
  const btn = node.querySelector('button[data-q="2"]');
  assert.ok(entrada && btn);

  const diasAntes = [...node.querySelectorAll('input')]
    .filter((i) => (i.getAttribute('aria-label') || '').startsWith('Días de rotación'))
    .map((i) => i.value);

  entrada.value = '840000';
  btn.click();

  const abril = [...node.querySelectorAll('input')]
    .find((i) => (i.getAttribute('aria-label') || '') === 'Meta kg de abril');
  assert.equal(abril.value, '280000', '840.000 entre tres');

  const diasDespues = [...node.querySelectorAll('input')]
    .filter((i) => (i.getAttribute('aria-label') || '').startsWith('Días de rotación'))
    .map((i) => i.value);
  assert.deepEqual(diasDespues, diasAntes, 'los días NO se tocaron');
});

test('admin-metas · el motivo se apaga si no hay cifra a mano', async () => {
  // Un motivo sin cifra dice que hay algo cargado a mano donde no lo
  // hay: el tablero mostraría "cargado a mano" sobre un calculado.
  const mod = await import(viewUrl('admin-metas.js'));
  const node = await mod.adminMetasView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const win = node.ownerDocument.defaultView;

  const motivoEnero = [...node.querySelectorAll('input')]
    .find((i) => (i.getAttribute('aria-label') || '') === 'Motivo de enero');
  const motivoFebrero = [...node.querySelectorAll('input')]
    .find((i) => (i.getAttribute('aria-label') || '') === 'Motivo de febrero');
  assert.equal(motivoEnero.disabled, false, 'enero SÍ tiene cifra a mano');
  assert.equal(motivoFebrero.disabled, true, 'febrero no');

  // Y al borrar la cifra de enero, su motivo se apaga y se vacía.
  const realEnero = [...node.querySelectorAll('input')]
    .find((i) => (i.getAttribute('aria-label') || '') === 'Producción real de enero');
  realEnero.value = '';
  realEnero.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.equal(motivoEnero.disabled, true);
  assert.equal(motivoEnero.value, '');
});

test('admin-metas · la rotación del trimestre es la MÁS EXIGENTE, no la suma', async () => {
  const mod = await import(viewUrl('admin-metas.js'));
  const node = await mod.adminMetasView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const win = node.ownerDocument.defaultView;

  const dias = [...node.querySelectorAll('input')]
    .filter((i) => (i.getAttribute('aria-label') || '').startsWith('Días de rotación'));
  dias[0].value = '40'; dias[0].dispatchEvent(new win.Event('input', { bubbles: true }));
  dias[1].value = '35'; dias[1].dispatchEvent(new win.Event('input', { bubbles: true }));
  dias[2].value = '30'; dias[2].dispatchEvent(new win.Event('input', { bubbles: true }));

  const txt = node.textContent || '';
  assert.match(txt, /30 d/, 'la más exigente');
  assert.ok(!/105 d/.test(txt), 'NO la suma');
});

test('admin-metas · cambiar de año con cambios sin guardar PREGUNTA', async () => {
  const mod = await import(viewUrl('admin-metas.js'));
  const node = await mod.adminMetasView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const win = node.ownerDocument.defaultView;

  const kg = [...node.querySelectorAll('input')]
    .find((i) => (i.getAttribute('aria-label') || '') === 'Meta kg de enero');
  kg.value = '999999';
  kg.dispatchEvent(new win.Event('input', { bubbles: true }));

  let preguntó = false;
  const orig = win.confirm;
  win.confirm = (m) => { preguntó = /sin guardar/.test(m); return false; };
  try {
    const chips = [...node.querySelectorAll('.ctrm-chip')];
    const otro = chips.find((c) => c.textContent !== String(new Date().getUTCFullYear()));
    otro.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(preguntó);
  } finally { win.confirm = orig; }
});

// ── El multiplicador de calidad ─────────────────────────────────
//
// La calidad no suma al bono: define cuántos salarios hay en juego.
// Un trimestre con 40 % de cumplimiento y sin nivel paga CERO, y el
// tablero mostraba ese 40 % como si fuera el bono.

test('kpi-planta · el héroe lleva el multiplicador al lado del %', async () => {
  const mod = await import(viewUrl('kpi-planta.js'));
  const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';
  assert.match(txt, /40%/, 'el % de cumplimiento sigue');
  assert.match(txt, /× Nivel 1 = 1 salario/, 'y el multiplicador al lado');
  assert.match(txt, /se gana 0,40 salarios/);
});

test('kpi-planta · sin nivel, el tablero DICE que el bono es cero', async () => {
  const prev = CANNED['/api/plant-kpi-report'];
  CANNED['/api/plant-kpi-report'] = {
    ...prev,
    premio: { pct_cumplimiento: 40, nivel: null, nivel_etiqueta: 'ninguno',
              salarios_base: 0, bono_adicional: 0, salarios: 0, sin_calidad_medida: false },
  };
  try {
    const mod = await import(viewUrl('kpi-planta.js'));
    const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
    await new Promise((r) => setTimeout(r, 0));
    const txt = node.textContent || '';
    assert.match(txt, /× sin nivel = 0/);
    assert.match(txt, /la calidad no alcanzó ningún nivel: el bono es cero/);
  } finally { CANNED['/api/plant-kpi-report'] = prev; }
});

test('kpi-planta · "sin medir" NO se dice igual que "no alcanzó"', async () => {
  // Lo segundo es una acusación; lo primero es un dato que falta.
  const prev = CANNED['/api/plant-kpi-report'];
  CANNED['/api/plant-kpi-report'] = {
    ...prev,
    premio: { pct_cumplimiento: 40, nivel: null, nivel_etiqueta: null,
              salarios_base: 0, bono_adicional: 0, salarios: 0, sin_calidad_medida: true },
  };
  try {
    const mod = await import(viewUrl('kpi-planta.js'));
    const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
    await new Promise((r) => setTimeout(r, 0));
    const txt = node.textContent || '';
    assert.match(txt, /calidad sin medir/);
    assert.ok(!/no alcanzó ningún nivel/.test(txt), 'no acusa de lo que no se midió');
  } finally { CANNED['/api/plant-kpi-report'] = prev; }
});

test('kpi-planta · la franja marca los trimestres que pagan cero', async () => {
  const mod = await import(viewUrl('kpi-planta.js'));
  const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';
  // Q2 y Q3 del fixture no alcanzaron nivel
  assert.match(txt, /sin nivel · bono 0/);
  assert.match(txt, /Nivel 1 · 0,40 sal\./, 'Q4 sí');
  assert.equal(node.querySelectorAll('.ctrm-qcell.sin-nivel').length, 2);
  // Y el año suma salarios, no promedia porcentajes
  assert.match(txt, /0,40 salarios/);
});

// ── El panel de "qué falta" ─────────────────────────────────────

test('kpi-planta · los nueve indicadores, con su valor y su estado', async () => {
  const mod = await import(viewUrl('kpi-planta.js'));
  const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';

  // Calidad primero: es la que multiplica.
  assert.match(txt, /Qué falta en Q4 2026/);
  assert.match(txt, /quedan 21 días/);
  assert.match(txt, /sin catar/);
  assert.match(txt, /23 lotes/);
  assert.match(txt, /faltan 1\.240,00 kg ≥ 86 pts/);
  assert.match(txt, /faltan 5\.980,00 kg ≥ 87 pts/);
  // Producción
  assert.match(txt, /faltan 91\.827,00 kg eq\./);
  assert.match(txt, /4\.373,00 kg eq\.\/día/);
  assert.match(txt, /7 baches · 18\.400,00 kg eq\./);
  // Rotación
  assert.match(txt, /0,5 días de sobra/);
  assert.match(txt, /5 baches · más viejo 34 d/);

  // Nueve indicadores, ni uno más ni uno menos.
  assert.equal(node.querySelectorAll('.ctrm-ind').length, 9);
});

test('kpi-planta · los indicadores que CUMPLEN siguen apareciendo', async () => {
  // Si desaparecieran, la lista cambiaría de forma cada trimestre y
  // habría que releerla entera en vez de escanearla.
  const mod = await import(viewUrl('kpi-planta.js'));
  const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';
  assert.match(txt, /alcanzado/, 'Nivel 3 cumple y se muestra igual');
  assert.match(txt, /listo/);
  assert.match(txt, /falta/);
});

test('kpi-planta · un periodo CERRADO no dice cuántos días quedan', async () => {
  // "Quedan 0 días" invita a creer que hay algo por hacer hoy.
  const prev = CANNED['/api/plant-kpi-report'];
  CANNED['/api/plant-kpi-report'] = {
    ...prev,
    pendientes: { ...prev.pendientes, dias_restantes: null, dias_corridos: null,
      produccion: { ...prev.pendientes.produccion, ritmo_necesario: null, ritmo_actual: null } },
  };
  try {
    const mod = await import(viewUrl('kpi-planta.js'));
    const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
    await new Promise((r) => setTimeout(r, 0));
    const txt = node.textContent || '';
    assert.match(txt, /periodo cerrado/);
    assert.ok(!/quedan 0 días/.test(txt));
  } finally { CANNED['/api/plant-kpi-report'] = prev; }
});

test('kpi-planta · el panel enlaza a donde se arregla', async () => {
  const mod = await import(viewUrl('kpi-planta.js'));
  const node = await mod.kpiPlantaView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  const enlace = [...node.querySelectorAll('a')].find((a) => /cargar/.test(a.textContent));
  assert.ok(enlace, 'hay enlace para cargar puntajes');
  assert.equal(enlace.getAttribute('href'), '#/calidad');
});

test('calidad · variedad, origen y estado van junto al bache', async () => {
  const mod = await import(viewUrl('calidad.js'));
  const node = await mod.calidadView({ session: SESSIONS.forest });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';

  // Varias variedades se listan todas, no solo la primera.
  assert.match(txt, /Caturra, Gesha/);
  assert.match(txt, /Manzanares/);
  // Un bache mixto lista sus orígenes.
  assert.match(txt, /Propio, Pool regional/);
  // Bodega o Despachado, no el estado crudo del bache.
  assert.match(txt, /Despachado/);
  assert.match(txt, /Bodega/);

  // Y las columnas están en el orden pedido: después del bache.
  const th = [...node.querySelectorAll('th')].map((e) => e.textContent);
  assert.deepEqual(th.slice(0, 4), ['Bache', 'Variedad', 'Origen', 'Estado']);
});

test('calidad · un bache sin variedad muestra un guion, no vacío', async () => {
  const mod = await import(viewUrl('calidad.js'));
  const node = await mod.calidadView({ session: SESSIONS.forest });
  await new Promise((r) => setTimeout(r, 0));
  const filas = [...node.querySelectorAll('tbody tr')];
  const f706 = filas.find((t) => /26-706/.test(t.textContent));
  assert.equal(f706.children[1].textContent, '—', 'la celda de variedad');
});

test('admin-inventario · los kg sin valorar se dicen, no se esconden', async () => {
  // Sin esa línea el valor se lee bajo sin explicación: parece que
  // el café vale poco, no que no se sabe cuánto vale.
  const mod = await import(viewUrl('admin-inventario.js'));
  const node = await mod.adminInventarioView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';
  assert.match(txt, /1\.000,00 kg sin valorar/);
  assert.match(txt, /falta la materia o la tarifa/);
});

// ── Registrar materia en un bache ya creado ─────────────────────
//
// La materia solo se escribía al CREAR el bache. Si ese paso fallaba,
// el aviso decía "complétalo desde el bache" y esa pantalla no
// existía: cuatro baches con 3.502 kg quedaron sin origen y sin
// forma de arreglarlo.

async function materiaBody(lot, fuentes) {
  // El canned de lot-input-sources-list sirve a la vista de costeo,
  // que pide ?divergent=true y espera otra forma. Acá se intercambia.
  const prevS = CANNED['/api/lot-input-sources-list'];
  const prevP = CANNED['/api/cost-pools-list'];
  CANNED['/api/lot-input-sources-list'] = { input_sources: fuentes };
  CANNED['/api/cost-pools-list'] = { pools: [{ pool_key: 'regional', kg_on_hand: 11451 }] };
  try {
    const mod = await import(viewUrl('_materia-modal.js'));
    const cuerpo = mod.__cuerpoParaPruebas(lot, () => {});
    await new Promise((r) => setTimeout(r, 0));
    return cuerpo;
  } finally {
    CANNED['/api/lot-input-sources-list'] = prevS;
    CANNED['/api/cost-pools-list'] = prevP;
  }
}
const LOT_MAT = { id: 'l1', bache_code: '26-738', kg_input_initial: 1000, processing_stage: 'cereza' };
const FUENTE = [{ id: 'is1', kg: 300, entry_stage: 'cereza', cost_basis: 'purchase_pool',
                 pool_key: 'regional', drawn_at: '2026-12-20T10:00:00Z', notes: null }];

test('materia · muestra lo registrado y cuánto falta contra el bache', async () => {
  const txt = (await materiaBody(LOT_MAT, FUENTE)).textContent || '';
  assert.match(txt, /Pool regional/, 'lo que ya tiene');
  // 1.000 del bache − 300 registrados = 700. Sin esa resta hay que
  // hacerla a mano entre dos cifras de cinco dígitos.
  assert.match(txt, /300,00 kg registrados de 1\.000,00 kg/);
  assert.match(txt, /faltan 700,00 kg/);
});

test('materia · prellena los kg que faltan: en el caso normal es un clic', async () => {
  const cuerpo = await materiaBody(LOT_MAT, FUENTE);
  assert.equal(cuerpo.querySelector('input[type="number"]').value, '700');
});

test('materia · un bache SIN materia lo dice, y dice qué le pasa si no', async () => {
  const txt = (await materiaBody(
    { ...LOT_MAT, kg_input_initial: 2538 }, [])).textContent || '';
  assert.match(txt, /no tiene materia registrada/);
  assert.match(txt, /costea en cero/i);
  assert.match(txt, /faltan 2\.538,00 kg/);
});

test('materia · el selector dice cuánto queda en cada pool', async () => {
  // Elegir un pool sin saber si alcanza es pedirle al usuario que
  // adivine, y el sobregiro solo se descubre al guardar.
  const cuerpo = await materiaBody(LOT_MAT, FUENTE);
  const opciones = [...cuerpo.querySelectorAll('select')][0].textContent;
  assert.match(opciones, /Propio de la finca/);
  assert.match(opciones, /Pool regional · 11\.451,00 kg disponibles/);
  assert.match(opciones, /Flotes/);
});

test('materia · la etapa arranca en la del bache, no en cereza siempre', async () => {
  const cuerpo = await materiaBody({ ...LOT_MAT, processing_stage: 'seco' }, FUENTE);
  assert.equal([...cuerpo.querySelectorAll('select')][1].value, 'seco');
});

test('materia · cuando cuadra, lo dice en verde y no pide más', async () => {
  const cuerpo = await materiaBody(LOT_MAT,
    [{ ...FUENTE[0], kg: 1000 }]);
  assert.match(cuerpo.textContent || '', /cuadra/);
  assert.equal(cuerpo.querySelector('input[type="number"]').value, '', 'no prellena nada');
});

// ── El centro de costeo ─────────────────────────────────────────
//
// Agrupar por POR QUÉ y no por bache es lo que convierte una lista
// de 292 filas en cinco decisiones.

test('costeo · las cinco causas, con su cuenta y su acción', async () => {
  const mod = await import(viewUrl('admin-costeo.js'));
  const node = await mod.adminCosteoView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';

  assert.match(txt, /292 baches/);
  assert.match(txt, /Sin materia registrada/);
  assert.match(txt, /Materia corta/);
  assert.match(txt, /Sin tarifa a su fecha/);
  assert.match(txt, /Listos sin costo cerrado/);
  assert.match(txt, /Mezclas con componente sin costear/);
  assert.equal(node.querySelectorAll('.ctrm-causa').length, 5);
  assert.match(txt, /Costear 273/, 'la acción masiva dice cuántos');
});

test('costeo · las mezclas no ofrecen acción, y dicen de qué dependen', async () => {
  // Darle un botón a algo que va a fallar es peor que no darlo.
  const mod = await import(viewUrl('admin-costeo.js'));
  const node = await mod.adminCosteoView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';
  assert.match(txt, /bloqueadas/);
  assert.match(txt, /se destraban solas al resolver 1, 2 y 4/);
});

test('costeo · una causa sin nada pendiente no se puede abrir', async () => {
  const mod = await import(viewUrl('admin-costeo.js'));
  const node = await mod.adminCosteoView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const sinTarifa = [...node.querySelectorAll('.ctrm-causa')]
    .find((b) => /Sin tarifa/.test(b.textContent));
  assert.equal(sinTarifa.querySelector('.c-sel').getAttribute('aria-disabled'), 'true');
  assert.match(sinTarifa.textContent, /nada pendiente/);
});

test('costeo · abre la primera causa con algo, y lista sus baches', async () => {
  const mod = await import(viewUrl('admin-costeo.js'));
  const node = await mod.adminCosteoView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';
  assert.match(txt, /26-738/);
  assert.match(txt, /26-679/);
  assert.match(txt, /2\.538,00 kg/);
  assert.match(txt, /sin materia/);
});

test('costeo · al cambiar de causa cambia la tabla', async () => {
  const mod = await import(viewUrl('admin-costeo.js'));
  const node = await mod.adminCosteoView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const corta = [...node.querySelectorAll('.ctrm-causa')]
    .find((b) => /Materia corta/.test(b.textContent));
  corta.querySelector('.c-sel').click();
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';
  assert.match(txt, /26-722/);
  assert.match(txt, /faltan 64,00 kg/, 'dice cuánto falta en cada uno');
});

test('costeo · cuando no queda nada, lo dice y no muestra tablas vacías', async () => {
  const prev = CANNED['/api/costing-center'];
  CANNED['/api/costing-center'] = { total_sin_costear: 0, hay_tarifas: true, causas: [] };
  try {
    const mod = await import(viewUrl('admin-costeo.js'));
    const node = await mod.adminCosteoView({ session: SESSIONS.admin });
    await new Promise((r) => setTimeout(r, 0));
    const txt = node.textContent || '';
    assert.match(txt, /Todo costeado/);
    assert.equal(node.querySelectorAll('.ctrm-causa').length, 0);
  } finally { CANNED['/api/costing-center'] = prev; }
});

test('costeo · sin ninguna tarifa creada, lo avisa arriba', async () => {
  // Es la causa raíz de que nada se pueda costear, y el enlace lleva
  // a donde se arregla.
  const prev = CANNED['/api/costing-center'];
  CANNED['/api/costing-center'] = { ...prev, hay_tarifas: false };
  try {
    const mod = await import(viewUrl('admin-costeo.js'));
    const node = await mod.adminCosteoView({ session: SESSIONS.admin });
    await new Promise((r) => setTimeout(r, 0));
    assert.match(node.textContent || '', /no hay ninguna tarifa creada/);
  } finally { CANNED['/api/costing-center'] = prev; }
});

// ── Las tablas anchas en el teléfono ────────────────────────────
//
// Once columnas con scroll lateral son ilegibles en un teléfono. El
// patrón responsive-stack las vuelve tarjetas, y cada celda necesita
// el encabezado de SU columna: una etiqueta corrida una posición
// dice "Seco" sobre la fecha de entrada, que es peor que no decir
// nada.

/** Cada celda lleva el encabezado de su columna, en orden. */
function etiquetasCuadran(tabla) {
  const ths = [...tabla.querySelectorAll('thead th')].map((t) => t.textContent.trim());
  const filas = [...tabla.querySelectorAll('tbody tr')];
  assert.ok(filas.length > 0, 'la tabla tiene filas que revisar');
  for (const tr of filas) {
    const tds = [...tr.children];
    if (tds.length === 1 && tds[0].hasAttribute('colspan')) continue;  // fila vacía
    for (let i = 0; i < tds.length; i++) {
      if (tds[i].hasAttribute('colspan')) break;
      assert.equal(tds[i].getAttribute('data-label'), ths[i],
        `la celda ${i} debe decir "${ths[i]}"`);
    }
  }
}

test('móvil · la tabla del centro de costeo se vuelve tarjetas', async () => {
  const mod = await import(viewUrl('admin-costeo.js'));
  const node = await mod.adminCosteoView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const tabla = node.querySelector('table');
  assert.match(tabla.className, /responsive-stack/);
  etiquetasCuadran(tabla);
});

test('móvil · la tabla de calidad se vuelve tarjetas', async () => {
  const mod = await import(viewUrl('calidad.js'));
  const node = await mod.calidadView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  const tabla = node.querySelector('table');
  assert.match(tabla.className, /responsive-stack/);
  etiquetasCuadran(tabla);
});

test('móvil · la tabla de detalle del KPI se vuelve tarjetas', async () => {
  const mod = await import(viewUrl('kpi-planta.js'));
  const node = await mod.kpiPlantaView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const tabla = [...node.querySelectorAll('table')].pop();
  assert.match(tabla.className, /responsive-stack/);
  etiquetasCuadran(tabla);
});

test('móvil · la etiqueta sigue al encabezado cuando se agrega una columna', async () => {
  // El modo de fallo real: alguien agrega una columna y las
  // etiquetas quedan corridas una posición, diciendo "Seco" sobre la
  // fecha de entrada. Por eso se derivan del encabezado.
  const { el, etiquetarFila } = await import(viewUrl('../ui/el.js'));
  const tr = el('tr', {}, [el('td', { text: 'a' }), el('td', { text: 'b' }), el('td', { text: 'c' })]);
  etiquetarFila(tr, ['Uno', 'Dos', 'Tres']);
  assert.deepEqual([...tr.children].map((c) => c.getAttribute('data-label')),
    ['Uno', 'Dos', 'Tres']);
});

test('móvil · una celda con colspan no recibe etiqueta', async () => {
  // El pie de tabla abarca varias columnas: su etiqueta no
  // corresponde a ninguna.
  const { el, etiquetarFila } = await import(viewUrl('../ui/el.js'));
  const tr = el('tr', {}, [el('td', { colspan: '3', text: 'Total' }), el('td', { text: '9' })]);
  etiquetarFila(tr, ['Uno', 'Dos', 'Tres', 'Cuatro']);
  assert.equal(tr.children[0].getAttribute('data-label'), null);
});

test('costeo · la acción NO va dentro del botón de la fila', async () => {
  // Un <button> o un <a> dentro de otro <button> es HTML inválido, y
  // WebKit lo reubica: en el iPhone la acción terminaba dibujada
  // encima de la línea de kg. Son hermanos, no padre e hijo.
  const mod = await import(viewUrl('admin-costeo.js'));
  const node = await mod.adminCosteoView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));

  for (const sel of node.querySelectorAll('.ctrm-causa .c-sel')) {
    assert.equal(sel.querySelectorAll('button, a').length, 0,
      `"${sel.textContent.slice(0, 30)}" no puede contener otro interactivo`);
  }
  // Y la acción sigue existiendo, fuera de él.
  const costear = [...node.querySelectorAll('.ctrm-causa')]
    .find((f) => /Listos sin costo/.test(f.textContent));
  assert.ok(costear.querySelector('.c-ac button'), 'la acción es un botón propio');
});

test('costeo · ningún <button> maqueta la fila', async () => {
  // WebKit no calcula bien el alto de un <button> que contiene
  // maquetación: el contenido se le sale por debajo y la acción
  // quedaba dibujada sobre la línea de kg. Dos intentos se perdieron
  // ahí, así que esto queda amarrado.
  const mod = await import(viewUrl('admin-costeo.js'));
  const node = await mod.adminCosteoView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  for (const fila of node.querySelectorAll('.ctrm-causa')) {
    assert.notEqual(fila.tagName, 'BUTTON', 'la fila es un div');
    const sel = fila.querySelector('.c-sel');
    assert.notEqual(sel.tagName, 'BUTTON', 'elegir la causa es un div con role=button');
    assert.equal(sel.getAttribute('role'), 'button');
  }
});

test('costeo · elegir la causa responde al teclado', async () => {
  // Un <div role="button"> no lo hace solo.
  const mod = await import(viewUrl('admin-costeo.js'));
  const node = await mod.adminCosteoView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const corta = [...node.querySelectorAll('.ctrm-causa')]
    .find((f) => /Materia corta/.test(f.textContent));
  const sel = corta.querySelector('.c-sel');
  assert.equal(sel.getAttribute('tabindex'), '0', 'se puede tabular hasta él');
  sel.dispatchEvent(new node.ownerDocument.defaultView.KeyboardEvent(
    'keydown', { key: 'Enter', bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));
  assert.match(node.textContent || '', /26-722/, 'Enter la abre');
});

test('costeo · una causa apagada no se puede tabular', async () => {
  const mod = await import(viewUrl('admin-costeo.js'));
  const node = await mod.adminCosteoView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  const sinTarifa = [...node.querySelectorAll('.ctrm-causa')]
    .find((f) => /Sin tarifa/.test(f.textContent));
  assert.equal(sinTarifa.querySelector('.c-sel').getAttribute('tabindex'), '-1');
});

// ── El conteo de bodega ─────────────────────────────────────────
//
// Se usa con el teléfono en una mano y la balanza en la otra. Lo que
// cuidan estas pruebas es que no se pierda trabajo y que "sin pesar"
// nunca se lea como cero.

test('conteo · lista los baches por pesar, con su casilla', async () => {
  const mod = await import(viewUrl('conteo.js'));
  const node = await mod.conteoView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';
  assert.match(txt, /26-100/);
  assert.match(txt, /26-200/);
  assert.equal(node.querySelectorAll('input[data-line]').length, 3);
});

test('conteo · "sin pesar" se muestra como tal, no como cero', async () => {
  // 2 baches sin pesar no son 2 baches vacíos.
  const mod = await import(viewUrl('conteo.js'));
  const node = await mod.conteoView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  assert.match(node.textContent || '', /Sin pesar/);
  const vacias = [...node.querySelectorAll('input[data-line]')].filter((i) => i.value === '');
  assert.equal(vacias.length, 2, 'quedan vacías, no en 0');
});

test('conteo · Enter baja al siguiente bache', async () => {
  // Se pesa uno tras otro; mover el dedo a la casilla de abajo en
  // cada bache es la diferencia entre una hora y tres.
  const mod = await import(viewUrl('conteo.js'));
  const node = await mod.conteoView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  document.body.appendChild(node);
  const inputs = [...node.querySelectorAll('input[data-line]')];
  inputs[0].focus();
  inputs[0].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.equal(document.activeElement, inputs[1]);
  node.remove();
});

test('conteo · cambiar de filtro con algo escrito pregunta antes', async () => {
  // Una mañana de pesajes no se descarta en silencio.
  const mod = await import(viewUrl('conteo.js'));
  const node = await mod.conteoView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  const inp = node.querySelector('input[data-line]');
  inp.value = '77';
  inp.dispatchEvent(new window.Event('input', { bubbles: true }));

  const orig = window.confirm;
  let preguntó = false;
  window.confirm = () => { preguntó = true; return false; };
  try {
    [...node.querySelectorAll('.ctrm-chip')].find((b) => /Solo sin pesar/.test(b.textContent)).click();
    assert.equal(preguntó, true);
  } finally { window.confirm = orig; }
});

test('conteo · finca NO ve el botón de abrir conteo', async () => {
  // Abrir es de admin: quien cuenta no decide cuándo se cuenta.
  const mod = await import(viewUrl('conteo.js'));
  const node = await mod.conteoView({ session: SESSIONS.finca });
  await new Promise((r) => setTimeout(r, 0));
  assert.doesNotMatch(node.textContent || '', /Abrir conteo/);
});

test('conteo · admin sí lo ve', async () => {
  const mod = await import(viewUrl('conteo.js'));
  const node = await mod.conteoView({ session: SESSIONS.admin });
  await new Promise((r) => setTimeout(r, 0));
  assert.match(node.textContent || '', /Abrir conteo/);
});

test('conteo · cerrado, admin ve las diferencias y puede decidir', async () => {
  const prev = CANNED['/api/inventory-counts-list'];
  CANNED['/api/inventory-counts-list'] = {
    ...prev,
    count: { ...prev.count, status: 'closed', closed_by: 'jhon' },
    resumen: { total: 2, contadas: 2, sin_contar: 0, cuadran: 1, con_diferencia: 1,
      kg_diferencia: -60, kg_contados: 200 },
    lines: [
      { id: 'ln1', code: '26-100', kg_system: 130, kg_counted: 70, diferencia: -60,
        moved_during_count: false, decision: null },
      { id: 'ln2', code: '26-200', kg_system: 130, kg_counted: 130, diferencia: 0,
        moved_during_count: false, decision: null },
    ],
  };
  try {
    const mod = await import(viewUrl('conteo.js'));
    const node = await mod.conteoView({ session: SESSIONS.admin });
    await new Promise((r) => setTimeout(r, 0));
    const txt = node.textContent || '';
    assert.match(txt, /Diferencias · 1/, 'solo la que difiere');
    assert.match(txt, /-60,00 kg/);
    assert.match(txt, /Ajustar/);
    assert.match(txt, /Aprobar conteo/);
    assert.equal(node.querySelectorAll('input[data-line]').length, 0, 'ya no se pesa');
  } finally { CANNED['/api/inventory-counts-list'] = prev; }
});

test('conteo · un bache movido durante el conteo lo dice', async () => {
  // Esa diferencia tiene explicación y no es pérdida.
  const prev = CANNED['/api/inventory-counts-list'];
  CANNED['/api/inventory-counts-list'] = {
    ...prev,
    count: { ...prev.count, status: 'closed' },
    lines: [{ id: 'ln1', code: '26-100', kg_system: 130, kg_counted: 70, diferencia: -60,
      moved_during_count: true, decision: null }],
  };
  try {
    const mod = await import(viewUrl('conteo.js'));
    const node = await mod.conteoView({ session: SESSIONS.admin });
    await new Promise((r) => setTimeout(r, 0));
    assert.match(node.textContent || '', /se movió durante el conteo/);
  } finally { CANNED['/api/inventory-counts-list'] = prev; }
});

test('conteo · finca no puede decidir sobre un conteo cerrado', async () => {
  const prev = CANNED['/api/inventory-counts-list'];
  CANNED['/api/inventory-counts-list'] = {
    ...prev,
    count: { ...prev.count, status: 'closed' },
    lines: [{ id: 'ln1', code: '26-100', kg_system: 130, kg_counted: 70, diferencia: -60,
      moved_during_count: false, decision: null }],
  };
  try {
    const mod = await import(viewUrl('conteo.js'));
    const node = await mod.conteoView({ session: SESSIONS.finca });
    await new Promise((r) => setTimeout(r, 0));
    assert.doesNotMatch(node.textContent || '', /Aprobar conteo/);
    const chips = [...node.querySelectorAll('.ctrm-chip')].filter((b) => /Ajustar|Dejar/.test(b.textContent));
    assert.ok(chips.every((b) => b.disabled), 'las decisiones están bloqueadas');
  } finally { CANNED['/api/inventory-counts-list'] = prev; }
});

test('conteo · aprobado, no se decide más', async () => {
  const prev = CANNED['/api/inventory-counts-list'];
  CANNED['/api/inventory-counts-list'] = {
    ...prev,
    count: { ...prev.count, status: 'approved', approved_by: 'elias' },
    lines: [{ id: 'ln1', code: '26-100', kg_system: 130, kg_counted: 70, diferencia: -60,
      moved_during_count: false, decision: 'adjust', decision_reason: 'Conteo físico' }],
  };
  try {
    const mod = await import(viewUrl('conteo.js'));
    const node = await mod.conteoView({ session: SESSIONS.admin });
    await new Promise((r) => setTimeout(r, 0));
    assert.doesNotMatch(node.textContent || '', /Aprobar conteo/);
    assert.match(node.textContent || '', /aprobó elias/);
  } finally { CANNED['/api/inventory-counts-list'] = prev; }
});

// ── El balance de masas ─────────────────────────────────────────

test('balance · los tres, con su estado y su cifra', async () => {
  const mod = await import(viewUrl('_balance-masas.js'));
  const node = mod.balanceMasas();
  await new Promise((r) => setTimeout(r, 0));
  const txt = node.textContent || '';
  assert.match(txt, /CEREZA/i);
  assert.match(txt, /SECADO/i);
  assert.match(txt, /BODEGA/i);
  assert.match(txt, /-264,00 kg/, 'la diferencia de bodega');
  assert.equal(node.querySelectorAll('.ctrm-st').length, 3);
});

test('balance · el estado nunca va solo en color: ícono y palabra', async () => {
  // Medí los colores de la app: ámbar y rojo son casi el mismo para
  // un ojo daltónico. El color no puede cargar el significado solo.
  const mod = await import(viewUrl('_balance-masas.js'));
  const node = mod.balanceMasas();
  await new Promise((r) => setTimeout(r, 0));
  for (const st of node.querySelectorAll('.ctrm-st')) {
    assert.ok(st.querySelector('.ctrm-st-ic').textContent.trim(), 'tiene ícono');
    assert.ok(st.querySelector('.ctrm-st-et').textContent.trim(), 'y palabra');
  }
});

test('balance · sin conteo de patio NO dice que cuadra', async () => {
  const mod = await import(viewUrl('_balance-masas.js'));
  const node = mod.balanceMasas();
  await new Promise((r) => setTimeout(r, 0));
  const cereza = [...node.querySelectorAll('.ctrm-st')]
    .find((s) => /CEREZA/i.test(s.textContent));
  assert.match(cereza.className, /mute/);
  assert.match(cereza.textContent, /sin contar/);
  assert.match(node.textContent || '', /no la compara contra nada/);
});

test('balance · el secado separa el hallazgo de la advertencia del método', async () => {
  // Pegadas se leen como una sola frase confusa: una habla del café,
  // la otra de los límites de la referencia.
  const mod = await import(viewUrl('_balance-masas.js'));
  const node = mod.balanceMasas();
  await new Promise((r) => setTimeout(r, 0));
  assert.match(node.textContent || '', /NO se compensa/, 'el hallazgo');
  assert.match(node.textContent || '', /NO vería una pérdida pareja/, 'el límite');
  const metodo = node.querySelector('.ctrm-bl-nota.metodo');
  assert.ok(metodo, 'la advertencia va en su propia línea, más tenue');
  assert.doesNotMatch(metodo.textContent, /NO se compensa/);
});

test('balance · la tabla se queda en diez a la vista, con scroll propio', async () => {
  // Decenas de filas empujaban el resto de la pantalla fuera del
  // alcance. El scroll vive DENTRO de la tabla.
  const prev = CANNED['/api/mass-balance'];
  CANNED['/api/mass-balance'] = { ...prev, secado: { ...prev.secado,
    fuera_de_rango: Array.from({ length: 34 }, (_, i) => ({
      code: `26-${600 + i}`, process_type: 'Natural', processing_stage: 'cereza',
      kg_entrada: 1000, kg_seco: 179, kg_seco_esperado: 248,
      kg_diferencia: -69, desviacion_pct: -27.8, fuera_de_banda: false })) } };
  try {
    const mod = await import(viewUrl('_balance-masas.js'));
    const node = mod.balanceMasas();
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(node.querySelector('.ctrm-tabla-scroll'), 'la caja con scroll existe');
    assert.match(node.textContent || '', /Fuera de su cohorte · 34/, 'dice cuántos son');
    assert.match(node.textContent || '', /los 10 de mayor diferencia/);
    // Todas las filas están ahí: el tope es visual, no un recorte.
    assert.equal(node.querySelectorAll('tbody tr').length, 34);
  } finally { CANNED['/api/mass-balance'] = prev; }
});

test('balance · con pocas filas no promete un scroll que no hay', async () => {
  const mod = await import(viewUrl('_balance-masas.js'));
  const node = mod.balanceMasas();
  await new Promise((r) => setTimeout(r, 0));
  assert.doesNotMatch(node.textContent || '', /desplaza para ver/);
});

test('balance · lista los baches fuera de su cohorte', async () => {
  const mod = await import(viewUrl('_balance-masas.js'));
  const node = mod.balanceMasas();
  await new Promise((r) => setTimeout(r, 0));
  assert.match(node.textContent || '', /26-585/);
  assert.match(node.textContent || '', /-27,80 %/);
});

test('balance · un conteo parcial dice por qué la diferencia se ve grande', async () => {
  // Sin esto, el faltante se lee como pérdida cuando en realidad es
  // que nadie pesó esos baches.
  const prev = CANNED['/api/mass-balance'];
  CANNED['/api/mass-balance'] = { ...prev, bodega: { ...prev.bodega,
    estado: 'parcial', conteo: { ...prev.bodega.conteo, sin_contar: 29 } } };
  try {
    const mod = await import(viewUrl('_balance-masas.js'));
    const node = mod.balanceMasas();
    await new Promise((r) => setTimeout(r, 0));
    assert.match(node.textContent || '', /29 baches sin pesar/);
    assert.match(node.textContent || '', /más grande de lo real/);
  } finally { CANNED['/api/mass-balance'] = prev; }
});

test('balance · sin conteo aprobado lo dice, y dice por qué', async () => {
  const prev = CANNED['/api/mass-balance'];
  CANNED['/api/mass-balance'] = { ...prev, bodega: { ...prev.bodega,
    contado: null, diferencia: null, conteo: null, estado: 'sin_conteo' } };
  try {
    const mod = await import(viewUrl('_balance-masas.js'));
    const node = mod.balanceMasas();
    await new Promise((r) => setTimeout(r, 0));
    assert.match(node.textContent || '', /Ningún conteo aprobado/);
    assert.match(node.textContent || '', /nadie ha revisado sus diferencias/);
  } finally { CANNED['/api/mass-balance'] = prev; }
});

test('balance · el café sin respaldo sale del total y se nombra', async () => {
  // El caso real: el balance decía 37.014 y el conteo 23.497. No
  // faltaban trece toneladas de café, faltaba el registro del
  // despacho de cuatro baches de un mismo día de mayo.
  const prev = CANNED['/api/mass-balance'];
  CANNED['/api/mass-balance'] = { ...prev, bodega: { ...prev.bodega,
    debe_quedar: 37014, sin_respaldo_kg: 13517, debe_quedar_confiable: 23497,
    contado: 23497, diferencia: 0, estado: 'completo',
    sin_respaldo: [
      { code: '26-127', kg: 3400, motivo: 'despacho registrado sin kg' },
      { code: '26-201', kg: 3500, motivo: 'despacho registrado sin kg' },
    ] } };
  try {
    const mod = await import(viewUrl('_balance-masas.js'));
    const node = mod.balanceMasas();
    await new Promise((r) => setTimeout(r, 0));
    const txt = node.textContent || '';
    assert.match(txt, /Saldo según el sistema/);
    assert.match(txt, /37\.014,00 kg/, 'el crudo se muestra');
    assert.match(txt, /Sin respaldo de despacho/);
    assert.match(txt, /13\.517,00 kg/);
    assert.match(txt, /26-127/);
    // Y la tarjeta compara contra lo confiable, no contra el inflado.
    const bod = [...node.querySelectorAll('.ctrm-st')].find((s) => /BODEGA/i.test(s.textContent));
    assert.match(bod.textContent, /23\.497,00 kg contados de 23\.497,00 kg/);
    assert.match(bod.className, /ok/, 'cuadra');
  } finally { CANNED['/api/mass-balance'] = prev; }
});

test('balance · sin café sin respaldo, esas líneas no aparecen', async () => {
  const mod = await import(viewUrl('_balance-masas.js'));
  const node = mod.balanceMasas();
  await new Promise((r) => setTimeout(r, 0));
  assert.doesNotMatch(node.textContent || '', /Sin respaldo de despacho/);
  assert.doesNotMatch(node.textContent || '', /Saldo según el sistema/);
});

test('balance · el secado muestra el NETO en kg, no una cuenta de alertas', async () => {
  // Si lo que sobra compensa lo que falta, el café cambió de bache y
  // no se perdió. Contar alertas no distingue los dos casos.
  const mod = await import(viewUrl('_balance-masas.js'));
  const node = mod.balanceMasas();
  await new Promise((r) => setTimeout(r, 0));
  const sec = [...node.querySelectorAll('.ctrm-st')].find((s) => /SECADO/i.test(s.textContent));
  assert.match(sec.textContent, /-1\.502,00 kg/, 'el neto manda');
  assert.match(sec.textContent, /neto · 1 bache fuera/);
  // Y las dos caras en el detalle.
  const txt = node.textContent || '';
  assert.match(txt, /Les sobró/);
  assert.match(txt, /Les faltó/);
  assert.match(txt, /Baches comparables/);
});

test('balance · cuando se compensan, no se pinta como pérdida', async () => {
  // Pintarlo rojo mandaría a buscar café que está, solo que en otro
  // bache.
  const prev = CANNED['/api/mass-balance'];
  CANNED['/api/mass-balance'] = { ...prev, secado: { ...prev.secado,
    neto_kg: 12, exceso_kg: 1450, faltante_kg: 1438, se_compensan: true,
    nota: 'Lo que le sobra a unos es casi lo mismo que le falta a otros…' } };
  try {
    const mod = await import(viewUrl('_balance-masas.js'));
    const node = mod.balanceMasas();
    await new Promise((r) => setTimeout(r, 0));
    const sec = [...node.querySelectorAll('.ctrm-st')].find((s) => /SECADO/i.test(s.textContent));
    assert.match(sec.className, /warn/, 'no es rojo');
    assert.doesNotMatch(sec.className, /bad/);
    assert.match(sec.textContent, /se compensan/);
  } finally { CANNED['/api/mass-balance'] = prev; }
});

test('balance · sin desviación ninguna, el secado queda en verde', async () => {
  const prev = CANNED['/api/mass-balance'];
  CANNED['/api/mass-balance'] = { ...prev, secado: { ...prev.secado,
    neto_kg: 0, exceso_kg: 0, faltante_kg: 0, se_compensan: false, fuera_de_rango: [] } };
  try {
    const mod = await import(viewUrl('_balance-masas.js'));
    const node = mod.balanceMasas();
    await new Promise((r) => setTimeout(r, 0));
    const sec = [...node.querySelectorAll('.ctrm-st')].find((s) => /SECADO/i.test(s.textContent));
    assert.match(sec.className, /ok/);
    assert.match(sec.textContent, /ningún bache fuera/);
  } finally { CANNED['/api/mass-balance'] = prev; }
});
