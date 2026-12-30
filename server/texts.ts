/** Everything a person reads on the sign-in page and in the app's refusal. */
const en = {
  appExpired: "Your sign-in has expired. Sign in again, then choose Retry.",
  appExpiredNoAddress: "Your sign-in has expired. Ask the owner of this host.",
  appSignIn: "Sign in",
  title: "Sign in to Paseo",
  startText: "Sign in with your account to add this device or app to the host.",
  startButton: "Sign in",
  addTitle: "Add a device",
  signedInAs: "You are signed in as",
  addText: "Create a link for one device or app. It can be used once and expires in five minutes.",
  addButton: "Create link",
  renewTitle: "Renew a sign-in",
  renewText: "Renew the sign-in of this device only if it is yours and you asked for it:",
  renewButton: "Renew sign-in",
  lastUsed: "last used",
  linkTitle: "Your one-time link",
  linkSteps: "In Paseo choose “Paste invite link” on the welcome screen, or add a host and paste:",
  linkQr: "In the Paseo phone app you can scan this code instead.",
  linkOnce: "The link is shown only now. A new sign-in replaces an unused link.",
  renewedTitle: "Signed in again",
  renewedText: "Go back to Paseo and choose Retry.",
  noAccessTitle: "No access",
  noAccessText: "Your account is in no group that may use this host.",
  removedTitle: "No access",
  removedText: "The owner of this host has removed your account.",
  otherTitle: "Not renewed",
  otherText: "The device belongs to a different account than the one you signed in with.",
  goneTitle: "Not renewed",
  goneText: "This device is no longer enrolled. Sign in to add it again.",
  expiredTitle: "This address has expired",
  expiredText: "Go back to Paseo, choose Retry and then Sign in.",
  againTitle: "Please start again",
  againText: "This sign-in is too old, already used, or was started in another browser.",
  startAgain: "Start again",
  refusedTitle: "Sign-in cancelled",
  refusedText: "The identity provider did not sign you in.",
  staleTitle: "Sign-in failed",
  staleText: "The identity provider did not ask you to authenticate again.",
  invalidTitle: "Sign-in failed",
  invalidText: "The answer of the identity provider could not be accepted. Ask the owner of this host.",
  unreachableTitle: "The identity provider does not answer",
  unreachableText: "Try again in a moment.",
  notReadyTitle: "Sign-in is not available yet",
  notReadyText: "This host is not ready for sign-ins. Try again later, or ask the person who runs it.",
  limitTitle: "Too many requests",
  limitText: "Wait a minute and try again.",
  errorTitle: "Something went wrong",
  errorText: "Try again. If it keeps failing, ask the owner of this host.",
  notFoundTitle: "Page not found",
  notFoundText: "There is nothing at this address.",
};

export type Texts = typeof en;

const de: Texts = {
  appExpired: "Deine Anmeldung ist abgelaufen. Melde dich neu an und wähle dann „Retry“.",
  appExpiredNoAddress: "Deine Anmeldung ist abgelaufen. Wende dich an den Owner dieses Hosts.",
  appSignIn: "Anmelden",
  title: "Bei Paseo anmelden",
  startText: "Melde dich mit deinem Konto an, um dieses Gerät oder diese App dem Host hinzuzufügen.",
  startButton: "Anmelden",
  addTitle: "Gerät hinzufügen",
  signedInAs: "Du bist angemeldet als",
  addText: "Erzeuge einen Link für ein Gerät oder eine App. Er gilt einmal und läuft nach fünf Minuten ab.",
  addButton: "Link erzeugen",
  renewTitle: "Anmeldung erneuern",
  renewText: "Erneuere die Anmeldung dieses Geräts nur, wenn es deines ist und du darum gebeten hast:",
  renewButton: "Anmeldung erneuern",
  lastUsed: "zuletzt benutzt",
  linkTitle: "Dein Einmal-Link",
  linkSteps: "Wähle in Paseo „Paste invite link“ auf dem Startbildschirm, oder füge einen Host hinzu, und füge ein:",
  linkQr: "In der Paseo-App auf dem Telefon kannst du stattdessen diesen Code scannen.",
  linkOnce: "Der Link wird nur jetzt angezeigt. Eine neue Anmeldung ersetzt einen unbenutzten Link.",
  renewedTitle: "Wieder angemeldet",
  renewedText: "Gehe zurück zu Paseo und wähle „Retry“.",
  noAccessTitle: "Kein Zugang",
  noAccessText: "Dein Konto ist in keiner Gruppe, die diesen Host nutzen darf.",
  removedTitle: "Kein Zugang",
  removedText: "Der Owner dieses Hosts hat dein Konto entfernt.",
  otherTitle: "Nicht erneuert",
  otherText: "Das Gerät gehört zu einem anderen Konto als dem, mit dem du dich angemeldet hast.",
  goneTitle: "Nicht erneuert",
  goneText: "Dieses Gerät ist nicht mehr eingetragen. Melde dich an, um es neu hinzuzufügen.",
  expiredTitle: "Diese Adresse ist abgelaufen",
  expiredText: "Gehe zurück zu Paseo, wähle „Retry“ und dann „Anmelden“.",
  againTitle: "Bitte neu beginnen",
  againText: "Diese Anmeldung ist zu alt, schon verbraucht oder wurde in einem anderen Browser begonnen.",
  startAgain: "Neu beginnen",
  refusedTitle: "Anmeldung abgebrochen",
  refusedText: "Der Anmeldedienst hat dich nicht angemeldet.",
  staleTitle: "Anmeldung fehlgeschlagen",
  staleText: "Der Anmeldedienst hat keine neue Anmeldung verlangt.",
  invalidTitle: "Anmeldung fehlgeschlagen",
  invalidText: "Die Antwort des Anmeldedienstes konnte nicht angenommen werden. Wende dich an den Owner dieses Hosts.",
  unreachableTitle: "Der Anmeldedienst antwortet nicht",
  unreachableText: "Versuche es gleich noch einmal.",
  notReadyTitle: "Anmelden ist noch nicht möglich",
  notReadyText: "Dieser Host ist noch nicht für Anmeldungen bereit. Versuche es später noch einmal oder wende dich an die Person, die ihn betreibt.",
  limitTitle: "Zu viele Anfragen",
  limitText: "Warte eine Minute und versuche es erneut.",
  errorTitle: "Etwas ist schiefgegangen",
  errorText: "Versuche es erneut. Wenn es weiter fehlschlägt, wende dich an den Owner dieses Hosts.",
  notFoundTitle: "Seite nicht gefunden",
  notFoundText: "Unter dieser Adresse gibt es nichts.",
};

/** Anything but German is English, also `auto` where no browser says which it prefers. */
export const texts = (language: "auto" | "en" | "de"): Texts => (language === "de" ? de : en);

/** The first of the browser's languages these pages speak. */
export function pageLanguage(header: string | undefined): "en" | "de" {
  const ranked = (header ?? "")
    .split(",")
    .map((part) => {
      const [tag = "", ...rest] = part.trim().split(";");
      const q = rest.find((item) => item.trim().startsWith("q="));
      return { tag: tag.toLowerCase().split("-")[0]!, q: q ? Number(q.trim().slice(2)) : 1 };
    })
    .filter((entry) => (entry.tag === "en" || entry.tag === "de") && entry.q > 0)
    .sort((a, b) => b.q - a.q);
  return (ranked[0]?.tag as "en" | "de" | undefined) ?? "en";
}
