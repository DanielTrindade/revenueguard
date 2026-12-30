-- Estado mais recente do que cada plataforma declara por campanha e dia. source_events guarda cada
-- valor distinto já visto, não a sequência de revisões: a volta a um valor anterior e o sumiço de
-- uma linha não são registrados. Cada linha tem uma moeda e uma janela: agregue por ambas.
CREATE TABLE campaign_snapshots (
  platform text NOT NULL CHECK (platform IN ('meta', 'google')),
  account_id text NOT NULL,
  campaign_id text NOT NULL,
  campaign_name text NOT NULL,
  -- Dia no fuso da conta de anúncios, que não é necessariamente o da loja.
  day date NOT NULL,
  timezone text NOT NULL,
  attribution_window text NOT NULL,
  currency text NOT NULL,
  spend_cents bigint NOT NULL CHECK (spend_cents >= 0),
  conversions numeric NOT NULL CHECK (conversions >= 0),
  conversion_value_cents bigint NOT NULL CHECK (conversion_value_cents >= 0),
  simulated boolean NOT NULL,
  collected_at timestamptz NOT NULL,
  PRIMARY KEY (platform, account_id, campaign_id, day)
);
