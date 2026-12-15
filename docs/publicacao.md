# Publicação sem custo: o que falta fazer fora do código

Siga na ordem. `<API>` é o endereço da API no Railway.

## 1. API no Railway (plano Free)

1. Faça o merge das correções na `main` **antes** de religar o serviço.
2. Abra o projeto antigo em railway.com. Se o teste gratuito acabou, escolha o plano **Free** e faça um redeploy.
3. Em **Variables**, preencha:

   | Variável | Valor |
   | --- | --- |
   | `NODE_ENV` | `production` |
   | `DOSE_MONITOR_MODE` | `cron` |
   | `DATABASE_URL` | a connection string do Neon |
   | `SESSION_SECRET` e `CRON_SECRET` | dois segredos diferentes, gerados com `openssl rand -hex 32` |
   | `GOOGLE_CLIENT_ID` | o client **Web** |
   | `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | recuperação de senha |
   | `REVENUECAT_SECRET_API_KEY`, `REVENUECAT_WEBHOOK_SECRET` | só se for vender o Premium |

4. Confira `<API>/api/health`, `<API>/privacy` e `<API>/delete-account`.

A configuração do serviço fica no painel, em **Settings** (o Railway deixa de ler `railway.json`
em 2027):

| Campo | Valor |
| --- | --- |
| Custom Build Command | `npm run server:build` |
| Custom Start Command | `env NODE_ENV=production node server_dist/index.js` |
| Healthcheck Path | `/api/health` |
| Healthcheck Timeout | `120` |
| Serverless | ligado |

Sem o comando de início, o Railway rodaria `npm start`, que abre o Expo e não a API.

O plano Free dá US$ 5 de uso por mês, 1 projeto, até 3 serviços de 0,5 GB. A API usa cerca de
100 MB, algo perto de US$ 1 por mês. Quando o crédito acaba, o serviço para até o mês seguinte.

## 2. Agendador (cron-job.org, grátis)

O plano Free do Railway não tem cron. Crie dois jobs:

| Job | Chamada | Intervalo | Para quê |
| --- | --- | --- | --- |
| Manter acordado | `GET <API>/api/health` | 5 min | O serviço dorme após 5 a 10 min parado, e a primeira chamada depois disso pode falhar com 502. Não usa o banco. |
| Verificar doses | `POST <API>/api/cron/dose-check` com o header `Authorization: Bearer <CRON_SECRET>` | 15 min | Gera os avisos de dose. |

Os 15 minutos são para o Neon conseguir dormir entre as verificações.
Os lembretes agendados no próprio celular não dependem disso.

## 3. Endereço no app

Se o projeto mantiver `app-medical-control-production.up.railway.app`, não há nada a mudar e as
versões já instaladas voltam a funcionar (menos a redefinição de senha, que mudou). Se o endereço
for outro, atualize `EXPO_PUBLIC_API_URL` nos perfis `preview` e `production` do `eas.json`.

## Banco de dados e índices

O banco continua no Neon. Esta versão acrescenta índices; aplique uma vez:

```bash
DATABASE_URL="sua-connection-string" npm run db:push
```

## Quando crescer

| Sinal | O que fazer | Custo aproximado |
| --- | --- | --- |
| Neon perto de 100 CU-horas no mês (olhe o painel) | Plano Launch, cobrado por uso | US$ 0,106 por CU-hora; até uns US$ 20/mês ligado o tempo todo |
| Crédito do Railway acabando ou memória perto de 0,5 GB | Plano Hobby | US$ 5/mês, sempre ligado e com cron próprio |

O primeiro limite a aparecer tende a ser o do Neon: 100 CU-horas equivalem a cerca de 13 horas
por dia de banco acordado. Sem crédito, o banco fica suspenso até o mês seguinte.

## 4. Login com Google

1. Play Console > Integridade do app > Assinatura de apps: copie o **SHA-1 da chave de assinatura**.
2. Google Cloud Console > Credenciais: crie um client **Android** com o pacote `com.medcontrol.app` e esse SHA-1.
3. Para testar o APK `preview`, tenha também um client Android com o SHA-1 do EAS (`eas credentials`).
4. Tela de consentimento OAuth: status **Em produção**.

Se ainda falhar, o app agora mostra o código do erro. O código 10 indica SHA-1 ou pacote errado.

## 5. Notificações no Android (FCM)

Sem isto os familiares não recebem avisos.

1. No console.firebase.google.com, use o mesmo projeto do Google Cloud e adicione o app Android `com.medcontrol.app`.
2. Salve `google-services.json` na raiz e adicione em `app.json`, dentro de `android`:
   `"googleServicesFile": "./google-services.json"`
3. Envie a chave de conta de serviço (FCM V1) com `eas credentials`. Essa chave é secreta e não vai para o git.

## 6. Assinaturas (se for vender o Premium agora)

- Crie os produtos no Play Console e o entitlement `premium` no RevenueCat.
- Coloque `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY` nos perfis do `eas.json`.
- No servidor, preencha `REVENUECAT_SECRET_API_KEY` e `REVENUECAT_WEBHOOK_SECRET`.
- Aponte o webhook do RevenueCat para `<API>/api/revenuecat/webhook`.

## 7. Play Console

- Política de privacidade: `<API>/privacy`.
- URL de exclusão de conta: `<API>/delete-account`.
- Confirme que a caixa `contato@apptomaai.com.br` existe e é lida.
- Segurança dos dados: nome, e-mail, foto, dados de saúde, identificador do aparelho e compras.
- Declarações: app de saúde e, se o Console pedir, alarme exato (lembrete de medicamento).

## 8. Gerar e testar

```bash
eas build --platform android --profile production
```

Envie para o teste interno ou fechado e valide **pelo app baixado da Play Store**:
login com Google, cadastro, dose, aviso no celular do familiar, foto de perfil e exclusão de conta.
