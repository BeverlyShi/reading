/**
 * Selection arbiter: pure state machine for coordinating three parallel
 * selection detection mechanisms (mouseup, selectionchange, polling).
 *
 * No DOM dependencies. Only manages timers and decision logic.
 */

export function createSelectionArbiter<TSnap>(deps: {
  fire: (snap: TSnap) => void;   // called after 150ms (original setTimeout callback)
  onCleared: () => void;         // original onSelectionClearedRef.current
}) {
  let fireTimer: ReturnType<typeof setTimeout> | null = null;
  let scDebounce: ReturnType<typeof setTimeout> | null = null;
  let heldSnap: TSnap | null = null;

  function scheduleCallback(snap: TSnap) {
    // Clear any existing fire timer
    if (fireTimer) clearTimeout(fireTimer);

    heldSnap = snap;

    // Schedule the callback for 150ms later
    fireTimer = setTimeout(() => {
      fireTimer = null;
      if (heldSnap !== null) {
        deps.fire(heldSnap);
      }
      heldSnap = null;
    }, 150);
  }

  return {
    /**
     * Signal a selection event from one of three sources.
     * @param source - 'mouseup' | 'selectionchange' | 'poll'
     * @param snap - The snapshot (or lazy snapshot producer), or null if selection cleared
     */
    onSignal(source: 'mouseup' | 'selectionchange' | 'poll', snap: TSnap | null | (() => TSnap | null)) {
      if (source === 'mouseup') {
        // Chrome path: snapshot immediately available (sync). Mouseup always
        // wins — it reschedules even when a fire is already pending, matching
        // the original implementation (a fresh drag replaces the stale snap).
        if (snap !== null && typeof snap !== 'function') {
          scheduleCallback(snap);
        }
        return;
      }

      // selectionchange/poll: if a fire is already scheduled, ignore this signal
      if (fireTimer !== null) return;

      if (source === 'selectionchange') {
        // WKWebView path: debounce the selectionchange event.
        // If debounce is already running, restart it.
        if (scDebounce) clearTimeout(scDebounce);

        // Capture snap for the debounce closure
        const capturedSnap = snap;
        scDebounce = setTimeout(() => {
          scDebounce = null;

          // After debounce expires, check if fireTimer was set by another source
          if (fireTimer !== null) return;

          // Snap is a lazy producer (call it now, after debounce elapsed)
          if (capturedSnap !== null) {
            const actualSnap = typeof capturedSnap === 'function' ? (capturedSnap as () => TSnap | null)() : capturedSnap;
            if (actualSnap !== null) {
              scheduleCallback(actualSnap);
            }
          }
        }, 200);
        return;
      }

      if (source === 'poll') {
        // Polling path: snapshot should be ready now
        if (snap !== null && typeof snap !== 'function') {
          scheduleCallback(snap);
        }
        return;
      }
    },

    /**
     * Called when selection is cleared.
     * Only calls onCleared; does not fire any selection callback.
     * Cancels any pending debounce.
     */
    onCleared(_source: 'selectionchange' | 'poll') {
      if (scDebounce) {
        clearTimeout(scDebounce);
        scDebounce = null;
      }
      deps.onCleared();
    },

    /**
     * Whether a fire callback is currently pending (within 150ms window).
     */
    isPending(): boolean {
      return fireTimer !== null;
    },

    /**
     * Clean up all timers (for disposal).
     */
    dispose() {
      if (fireTimer) clearTimeout(fireTimer);
      if (scDebounce) clearTimeout(scDebounce);
      fireTimer = null;
      scDebounce = null;
      heldSnap = null;
    },
  };
}
