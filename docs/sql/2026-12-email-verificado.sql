-- Rodar ANTES de publicar o servidor: o código novo lê estas colunas em toda consulta de usuário.
-- Pode ser executado mais de uma vez. O servidor antigo ignora o que é criado aqui.
BEGIN;

ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at timestamp;

CREATE TABLE IF NOT EXISTS email_verification_codes (
  user_id text PRIMARY KEY NOT NULL,
  email text NOT NULL,
  code_hash text NOT NULL,
  attempts integer DEFAULT 0 NOT NULL,
  expires_at timestamp NOT NULL
);

-- Contas criadas só pelo Google já têm o e-mail comprovado. As que também têm senha
-- ficam de fora: são tratadas no próximo login com Google.
UPDATE users SET email_verified_at = now()
WHERE email_verified_at IS NULL AND google_id IS NOT NULL AND password IS NULL;

COMMIT;
