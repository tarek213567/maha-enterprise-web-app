/**
 * Fail-closed PIN authorization for protected Worker API routes.
 * The caller must normalize both values before comparing them.
 */
export function isPinAuthorized(incomingPin, activePin) {
  return typeof incomingPin === 'string'
    && incomingPin.length > 0
    && typeof activePin === 'string'
    && activePin.length > 0
    && incomingPin === activePin;
}
