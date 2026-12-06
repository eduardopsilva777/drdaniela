-- Auditoria somente inserção: o trigger por linha (UPDATE/DELETE) não pega
-- TRUNCATE, nem o TRUNCATE em cascata de outra tabela (ex.: users). Este
-- trigger por comando bloqueia os dois.
--
-- Válvula só para bancos descartáveis de teste: a sessão precisa ligar
-- `clinni.allow_audit_truncate` de propósito (SET LOCAL). A aplicação nunca faz isso.

CREATE OR REPLACE FUNCTION "audit_logs_block_truncate"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('clinni.allow_audit_truncate', true) = 'on' THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only (TRUNCATE blocked)'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "audit_logs_block_truncate"
  BEFORE TRUNCATE ON "audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit_logs_block_truncate"();
