CREATE OR REPLACE FUNCTION hosts_unique_brand_domain() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status NOT IN ('verified', 'failing') THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hosts_unique:' || NEW.host, 0));
  IF EXISTS (
    SELECT 1 FROM product_hosts
     WHERE host = NEW.host AND (verified_at IS NOT NULL OR alias_until IS NOT NULL)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'unique_violation', CONSTRAINT = 'hosts_unique',
      MESSAGE = format('host %s is already a product host', NEW.host);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION hosts_unique_product_host() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.verified_at IS NULL AND NEW.alias_until IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hosts_unique:' || NEW.host, 0));
  IF EXISTS (SELECT 1 FROM brand_domains WHERE host = NEW.host AND status IN ('verified', 'failing')) THEN
    RAISE EXCEPTION USING ERRCODE = 'unique_violation', CONSTRAINT = 'hosts_unique',
      MESSAGE = format('host %s is already a store or portal domain', NEW.host);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS hosts_unique ON brand_domains;
--> statement-breakpoint
CREATE TRIGGER hosts_unique BEFORE INSERT OR UPDATE OF host, status ON brand_domains
  FOR EACH ROW EXECUTE FUNCTION hosts_unique_brand_domain();
