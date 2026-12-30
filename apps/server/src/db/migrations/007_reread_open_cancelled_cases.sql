-- Um caso aberto de pedido cancelado, coletado antes da coluna `transaction_id` e fora do recuo da
-- 005, não seria encerrado pela regra. O cursor de pedidos recua até o mais antigo deles, uma vez.
-- Sem caso nessa situação, `least` ignora o nulo e o cursor não muda.
UPDATE sync_cursors SET synced_until = least(synced_until, (
  SELECT min(o.source_updated_at)
  FROM reconciliation_cases c
  JOIN orders o ON o.external_id = c.order_external_id
  WHERE c.status IN ('open', 'investigating') AND o.status = 'cancelled' AND o.transaction_id = ''
))
WHERE source = 'woocommerce';
