-- Reembolsos registrados no pedido. Nulo é "não coletado", diferente de zero.
ALTER TABLE orders ADD COLUMN refunded_cents bigint;
-- A coleta relê uma vez os pedidos já conhecidos para preencher a coluna: o cursor recua até o mais
-- antigo deles. Sem pedidos, `least` ignora o nulo e o cursor não muda.
UPDATE sync_cursors SET synced_until = least(synced_until, (SELECT min(source_updated_at) FROM orders))
WHERE source = 'woocommerce';
