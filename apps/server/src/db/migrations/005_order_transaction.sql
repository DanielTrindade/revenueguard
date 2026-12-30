-- A transação que deu baixa no pedido, para conferir de quem é a baixa em vigor.
ALTER TABLE orders ADD COLUMN transaction_id text NOT NULL DEFAULT '';
-- A próxima coleta relê os pedidos da janela inicial e preenche a coluna.
DELETE FROM sync_cursors WHERE source = 'woocommerce';
