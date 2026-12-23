export type OutputAction = 'open' | 'close';

export interface OutputTransitionHandlers {
  open: () => Promise<boolean>;
  close: () => Promise<boolean>;
  isCurrentlyOpen: () => boolean;
}

/**
 * Single-slot desired-state coordinator for Output window transitions.
 * Prevents concurrent native/fullscreen races without silently dropping
 * user intent: if a different action arrives mid-transition, only the
 * latest requested action is executed immediately once the current one finishes.
 */
export class OutputTransitionController {
  private busy = false;
  private pending: OutputAction | null = null;

  public isBusy(): boolean {
    return this.busy;
  }

  public getPendingAction(): OutputAction | null {
    return this.pending;
  }

  /**
   * Clears any queued follow-up action when an external close occurs
   * (for example Alt+F4, Task Manager termination, or Escape in Output).
   */
  public clearPending(): void {
    this.pending = null;
  }

  public async request(
    action: OutputAction,
    handlers: OutputTransitionHandlers
  ): Promise<void> {
    if (this.busy) {
      this.pending = action;
      return;
    }

    this.busy = true;
    let next: OutputAction | null = action;
    try {
      while (next) {
        const current = next;
        next = null;
        this.pending = null;

        let ok = false;
        try {
          ok = current === 'open' ? await handlers.open() : await handlers.close();
        } catch {
          ok = false;
        }

        const pendingAction: OutputAction | null = this.pending;
        this.pending = null;
        if (!pendingAction) {
          break;
        }

        // Coalesce duplicate open/close clicks when the requested state already succeeded.
        if (ok && pendingAction === current) {
          break;
        }

        // If the window is already in the desired state after a completed transition, stop.
        if (
          ok &&
          ((pendingAction === 'open' && handlers.isCurrentlyOpen()) ||
            (pendingAction === 'close' && !handlers.isCurrentlyOpen()))
        ) {
          break;
        }

        next = pendingAction;
      }
    } finally {
      this.busy = false;
      this.pending = null;
    }
  }
}
