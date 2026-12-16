import { useState, type FormEvent } from "react";

type Step = "request" | "sent" | "reset" | "invalid" | "success";
type Submit = (body: { email: string } | { secret: string; password: string }) => Promise<Response>;

export function RecoveryForm({ initial, submit, takeSecret, clear }: {
  initial: Step; submit: Submit; takeSecret: () => string; clear: () => void;
}) {
  const [step, setStep] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reset = step === "reset";
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const value = String(new FormData(form).get("value") ?? "");
    form.reset();
    if (reset && value.trim().length < 12) {
      setError("Введите не менее 12 символов без учёта пробелов по краям.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await submit(reset ? { secret: takeSecret(), password: value } : { email: value.trim() });
      if (response.status === (reset ? 204 : 202)) {
        clear();
        setStep(reset ? "success" : "sent");
      } else if (reset && response.status === 400) {
        clear();
        setStep("invalid");
      } else if (response.status === 429) {
        setError("Слишком много попыток. Попробуйте позже.");
      } else if (response.status === 400) {
        setError("Проверьте адрес почты.");
      } else throw new Error();
    } catch {
      setError("Восстановление временно недоступно. Попробуйте позже.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="welcome-returning">
    <h1>{{
      request: "Восстановление пароля", sent: "Проверьте почту", reset: "Новый пароль",
      invalid: "Ссылка недействительна или устарела", success: "Пароль изменён",
    }[step]}</h1>
    {step === "sent" && <p role="status">Если восстановление для этого аккаунта доступно, письмо отправлено.
      Ссылка действует 15 минут. Если письмо не пришло, проверьте спам или повторите запрос через минуту.</p>}
    {step === "success" && <p>Войдите с новым паролем. Предыдущие сеансы завершены.</p>}
    {step === "invalid" && <button className="welcome-secondary" onClick={() => setStep("request")}>Запросить новую ссылку</button>}
    {(step === "request" || reset) && <form className="welcome-form" onSubmit={send}>
      <label className="welcome-field">
        <span>{reset ? "Новый пароль (12–128 символов)" : "Электронная почта"}</span>
        <span className="welcome-input-wrap">
          <input name="value" type={reset ? "password" : "email"} required
            autoComplete={reset ? "new-password" : "email"} minLength={reset ? 12 : undefined}
            maxLength={reset ? 128 : 320} disabled={busy} />
        </span>
      </label>
      {error && <p className="welcome-form-error" role="alert">{error}</p>}
      <button className="welcome-primary" disabled={busy} type="submit">
        {busy ? "Подождите…" : reset ? "Сохранить пароль" : "Получить ссылку"}
      </button>
    </form>}
    <button className="welcome-secondary" type="button" disabled={busy} onClick={() => {
      clear();
      window.location.replace("/");
    }}>Вернуться ко входу</button>
  </div>;
}
