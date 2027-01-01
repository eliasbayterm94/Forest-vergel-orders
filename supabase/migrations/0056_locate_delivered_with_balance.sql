-- ============================================================
-- Forest Production Bridge — 0056_locate_delivered_with_balance
--
-- La 0055 ubico los baches en Listo. Pero quedaron 257 en estado
-- Entregado con 18.217 kg de SALDO: despachos parciales, donde el
-- bache se marco entregado y parte del cafe se quedo.
--
-- Ese cafe esta fisicamente en algun lado y no tenia ubicacion, que
-- es el mismo hueco que la 0055 vino a cerrar. Se ubican en Punto
-- Final, que es donde queda el remanente de un despacho parcial; si
-- alguno esta en otra parte se corrige desde el bache.
--
-- Solo toca los que TIENEN saldo: un bache entregado y vacio no
-- esta en ninguna bodega, y ponerle ubicacion seria afirmar algo
-- falso.
--
-- Aditiva e idempotente.
-- ============================================================

UPDATE production_lots l
SET warehouse_location = 'Punto Final'
WHERE l.warehouse_location IS NULL
  AND l.status = 'Delivered'
  AND COALESCE(l.lot_kind, 'main') = 'main'
  AND (
        COALESCE(l.kg_dried_output, 0)
        - COALESCE((SELECT sum(bc.kg_dried_used) FROM lot_blend_components bc
                     WHERE bc.source_lot_id = l.id), 0)
        - COALESCE((SELECT sum(COALESCE(sl.kg_dried_shipped, 0)
                             + COALESCE(sl.kg_dried_merma, 0))
                      FROM shipment_lots sl
                     WHERE sl.production_lot_id = l.id), 0)
      ) > 0.01;
