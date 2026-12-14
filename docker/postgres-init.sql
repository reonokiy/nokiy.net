DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nokiy_net_app') THEN
    CREATE ROLE nokiy_net_app LOGIN PASSWORD 'local-dev-app-password';
  END IF;
END
$$;

GRANT CONNECT ON DATABASE nokiy_net TO nokiy_net_app;
