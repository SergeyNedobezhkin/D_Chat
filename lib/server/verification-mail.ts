import { ApiError } from "./http";

export function isVerificationMailConfigured(): boolean {
  return process.env.DCHAT_MAIL_PROVIDER === "resend" &&
    Boolean(process.env.DCHAT_MAIL_API_KEY?.trim()) &&
    Boolean(process.env.DCHAT_MAIL_FROM?.trim());
}

export function requireVerificationMail(): void {
  if (!isVerificationMailConfigured()) {
    throw new ApiError(503, "EMAIL_NOT_CONFIGURED", "Регистрация временно недоступна: отправка писем ещё не подключена. Вход в существующий аккаунт работает.");
  }
}

export async function sendVerificationCode(email: string, code: string, deliveryId: string): Promise<void> {
  requireVerificationMail();
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${process.env.DCHAT_MAIL_API_KEY!.trim()}`,
        "content-type": "application/json",
        "idempotency-key": `dchat-verify-${deliveryId}`,
      },
      body: JSON.stringify({
        from: process.env.DCHAT_MAIL_FROM!.trim(),
        to: [email],
        subject: "Код подтверждения DChat",
        text: `Ваш код DChat: ${code}\n\nВведите его только в окне DChat, где вы создавали аккаунт. Код действует 15 минут. Никому не передавайте его. Если вы не создавали аккаунт, проигнорируйте письмо.`,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("Mail transport rejected the request");
  } catch {
    // Provider bodies may contain addresses or implementation details; never expose them.
    throw new ApiError(503, "EMAIL_DELIVERY_FAILED", "Не удалось отправить письмо. Попробуйте запросить код ещё раз через минуту.");
  }
}
