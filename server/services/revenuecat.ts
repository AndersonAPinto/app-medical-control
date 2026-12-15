interface RevenueCatEntitlement {
  expires_date: string | null;
  grace_period_expires_date?: string | null;
  purchase_date?: string | null;
  product_identifier: string;
}

interface RevenueCatSubscription {
  store?: string;
  unsubscribe_detected_at?: string | null;
  billing_issues_detected_at?: string | null;
}

interface RevenueCatSubscriber {
  original_app_user_id?: string;
  entitlements?: Record<string, RevenueCatEntitlement>;
  subscriptions?: Record<string, RevenueCatSubscription>;
}

export interface VerifiedSubscription {
  customerId: string | null;
  active: null | {
    productId: string;
    startedAt: Date | null;
    expiresAt: Date | null;
    willRenew: boolean;
    store: string | null;
  };
}

function isActive(entitlement: RevenueCatEntitlement): boolean {
  if (!entitlement.expires_date) return true;
  const end = entitlement.grace_period_expires_date || entitlement.expires_date;
  return new Date(end).getTime() > Date.now();
}

/**
 * Consulta a assinatura direto no RevenueCat. O que o aplicativo envia não é
 * confiável. Retorna null quando a chave secreta não está configurada.
 */
export async function fetchSubscription(
  appUserId: string,
  entitlementId: string,
): Promise<VerifiedSubscription | null> {
  const apiKey = process.env.REVENUECAT_SECRET_API_KEY;
  if (!apiKey) return null;

  const response = await fetch(
    `https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(appUserId)}`,
    { headers: { Authorization: `Bearer ${apiKey}` } },
  );
  if (!response.ok) {
    throw new Error(`RevenueCat respondeu ${response.status}`);
  }

  const { subscriber } = (await response.json()) as { subscriber: RevenueCatSubscriber };
  const entitlements = subscriber.entitlements ?? {};
  const entitlement = [entitlements[entitlementId], ...Object.values(entitlements)]
    .find((item) => item && isActive(item));
  const customerId = subscriber.original_app_user_id ?? null;

  if (!entitlement) return { customerId, active: null };

  const subscription = subscriber.subscriptions?.[entitlement.product_identifier];
  return {
    customerId,
    active: {
      productId: entitlement.product_identifier,
      startedAt: entitlement.purchase_date ? new Date(entitlement.purchase_date) : null,
      expiresAt: entitlement.expires_date ? new Date(entitlement.expires_date) : null,
      willRenew:
        !subscription?.unsubscribe_detected_at && !subscription?.billing_issues_detected_at,
      store: subscription?.store ?? null,
    },
  };
}
