-- A transação que deu baixa no pedido, para conferir de quem é a baixa em vigor.
ALTER TABLE orders ADD COLUMN transaction_id text NOT NULL DEFAULT '';
-- Para a coleta reler os pedidos e preencher a coluna, o cursor recua 30 dias, ou até a correção
-- aplicada mais antiga. Nunca avança: depois de uma parada longa, pularia alterações. `least` ignora
-- o nulo de quando não há correção aplicada.
UPDATE sync_cursors SET synced_until = least(
  synced_until,
  now() - interval '30 days',
  (SELECT min(requested_at) FROM resolution_audit WHERE status = 'applied')
)
WHERE source = 'woocommerce';
