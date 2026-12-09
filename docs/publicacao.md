# Publicação sem custo: o que falta fazer fora do código

Siga na ordem. `<API>` é o endereço que o Render vai gerar.

## 1. API no Render (grátis)

1. Em render.com, crie um **Blueprint** apontando para este repositório (usa o `render.yaml`).
2. Preencha as variáveis pedidas. `DATABASE_URL` é a do Neon e `GOOGLE_CLIENT_ID` é o client **Web**.
3. Confira `<API>/api/health`, `<API>/privacy` e `<API>/delete-account`.

O banco não precisa de mudança de esquema para esta versão.

## 2. Agendador (cron-job.org, grátis)

Crie dois jobs:

| Job | Chamada | Intervalo | Para quê |
| --- | --- | --- | --- |
| Manter acordado | `GET <API>/api/health` | 10 min | O Render dorme após 15 min parado. Não usa o banco. |
| Verificar doses | `POST <API>/api/cron/dose-check` com o header `Authorization: Bearer <CRON_SECRET>` | 15 min | Gera os avisos de dose. |

Os 15 minutos são para o Neon conseguir dormir entre as verificações e caber no plano grátis.
Os lembretes agendados no próprio celular não dependem disso.

O Render dá 750 horas grátis por mês, o que cobre **um** serviço ligado o tempo todo.

## 3. Endereço novo no app

Em `eas.json`, troque `EXPO_PUBLIC_API_URL` nos perfis `preview` e `production` por `<API>`.
Versões antigas já instaladas continuam apontando para o Railway e precisam ser atualizadas.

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
