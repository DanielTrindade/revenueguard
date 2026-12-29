-- Gravado junto com o envio: antes deste instante, uma releitura sem baixa não prova que a escrita
-- falhou, porque ela ainda pode chegar.
ALTER TABLE resolution_audit ADD COLUMN settle_after timestamptz;
