"use client";

import Image from "next/image";
import {
  BriefcaseBusiness,
  Check,
  Mail,
  MessageCircleMore,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import styles from "./ContactProfileDialog.module.css";

export type ContactProfileUser = {
  id: string;
  displayName: string;
  email?: string;
  avatarUrl?: string | null;
  jobTitle?: string | null;
  bio?: string | null;
  presenceState?: "available" | "focus" | "away" | "dnd";
  statusEmoji?: string | null;
  statusText?: string | null;
  statusExpiresAt?: string | null;
};

type ContactProfileDialogProps = {
  user: ContactProfileUser;
  isContact: boolean;
  busy?: boolean;
  actionError?: string;
  onClose: () => void;
  onToggleContact: () => void;
  onMessage: () => void;
};

const presenceCopy: Record<
  NonNullable<ContactProfileUser["presenceState"]>,
  { label: string; className: string }
> = {
  available: { label: "На связи", className: styles.available },
  focus: { label: "В фокусе", className: styles.focus },
  away: { label: "Отошёл", className: styles.away },
  dnd: { label: "Не беспокоить", className: styles.dnd },
};

function initialsFor(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toLocaleUpperCase("ru") ?? "")
    .join("") || "?";
}

export function ContactProfileDialog({
  user,
  isContact,
  busy = false,
  actionError = "",
  onClose,
  onToggleContact,
  onMessage,
}: ContactProfileDialogProps) {
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [openedAt] = useState(() => Date.now());
  const presence = presenceCopy[user.presenceState ?? "away"];
  const statusIsCurrent = useMemo(() => {
    if (!user.statusText) return false;
    if (!user.statusExpiresAt) return true;
    const expiresAt = Date.parse(user.statusExpiresAt);
    return Number.isNaN(expiresAt) || expiresAt > openedAt;
  }, [openedAt, user.statusExpiresAt, user.statusText]);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const focusTimer = window.setTimeout(() => closeButtonRef.current?.focus(), 0);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable.at(-1)!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [onClose]);

  return (
    <div className={styles.layer}>
      <button
        type="button"
        className={styles.scrim}
        aria-label="Закрыть профиль"
        onClick={onClose}
      />
      <section
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="contact-profile-title"
        aria-describedby={user.bio ? "contact-profile-bio" : undefined}
        aria-busy={busy}
        tabIndex={-1}
      >
        <header className={styles.header}>
          <span>Профиль</span>
          <button
            ref={closeButtonRef}
            type="button"
            className={styles.close}
            aria-label="Закрыть профиль"
            onClick={onClose}
          >
            <X size={19} aria-hidden="true" />
          </button>
        </header>

        <div className={styles.hero}>
          <div className={styles.avatar} aria-hidden="true">
            {user.avatarUrl ? (
              <Image
                src={user.avatarUrl}
                alt=""
                fill
                sizes="96px"
                unoptimized
              />
            ) : (
              <span>{initialsFor(user.displayName)}</span>
            )}
            <i className={`${styles.presenceDot} ${presence.className}`} />
          </div>
          <div className={styles.identity}>
            <h2 id="contact-profile-title">{user.displayName}</h2>
            <span className={styles.presence}>
              <i className={presence.className} aria-hidden="true" />
              {presence.label}
            </span>
          </div>
          {isContact && (
            <span className={styles.savedBadge}>
              <Check size={14} aria-hidden="true" />
              В контактах
            </span>
          )}
        </div>

        {(statusIsCurrent || user.jobTitle || user.email) && (
          <div className={styles.details}>
            {statusIsCurrent && (
              <div className={styles.status}>
                <span aria-hidden="true">{user.statusEmoji || "💬"}</span>
                <p>{user.statusText}</p>
              </div>
            )}
            {user.jobTitle && (
              <div className={styles.detailRow}>
                <BriefcaseBusiness size={17} aria-hidden="true" />
                <span>{user.jobTitle}</span>
              </div>
            )}
            {user.email && (
              <a className={styles.detailRow} href={`mailto:${user.email}`}>
                <Mail size={17} aria-hidden="true" />
                <span>{user.email}</span>
              </a>
            )}
          </div>
        )}

        {user.bio && (
          <section className={styles.about} aria-labelledby="contact-profile-about">
            <h3 id="contact-profile-about">О себе</h3>
            <p id="contact-profile-bio">{user.bio}</p>
          </section>
        )}

        {actionError && (
          <p className={styles.error} role="alert">
            {actionError}
          </p>
        )}

        <footer className={styles.actions}>
          <button
            type="button"
            className={styles.secondaryAction}
            disabled={busy}
            onClick={onToggleContact}
          >
            {isContact ? (
              <UserMinus size={18} aria-hidden="true" />
            ) : (
              <UserPlus size={18} aria-hidden="true" />
            )}
            {busy
              ? "Сохраняем…"
              : isContact
                ? "Удалить из контактов"
                : "Добавить в контакты"}
          </button>
          <button
            type="button"
            className={styles.primaryAction}
            disabled={busy}
            onClick={onMessage}
          >
            <MessageCircleMore size={18} aria-hidden="true" />
            Написать
          </button>
        </footer>
      </section>
    </div>
  );
}
