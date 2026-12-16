import { mailAccepted } from "./recovery-protocol";
import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

@Injectable()
export class VerificationMailService {
  constructor(private readonly config: ConfigService) {}

  assertConfigured(): void {
    if (
      this.config.get<string>("DCHAT_MAIL_PROVIDER") !== "resend" ||
      !this.config.get<string>("DCHAT_MAIL_API_KEY")?.trim() ||
      !this.config.get<string>("DCHAT_MAIL_FROM")?.trim()
    ) {
      throw new ServiceUnavailableException({
        code: "EMAIL_NOT_CONFIGURED",
        message: "Email verification is not configured.",
      });
    }
  }

  async sendRecovery(email: string, link: string, hash: string): Promise<boolean> {
    this.assertConfigured();
    try {
      const response = await fetch(this.config.get<string>("DCHAT_MAIL_API_URL", "https://api.resend.com/emails"), {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
        headers: {
          authorization: "Bearer " + this.config.getOrThrow<string>("DCHAT_MAIL_API_KEY").trim(),
          "content-type": "application/json",
          "idempotency-key": "dchat-recovery-" + hash,
        },
        body: JSON.stringify({
          from: this.config.getOrThrow<string>("DCHAT_MAIL_FROM").trim(),
          to: [email],
          subject: "Восстановление пароля DChat",
          text: "Чтобы задать новый пароль, откройте ссылку в течение 15 минут:\n" + link +
            "\n\nНикому не пересылайте ссылку. Если вы не запрашивали смену пароля, проигнорируйте письмо.",
        }),
      });
      return await mailAccepted(response);
    } catch {
      return false;
    }
  }

  async sendCode(
    email: string,
    code: string,
    challengeHash: string,
  ): Promise<void> {
    this.assertConfigured();
    const url = this.config.get<string>(
      "DCHAT_MAIL_API_URL",
      "https://api.resend.com/emails",
    );
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.getOrThrow<string>("DCHAT_MAIL_API_KEY").trim()}`,
          "content-type": "application/json",
          "idempotency-key": `dchat-verify-${challengeHash}`,
        },
        body: JSON.stringify({
          from: this.config.getOrThrow<string>("DCHAT_MAIL_FROM").trim(),
          to: [email],
          subject: "Код подтверждения DChat",
          text: `Ваш код DChat: ${code}\n\nВведите его только в окне DChat, где вы создавали аккаунт. Код действует 15 минут. Никому не передавайте его. Если вы не создавали аккаунт, проигнорируйте письмо.`,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error("Mail transport rejected the request");
    } catch {
      throw new ServiceUnavailableException({
        code: "EMAIL_DELIVERY_FAILED",
        message: "Verification email could not be delivered.",
      });
    }
  }
}
