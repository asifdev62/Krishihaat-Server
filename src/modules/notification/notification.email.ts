import type { NotificationType } from "./notification.model.js";

export interface NotificationEmailInput {
  to: string;
  title: string;
  message: string;
  type: NotificationType;
}

const DEFAULT_FROM_ADDRESS = "KrishiHaat <onboarding@resend.dev>";
const EMAIL_TIMEOUT_MS = 5000;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function buildNotificationEmailHtml(
  input: Pick<NotificationEmailInput, "title" | "message">
): string {
  const title = escapeHtml(input.title);
  const message = escapeHtml(input.message);

  return [
    '<div style="font-family:Arial,Helvetica,sans-serif;background:#f6f4ee;padding:32px;">',
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;padding:28px;border:1px solid #e4e0d4;">',
    '<p style="margin:0 0 8px;font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:#6b7a5a;">KrishiHaat</p>',
    `<h1 style="margin:0 0 12px;font-size:22px;color:#143524;">${title}</h1>`,
    `<p style="margin:0;font-size:15px;line-height:1.6;color:#3c4a3f;">${message}</p>`,
    '<p style="margin:24px 0 0;font-size:12px;color:#8a9384;">You are receiving this email because of activity on your KrishiHaat account.</p>',
    "</div>",
    "</div>",
  ].join("");
}

/**
 * Best-effort transactional email delivery through Resend's HTTP API.
 * Email is optional: without RESEND_API_KEY the function resolves quietly and
 * in-app notifications remain the source of truth. Delivery failures never
 * propagate to the business operation that triggered the notification.
 */
export async function sendNotificationEmail(
  input: NotificationEmailInput
): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return false;
  }

  const from = process.env.NOTIFICATION_FROM_EMAIL?.trim() || DEFAULT_FROM_ADDRESS;

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [input.to],
        subject: `KrishiHaat: ${input.title}`,
        html: buildNotificationEmailHtml(input),
        text: `${input.title}\n\n${input.message}`,
      }),
      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
    });

    return response.ok;
  } catch {
    return false;
  }
}
