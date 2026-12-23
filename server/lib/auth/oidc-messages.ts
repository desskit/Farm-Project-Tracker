/** Why a single sign-on attempt ended back at the login page (`/login?sso=<code>`). */
export const SSO_MESSAGES = {
  failed: 'That sign-in didn’t work. Try again, or use your email and password.',
  unavailable: 'Can’t reach the sign-on server right now. Use your email and password instead.',
  unknown: 'No farm account uses that email address. Ask a farm admin to invite you.',
  deactivated: 'This account has been deactivated. Ask a farm admin to turn it back on.',
  ended: 'Your access to the farm app has ended. Ask a farm admin if you need it back.',
} as const;

export type SsoProblem = keyof typeof SSO_MESSAGES;

export function ssoMessage(code: string | null | undefined): string | null {
  return code && Object.hasOwn(SSO_MESSAGES, code) ? SSO_MESSAGES[code as SsoProblem] : null;
}
