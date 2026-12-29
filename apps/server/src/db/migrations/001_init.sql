-- Ledger lógico: só recebe inserções. Guarda apenas campos normalizados, sem dados pessoais.
CREATE TABLE source_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source text NOT NULL,
  external_id text NOT NULL,
  source_updated_at timestamptz NOT NULL,
  payload_hash text NOT NULL,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, external_id, payload_hash)
);

-- Estado atual de cada pedido e pagamento, derivado do ledger.
CREATE TABLE orders (
  external_id text PRIMARY KEY,
  status text NOT NULL,
  currency text NOT NULL,
  total_cents bigint NOT NULL,
  source_updated_at timestamptz NOT NULL
);

CREATE TABLE payments (
  external_id text PRIMARY KEY,
  status text NOT NULL,
  order_external_id text,
  currency text NOT NULL,
  amount_cents bigint NOT NULL,
  refunded_cents bigint NOT NULL,
  method text NOT NULL,
  approved_at timestamptz,
  source_updated_at timestamptz NOT NULL
);

CREATE TABLE sync_cursors (
  source text PRIMARY KEY,
  synced_until timestamptz NOT NULL
);

CREATE TABLE reconciliation_cases (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rule text NOT NULL,
  payment_external_id text NOT NULL REFERENCES payments,
  order_external_id text NOT NULL REFERENCES orders,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'investigating', 'resolved', 'false_positive')),
  priority text NOT NULL CHECK (priority IN ('critical', 'high')),
  exposed_cents bigint NOT NULL CHECK (exposed_cents > 0),
  currency text NOT NULL,
  evidence jsonb NOT NULL,
  occurred_at timestamptz NOT NULL,
  detected_at timestamptz NOT NULL,
  resolved_at timestamptz,
  resolution text
);

CREATE UNIQUE INDEX one_active_case_per_payment
  ON reconciliation_cases (rule, payment_external_id)
  WHERE status IN ('open', 'investigating');

CREATE TABLE reconciliation_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  finished_at timestamptz NOT NULL,
  opened integer NOT NULL,
  resolved integer NOT NULL,
  waiting integer NOT NULL,
  inconclusive jsonb NOT NULL
);
