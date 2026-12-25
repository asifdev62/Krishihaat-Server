const SENSITIVE_ENV_NAME_PATTERN =
  /(SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|MONGODB_URL|DATABASE_URL|STORE_ID)/i;

export function redactSensitiveValues(text: string): string {
  let redacted = text;

  for (const [name, value] of Object.entries(process.env)) {
    if (
      !value ||
      value.length < 4 ||
      !SENSITIVE_ENV_NAME_PATTERN.test(name)
    ) {
      continue;
    }

    redacted = redacted.split(value).join("[REDACTED]");

    if (name === "MONGODB_URL") {
      try {
        const url = new URL(value);
        for (const credential of [url.username, url.password]) {
          if (credential.length >= 3) {
            redacted = redacted.split(credential).join("[REDACTED]");
          }
        }
      } catch {
        // The full value was already redacted above.
      }
    }
  }

  return redacted;
}
