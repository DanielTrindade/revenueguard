-- Uma linha por tentativa de correção. Sem dados de compradores; `approved_by` é o nome declarado.
CREATE TABLE resolution_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- Sem chave estrangeira: a recusa de um caso inexistente também é registrada.
  case_id bigint NOT NULL,
  order_external_id text,
  idempotency_key text NOT NULL,
  approved_by text NOT NULL,
  operation text NOT NULL,
  status text NOT NULL
    CHECK (status IN ('pending', 'uncertain', 'applied', 'already_settled', 'refused', 'failed')),
  reason text,
  before jsonb,
  after jsonb,
  requested_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

-- Estas duas recusas são registradas sem consumir a chave: a de chave usada em outro caso e a de
-- pedido ocupado, que pode chegar antes de a solicitação em andamento reservar a mesma chave.
CREATE UNIQUE INDEX one_attempt_per_key
  ON resolution_audit (idempotency_key)
  WHERE reason IS NULL OR reason NOT IN ('idempotency_key_reused', 'correction_in_progress');

-- Nunca duas escritas em andamento, nem uma segunda depois de aplicada, no mesmo caso.
CREATE UNIQUE INDEX one_effect_per_case
  ON resolution_audit (case_id)
  WHERE status IN ('pending', 'uncertain', 'applied');
