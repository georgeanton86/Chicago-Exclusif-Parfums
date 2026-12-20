CREATE TABLE IF NOT EXISTS members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stripe_customer_id text NOT NULL,
  stripe_subscription_id text NOT NULL UNIQUE,
  checkout_session_id text UNIQUE,
  plan text NOT NULL,
  email text NOT NULL,
  name text NOT NULL,
  shipping jsonb NOT NULL,
  status text NOT NULL DEFAULT 'active',
  access_token text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  canceled_at timestamptz
);
CREATE TABLE IF NOT EXISTS member_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES members(id),
  invoice_id text NOT NULL UNIQUE,
  period text NOT NULL,
  paid_at timestamptz NOT NULL DEFAULT now(),
  choose_by timestamptz NOT NULL,
  choice jsonb,
  chosen_at timestamptz,
  amount_cents integer NOT NULL
);
