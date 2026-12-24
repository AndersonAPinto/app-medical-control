export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Envia um código de 6 dígitos. Retorna false quando o e-mail não saiu. */
export async function sendCodeEmail(params: {
  to: string;
  name: string;
  subject: string;
  instruction: string;
  code: string;
}): Promise<boolean> {
  const { to, name, subject, instruction, code } = params;
  const resendKey = process.env.RESEND_API_KEY;

  if (!resendKey) {
    if (process.env.NODE_ENV === "production") {
      console.error("E-mail não enviado: RESEND_API_KEY não configurada");
    } else {
      console.log(`[dev] Código para ${to}: ${code}`);
    }
    return false;
  }

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${resendKey}` },
      body: JSON.stringify({
        from: process.env.RESEND_FROM_EMAIL || "noreply@tomaai.app",
        to,
        subject,
        html: `<p>Olá, <b>${escapeHtml(name)}</b>!</p><p>${instruction}</p><h2 style="letter-spacing:8px;font-size:36px;">${code}</h2><p>Se não foi você, ignore este e-mail e não compartilhe o código.</p>`,
      }),
    });
    if (!response.ok) console.error("Falha ao enviar e-mail pelo Resend:", response.status);
    return response.ok;
  } catch (error) {
    console.error("Falha ao enviar e-mail:", error instanceof Error ? error.message : error);
    return false;
  }
}
