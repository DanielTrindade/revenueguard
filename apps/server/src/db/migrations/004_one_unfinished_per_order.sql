-- Dois casos podem apontar o mesmo pedido. Enquanto uma escrita nele não for confirmada, nenhum
-- dos dois pode enviar outra.
CREATE UNIQUE INDEX one_unfinished_per_order
  ON resolution_audit (order_external_id)
  WHERE status IN ('pending', 'uncertain');
