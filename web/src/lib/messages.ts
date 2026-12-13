// SPDX-License-Identifier: AGPL-3.0-only
// Every UI string, in one place (WEB-54, D07): Release 1 ships English only, and a later locale or the
// pseudo-locale test replaces this table rather than strings scattered through components.

export const messages = {
  appName: "Lore",
  skipToContent: "Skip to content",
  sourceCode: "Source code",
  primaryNav: "Main",
  library: "Library",
  signOut: "Sign out",
  signedInAs: (name: string) => `Signed in as ${name}`,

  libraryTitle: "Library",
  libraryEmpty: "Your library is empty. Importing books comes in a later version of Lore.",

  fieldUsername: "Username",
  fieldUsernameHint: "2 to 40 letters, digits, dots, dashes or underscores.",
  fieldDisplayName: "Display name",
  fieldDisplayNameHint: "Optional. What other readers on this instance see. Defaults to your username.",
  fieldEmail: "Email",
  fieldEmailHint: "Optional. You can sign in with it instead of your username.",
  fieldPassword: "Password",
  fieldNewPassword: "New password",
  fieldPasswordHint: "At least 12 characters. A long phrase is easiest to remember.",
  fieldIdentifier: "Username or email",
  showPassword: "Show password",

  setupTitle: "Set up Lore",
  setupIntro: "Create the first admin account for this instance. You can invite other readers afterwards.",
  setupToken: "Setup token",
  setupTokenHint: "Printed in the server log when Lore started, or the token you configured.",
  setupAddress: "Instance address",
  setupAddressMismatch: (configured: string, used: string) =>
    `Lore is configured for ${configured}, but you opened it at ${used}. Sign-in cookies will not work until these agree: set LORE_PUBLIC_URL to the address readers use, then restart.`,
  setupChecks: "Configuration checks",
  setupLater:
    "Reading works without AI, and search uses a small model that runs inside Lore. Connecting AI providers, public-domain catalogues and a sample book come in later versions of Lore.",
  setupBudget: (currency: string) => `Monthly AI spending limit (${currency})`,
  setupBudgetHint:
    "Lore stops calling paid AI providers when this month's spending reaches the limit. You can change it later. Use 0 to allow no paid calls.",
  setupSubmit: "Create admin account",

  signInTitle: "Sign in",
  signInSubmit: "Sign in",
  signInHelp: "Forgot your password? Ask an admin of this instance for a reset link.",

  inviteTitle: (instance: string) => `Join ${instance}`,
  inviteRole: (role: string) => `This invite makes you ${role === "admin" ? "an admin" : "a member"}.`,
  inviteSubmit: "Create account",
  inviteMissing: "This page needs the invite link you were sent. Open the full link, or ask for a new one.",
  inviteUsed: "This invite was already used. If it was yours, sign in. Otherwise ask for a new invite.",
  inviteExpired: "This invite has expired. Ask the person who invited you for a new one.",
  inviteRevoked: "This invite was withdrawn. Ask the person who invited you for a new one.",
  inviteInvalid: "This invite link isn't valid. Check you copied all of it, or ask for a new one.",
  inviteExpires: (date: string) => `Expires ${date}.`,

  resetTitle: "Choose a new password",
  resetFor: (username: string) => `For the account ${username}. Your other sessions will be signed out.`,
  resetSubmit: "Set password",
  resetUsed: "This reset link was already used. Ask an admin for a new one if you still need it.",
  resetExpired: "This reset link has expired. Ask an admin for a new one.",
  resetInvalid: "This reset link isn't valid. Check you copied all of it, or ask an admin for a new one.",

  /** A refusal that lasts a while: the sign-in lock is up to 15 minutes, the request limit a minute. */
  tryAgainIn: (seconds: number | undefined) => {
    if (seconds === undefined) return "Too many attempts. Wait a few minutes, then try again.";
    if (seconds < 60) return `Too many attempts. Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
    const minutes = Math.ceil(seconds / 60);
    return `Too many attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
  },

  notFoundTitle: "Not found",
  notFound: "There is nothing at this address.",
  errorTitle: "Something went wrong",
  errorRequestId: (id: string) => `Request id: ${id}`,
  backToLibrary: "Back to the library",
};

/** What the reader sees for a field error code from the API. */
export function fieldMessage(path: string, code: string): string {
  const byCode: Record<string, string> = {
    required: "Fill this in.",
    "too-short": "Use at least 12 characters.",
    "too-long": "That is too long.",
    "too-common": "That password is too common. Choose a less guessable one.",
    taken: path === "email" ? "Another account uses this email." : "Another account uses this username.",
  };
  if (code === "invalid") {
    if (path === "username") return messages.fieldUsernameHint;
    if (path === "email") return "Enter a valid email address, or leave it empty.";
    return "This isn't valid.";
  }
  return byCode[code] ?? "This isn't valid.";
}
